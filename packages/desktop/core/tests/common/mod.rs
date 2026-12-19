#![allow(dead_code)]
use navvied_desktop_core::engine::EngineCommand;
use navvied_desktop_core::logs::Logger;
use navvied_desktop_core::redact::Redactor;
use navvied_desktop_core::token::Token;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const FAKE: &str = env!("CARGO_BIN_EXE_fake-sidecar");

pub fn free_port() -> u16 {
    let l = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let p = l.local_addr().unwrap().port();
    drop(l);
    p
}

/// A fresh folder, never shared: two calls with the same `name` (as `real_navvied.rs`'s three tests all pass
/// `"home"`) must never collide, because `cargo test` runs them as parallel threads of one process, so `name` and
/// the process id alone are not unique — on a slower runner one call's `remove_dir_all` can delete what another
/// call just made, and the next write to it answers "the path was not found" (seen on Windows CI).
pub fn temp_dir(name: &str) -> PathBuf {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let d = std::env::temp_dir().join(format!("navvied-core-{name}-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// What the old supervisor `Config` was: enough to launch the engine and reach it. The supervisor is gone; the
/// engine now carries its own key and port, and the test rig only needs to start the program and watch its ready line.
pub struct Config {
    pub program: PathBuf,
    pub extra_env: Vec<(String, String)>,
}

impl Config {
    pub fn new(program: PathBuf, _cwd: PathBuf, _token: Token) -> Config {
        Config { program, extra_env: Vec::new() }
    }
}

pub fn config(env: &[(&str, &str)]) -> Config {
    let mut cfg = Config::new(PathBuf::from(FAKE), std::env::temp_dir(), Token::generate().unwrap());
    cfg.extra_env = env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    cfg
}

/// The engine as the app sees it: its port and its key, both taken from what the engine said and what it registered.
pub struct Engine2 {
    pub port: u16,
    pub token: Token,
}

pub struct Rig {
    pub child: std::process::Child,
    pub lines: Receiver<String>,
    pub logger: Arc<Logger>,
    pub token: Token,
    port: Mutex<Option<u16>>,
}

impl Rig {
    /// The port the engine says it holds; waits for the line the same way the app does. Called again after `start`
    /// (as the reaper test does), it answers from what the first call already heard.
    pub fn running(&mut self) -> u16 {
        if let Some(port) = *self.port.lock().unwrap_or_else(|e| e.into_inner()) {
            return port;
        }
        let end = Instant::now() + Duration::from_secs(10);
        let mut seen = Vec::new();
        while Instant::now() < end {
            if let Ok(line) = self.lines.recv_timeout(Duration::from_millis(50)) {
                seen.push(line.clone());
                if let Some(port) = ready_port(&line) {
                    *self.port.lock().unwrap_or_else(|e| e.into_inner()) = Some(port);
                    return port;
                }
            }
        }
        let _ = self.child.try_wait();
        panic!("the engine never said it was ready; saw {seen:?}; child pid {}", self.child.id());
    }

    pub fn stop(&mut self) {
        // Closing its input is how the app ends the program; anything still alive after a grace is killed.
        let _ = self.child.stdin.take();
        let end = Instant::now() + Duration::from_secs(5);
        loop {
            if Instant::now() >= end {
                let _ = self.child.kill();
                break;
            }
            if let Ok(Some(_)) = self.child.try_wait() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = self.child.wait();
    }
}

/// `port` out of a ready line: `navvied-ready {"port":N,...}`.
fn ready_port(line: &str) -> Option<u16> {
    let rest = line.strip_prefix("navvied-ready ")?;
    let json: serde_json::Value = serde_json::from_str(rest).ok()?;
    json.get("port")?.as_u64().map(|p| p as u16)
}

/// Starts the engine the way the app does and waits for it: the program runs, its key is generated, its port is
/// free, and the rig is left watching its output until `stop`.
pub fn start(cfg: Config) -> Rig {
    start_with(cfg, None)
}

pub fn start_with(cfg: Config, log_file: Option<PathBuf>) -> Rig {
    let redactor = Arc::new(Redactor::new());
    let token = Token::generate().unwrap();
    redactor.add(token.expose());
    let logger = Arc::new(Logger::new(redactor, log_file));
    let dir = temp_dir("engine");
    let port = free_port();
    let mut cmd = EngineCommand::new(cfg.program, dir);
    cmd.args = vec!["serve".into(), "--http".into(), "--ready-line".into(), "--port".into(), port.to_string()];
    cmd.env = cfg
        .extra_env
        .into_iter()
        .chain([
            ("NAVVIED_SERVE_TOKEN".to_owned(), token.expose().to_owned()),
            ("NAVVIED_NO_UPDATE".to_owned(), "1".to_owned()),
        ])
        .collect();
    let mut child_cmd = std::process::Command::new(&cmd.program);
    child_cmd.args(&cmd.args).envs(cmd.env.iter().map(|(k, v)| (k, v))).current_dir(&cmd.cwd);
    navvied_desktop_core::tree::Tree::prepare(&mut child_cmd);
    let mut child = child_cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap_or_else(|why| panic!("the engine would not start: {why}"));
    let (tx, lines) = mpsc::channel();
    let mut streams: Vec<Box<dyn std::io::Read + Send>> = Vec::with_capacity(2);
    if let Some(s) = child.stdout.take() { streams.push(Box::new(s)); }
    if let Some(s) = child.stderr.take() { streams.push(Box::new(s)); }
    for stream in streams {
        let tx = tx.clone();
        let log = logger.clone();
        std::thread::spawn(move || {
            use std::io::{BufRead, BufReader};
            for line in BufReader::new(stream).lines().map_while(Result::ok) {
                log.log("engine", &line);
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
    }
    drop(tx);
    let mut rig = Rig { child, lines, logger, token: token.clone(), port: Mutex::new(None) };
    let said = rig.running();
    assert_eq!(said, port, "the engine holds another port than the one offered");
    rig
}

pub fn alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        // SAFETY: signal 0 only checks that the process exists.
        let r = unsafe { libc::kill(pid as i32, 0) };
        // A process that ended but is not yet collected still answers: look at its state too.
        r == 0 && !std::fs::read_to_string(format!("/proc/{pid}/stat")).map(|s| s.contains(") Z")).unwrap_or(false)
    }
    #[cfg(windows)]
    {
        std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}")])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()))
            .unwrap_or(false)
    }
}

pub fn wait_dead(pid: u32, secs: u64) -> bool {
    let end = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < end {
        if !alive(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    !alive(pid)
}
