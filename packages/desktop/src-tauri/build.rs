fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "get_initial_state",
        "pick_folder",
        "open_repo",
        "get_active_repo",
        "pty_spawn",
        "pty_write",
        "pty_resize",
        "pty_close",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run tauri-build");
}
