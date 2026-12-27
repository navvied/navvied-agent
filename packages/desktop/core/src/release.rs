pub fn release_name(version: &str) -> String {
    match version.split_once('+') {
        Some((core, build)) if !build.is_empty() && build.bytes().all(|b| b.is_ascii_digit()) => format!("{core}.{build}"),
        _ => version.to_string(),
    }
}
