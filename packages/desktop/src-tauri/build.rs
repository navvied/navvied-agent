fn main() {
    let app = tauri_build::AppManifest::new().commands(&["shell_answer", "shell_settings_get", "shell_settings_set", "page_action", "clipboard_image"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app)).expect("tauri build");
}
