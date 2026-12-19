use crate::http::{probe_info, Info};
use crate::ready::{parse_ready, parse_stopped};
use crate::redact::Redactor;
use crate::token::Token;
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant};

const BUSY_EXIT: i32 = 74;
const TICK: Duration = Duration::from_millis(40);
const LAST_WORDS: Duration = Duration::from_millis(250);
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const MOST_REGISTRY_BYTES: u64 = 64 * 1024;
const MOST_SENTENCE_CHARS: usize = 300;

#[derive(Debug, Clone)]
pub struct EngineCommand {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
    pub timeout: Duration,
}

impl EngineCommand {
    pub fn new(program: PathBuf, cwd: PathBuf) -> EngineCommand {
        EngineCommand { program, args: Vec::new(), cwd, env: Vec::new(), timeout: Duration::from_secs(20) }
    }
}

#[derive(Debug, Clone)]
pub struct Engine {
    pub port: u16,
    pub token: Token,
    pub info: Info,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReachFailure {
    EngineMissing,
    Refused(String),
    Blocked { exit_code: Option<i32> },
    NoAnswer,
    BadRegistry(&'static str),
    NotTheEngine,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StopAnswer {
    Stopped,
    Busy(String),
    Failed(String),
}

enum Line {
    Said(String),
    Complained(String),
}

enum Ran<T> {
    Answered(T),
    Ended { code: Option<i32>, found: Option<T>, complaint: Option<String> },
    TimedOut,
    CannotRun(io::Error),
}

fn read_lines(stream: impl Read + Send + 'static, wrap: fn(String) -> Line, to: Sender<Line>) {
    thread::spawn(move || {
        for line in BufReader::new(stream).lines().map_while(Result::ok) {
            if to.send(wrap(line)).is_err() {
                break;
            }
        }
    });
}

fn launch(command: &EngineCommand, arguments: &[String]) -> io::Result<(Child, Receiver<Line>)> {
    let mut process = Command::new(&command.program);
    #[cfg(target_os = "linux")]
    crate::spawn::leave_the_bundle(&mut process);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        process.creation_flags(CREATE_NO_WINDOW);
    }
    process.args(&command.args).args(arguments).envs(command.env.iter().map(|(k, v)| (k, v))).current_dir(&command.cwd);
    let mut child = process.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let (to, lines) = mpsc::channel();
    if let Some(out) = child.stdout.take() {
        read_lines(out, Line::Said, to.clone());
    }
    if let Some(err) = child.stderr.take() {
        read_lines(err, Line::Complained, to);
    }
    Ok((child, lines))
}

fn run<T>(command: &EngineCommand, arguments: &[&str], timeout: Duration, answers_at_once: bool, read: fn(&str) -> Option<T>) -> Ran<T> {
    let arguments: Vec<String> = arguments.iter().map(|a| (*a).to_owned()).collect();
    let (mut child, lines) = match launch(command, &arguments) {
        Ok(started) => started,
        Err(error) => return Ran::CannotRun(error),
    };
    let deadline = Instant::now() + timeout;
    let (mut found, mut complaint) = (None, None);
    let mut ended: Option<(Option<i32>, Instant)> = None;
    loop {
        match lines.recv_timeout(TICK) {
            Ok(Line::Said(line)) => found = read(&line).or(found),
            Ok(Line::Complained(line)) if !line.trim().is_empty() => {
                complaint.get_or_insert_with(|| line.trim().chars().take(MOST_SENTENCE_CHARS).collect::<String>());
            }
            Ok(Line::Complained(_)) => {}
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => thread::sleep(TICK),
        }
        if answers_at_once {
            if let Some(answer) = found.take() {
                thread::spawn(move || child.wait());
                return Ran::Answered(answer);
            }
        }
        if ended.is_none() {
            if let Ok(Some(status)) = child.try_wait() {
                ended = Some((status.code(), Instant::now() + LAST_WORDS));
            }
        }
        match ended {
            Some((code, until)) if Instant::now() >= until => return Ran::Ended { code, found, complaint },
            None if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Ran::TimedOut;
            }
            _ => {}
        }
    }
}

fn owner_alone_may_read(file: &Path) -> io::Result<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        Ok(std::fs::metadata(file)?.permissions().mode() & 0o077 == 0)
    }
    #[cfg(not(unix))]
    {
        std::fs::metadata(file).map(|_| true)
    }
}

fn registered_key(file: &Path, port: u16) -> Result<Token, &'static str> {
    if !owner_alone_may_read(file).map_err(|_| "it cannot be read")? {
        return Err("others on this computer can read it");
    }
    let mut text = String::new();
    std::fs::File::open(file).and_then(|f| f.take(MOST_REGISTRY_BYTES).read_to_string(&mut text)).map_err(|_| "it cannot be read")?;
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|_| "it is damaged")?;
    if json.get("port").and_then(serde_json::Value::as_u64) != Some(u64::from(port)) {
        return Err("it names another port");
    }
    json.get("token").and_then(|t| t.as_str()).and_then(|t| Token::from_string(t.to_owned())).ok_or("it holds no usable key")
}

pub fn reach(command: &EngineCommand, redactor: &Redactor) -> Result<Engine, ReachFailure> {
    let ready = match run(command, &["engine", "reach"], command.timeout, true, parse_ready) {
        Ran::Answered(ready) => ready,
        Ran::CannotRun(error) if error.kind() == io::ErrorKind::NotFound => return Err(ReachFailure::EngineMissing),
        Ran::CannotRun(_) => return Err(ReachFailure::Blocked { exit_code: None }),
        Ran::Ended { code: Some(0), .. } | Ran::TimedOut => return Err(ReachFailure::NoAnswer),
        Ran::Ended { code, complaint, .. } => return Err(complaint.map_or(ReachFailure::Blocked { exit_code: code }, ReachFailure::Refused)),
    };
    let file = ready.registry.ok_or(ReachFailure::BadRegistry("the engine did not say where it is"))?;
    let token = registered_key(&file, ready.port).map_err(ReachFailure::BadRegistry)?;
    redactor.add(token.expose());
    let info = probe_info(ready.port, token.expose(), PROBE_TIMEOUT).map_err(|_| ReachFailure::NotTheEngine)?;
    Ok(Engine { port: ready.port, token, info })
}

pub fn stop_when_idle(command: &EngineCommand, wait: Duration) -> StopAnswer {
    let seconds = wait.as_secs().to_string();
    let failed = |why: &str| StopAnswer::Failed(why.to_owned());
    match run(command, &["engine", "stop", "--when-idle", "--wait", &seconds], wait + command.timeout, false, parse_stopped) {
        Ran::Ended { code: Some(0), found: Some(()), .. } => StopAnswer::Stopped,
        Ran::Ended { code: Some(BUSY_EXIT), complaint, .. } => StopAnswer::Busy(complaint.unwrap_or_default()),
        Ran::Ended { complaint: Some(why), .. } => StopAnswer::Failed(why),
        Ran::Ended { .. } | Ran::Answered(()) => failed("the engine did not say it stopped"),
        Ran::TimedOut => failed("the engine did not stop in time"),
        Ran::CannotRun(error) => failed(&error.to_string()),
    }
}
