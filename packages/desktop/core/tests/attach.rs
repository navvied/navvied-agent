mod common;
use common::{temp_dir, FAKE};
use navvied_desktop_core::engine::{reach, stop_when_idle, EngineCommand, ReachFailure, StopAnswer};
use navvied_desktop_core::redact::Redactor;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

const KEY: &str = "engine-key-0123456789abcdefghij";

fn running_engine(accepts: &'static str) -> u16 {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut allowed = false;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line.trim().is_empty() {
                    break;
                }
                allowed |= line.trim() == format!("Authorization: Bearer {accepts}");
            }
            let (status, body) = if allowed { ("200 OK", r#"{"version":"9.9.9","cwd":"/w"}"#) } else { ("401 Unauthorized", "no") };
            let mut out = stream;
            let _ = write!(out, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        }
    });
    port
}

fn registry(dir: &Path, text: &str) -> PathBuf {
    let file = dir.join("engine.json");
    std::fs::write(&file, text).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    file
}

fn record(port: u16, key: &str) -> String {
    format!(r#"{{"pid":1,"port":{port},"token":"{key}","version":"9.9.9","protocol":3}}"#)
}

fn ready(port: u16, file: &Path) -> String {
    format!("navvied-ready {}", serde_json::json!({ "port": port, "registry": file }))
}

fn command(env: &[(&str, &str)]) -> EngineCommand {
    let mut run = EngineCommand::new(PathBuf::from(FAKE), std::env::temp_dir());
    run.timeout = Duration::from_secs(5);
    run.env = env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    run
}

#[test]
fn a_running_engine_is_reached_through_its_ready_line_and_its_registration() {
    let dir = temp_dir("attach");
    let port = running_engine(KEY);
    let line = ready(port, &registry(&dir, &record(port, KEY)));
    let seen = dir.join("args");
    let redactor = Redactor::new();
    let engine = reach(&command(&[("FAKE_REACH_LINE", &line), ("FAKE_ARGS_FILE", seen.to_str().unwrap())]), &redactor).unwrap();
    assert_eq!((engine.port, engine.token.expose(), engine.info.version.as_str()), (port, KEY, "9.9.9"));
    assert_eq!(std::fs::read_to_string(seen).unwrap(), "engine reach");
    assert!(!redactor.clean(&format!("x {KEY} y")).contains(KEY), "the key is hidden from every log from now on");
}

#[test]
fn an_engine_that_answers_with_the_command_still_holding_the_output_does_not_hang_the_app() {
    let dir = temp_dir("attach-held");
    let port = running_engine(KEY);
    let line = ready(port, &registry(&dir, &record(port, KEY)));
    let pid = dir.join("child");
    let engine = reach(&command(&[("FAKE_REACH_LINE", &line), ("FAKE_GRANDCHILD_HOLDS_OUTPUT", pid.to_str().unwrap())]), &Redactor::new());
    assert!(engine.is_ok(), "{engine:?}");
    let child: u32 = std::fs::read_to_string(pid).unwrap().parse().unwrap();
    assert!(common::alive(child), "what the command left running is not the app's to end");
    #[cfg(unix)]
    unsafe {
        libc::kill(child as i32, libc::SIGKILL);
    }
    #[cfg(windows)]
    let _ = std::process::Command::new("taskkill").args(["/F", "/PID", &child.to_string()]).output();
}

#[test]
fn a_refusal_is_passed_on_in_the_engines_own_sentence() {
    let answer = reach(&command(&[("FAKE_REACH_ERR", "The engine could not start: the port is not free."), ("FAKE_REACH_EXIT", "1")]), &Redactor::new());
    assert_eq!(answer.unwrap_err(), ReachFailure::Refused("The engine could not start: the port is not free.".into()));
}

#[test]
fn a_program_that_fails_without_a_word_is_blocked_with_its_exit_code() {
    let answer = reach(&command(&[("FAKE_REACH_EXIT", "7")]), &Redactor::new());
    assert_eq!(answer.unwrap_err(), ReachFailure::Blocked { exit_code: Some(7) });
}

#[test]
fn no_ready_line_and_a_command_that_never_ends_are_both_no_answer() {
    assert_eq!(reach(&command(&[]), &Redactor::new()).unwrap_err(), ReachFailure::NoAnswer);
    let mut slow = command(&[("FAKE_REACH_HANG", "1")]);
    slow.timeout = Duration::from_millis(700);
    assert_eq!(reach(&slow, &Redactor::new()).unwrap_err(), ReachFailure::NoAnswer);
}

#[test]
fn a_missing_program_says_so() {
    let mut gone = command(&[]);
    gone.program = temp_dir("gone").join("not-here");
    assert_eq!(reach(&gone, &Redactor::new()).unwrap_err(), ReachFailure::EngineMissing);
}

#[test]
fn a_registration_that_cannot_be_trusted_is_refused_and_its_key_never_sent() {
    let dir = temp_dir("attach-bad");
    let port = running_engine(KEY);
    for text in ["{ half".to_owned(), record(port.wrapping_add(1), KEY), format!(r#"{{"port":{port}}}"#), record(port, "bad key")] {
        let line = ready(port, &registry(&dir, &text));
        let answer = reach(&command(&[("FAKE_REACH_LINE", &line)]), &Redactor::new());
        assert!(matches!(answer, Err(ReachFailure::BadRegistry(_))), "{text}: {answer:?}");
    }
    let without = reach(&command(&[("FAKE_REACH_LINE", &format!(r#"navvied-ready {{"port":{port}}}"#))]), &Redactor::new());
    assert!(matches!(without, Err(ReachFailure::BadRegistry(_))));
}

#[cfg(unix)]
#[test]
fn a_registration_others_can_read_is_refused() {
    use std::os::unix::fs::PermissionsExt;
    let dir = temp_dir("attach-open");
    let port = running_engine(KEY);
    let file = registry(&dir, &record(port, KEY));
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    let answer = reach(&command(&[("FAKE_REACH_LINE", &ready(port, &file))]), &Redactor::new());
    assert!(matches!(answer, Err(ReachFailure::BadRegistry(_))), "{answer:?}");
}

#[test]
fn what_answers_on_the_port_must_accept_the_registered_key() {
    let dir = temp_dir("attach-stranger");
    let port = running_engine("some-other-key-0123456789");
    let line = ready(port, &registry(&dir, &record(port, KEY)));
    assert_eq!(reach(&command(&[("FAKE_REACH_LINE", &line)]), &Redactor::new()).unwrap_err(), ReachFailure::NotTheEngine);
}

#[test]
fn stopping_for_an_update_waits_until_the_engine_says_it_is_gone() {
    let dir = temp_dir("stop");
    let seen = dir.join("args");
    for was in ["running", "none"] {
        let line = format!(r#"navvied-stopped {{"was":"{was}"}}"#);
        let answer = stop_when_idle(&command(&[("FAKE_REACH_LINE", &line), ("FAKE_ARGS_FILE", seen.to_str().unwrap())]), Duration::from_secs(30));
        assert_eq!(answer, StopAnswer::Stopped);
        assert_eq!(std::fs::read_to_string(&seen).unwrap(), "engine stop --when-idle --wait 30");
    }
}

#[test]
fn a_busy_engine_is_left_running_and_any_other_answer_stops_the_update() {
    let busy = stop_when_idle(&command(&[("FAKE_REACH_ERR", "navvied is still working."), ("FAKE_REACH_EXIT", "74")]), Duration::from_secs(1));
    assert_eq!(busy, StopAnswer::Busy("navvied is still working.".into()));
    let broken = stop_when_idle(&command(&[("FAKE_REACH_ERR", "The engine did not stop."), ("FAKE_REACH_EXIT", "1")]), Duration::from_secs(1));
    assert_eq!(broken, StopAnswer::Failed("The engine did not stop.".into()));
    assert!(matches!(stop_when_idle(&command(&[]), Duration::from_secs(1)), StopAnswer::Failed(_)), "success without the stopped line is not trusted");
    let mut gone = command(&[]);
    gone.program = temp_dir("stop-gone").join("not-here");
    assert!(matches!(stop_when_idle(&gone, Duration::from_secs(1)), StopAnswer::Failed(_)));
}
