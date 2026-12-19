use std::path::PathBuf;

const READY_PREFIX: &str = "navvied-ready ";
const STOPPED_PREFIX: &str = "navvied-stopped ";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ready {
    pub port: u16,
    pub registry: Option<PathBuf>,
}

fn after(prefix: &str, line: &str) -> Option<serde_json::Value> {
    serde_json::from_str(line.trim().strip_prefix(prefix)?).ok()
}

pub fn parse_ready(line: &str) -> Option<Ready> {
    let json = after(READY_PREFIX, line)?;
    let port = u16::try_from(json.get("port")?.as_u64()?).ok().filter(|p| *p > 0)?;
    let registry = json.get("registry").and_then(|v| v.as_str()).map(PathBuf::from).filter(|p| p.is_absolute());
    Some(Ready { port, registry })
}

pub fn parse_stopped(line: &str) -> Option<()> {
    matches!(after(STOPPED_PREFIX, line)?.get("was")?.as_str()?, "running" | "none").then_some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ready_line_gives_the_port() {
        assert_eq!(parse_ready(r#"navvied-ready {"port":51234}"#).map(|r| r.port), Some(51234));
        assert_eq!(parse_ready("navvied-ready {\"port\":8787}\n").map(|r| r.port), Some(8787));
    }

    #[test]
    fn anything_else_is_not_ready() {
        for line in [
            "",
            "navvied is listening.",
            "navvied-ready",
            r#"navvied-ready {"port":0}"#,
            r#"navvied-ready {"port":70000}"#,
            r#"navvied-ready {"port":"x"}"#,
            r#"x navvied-ready {"port":1}"#,
        ] {
            assert_eq!(parse_ready(line), None, "{line}");
        }
    }
}
