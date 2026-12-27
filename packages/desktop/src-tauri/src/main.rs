// Prevents an extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod env;
mod recents;
mod server;

use serde::Serialize;
use std::path::PathBuf;
use std::process::Child;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, RunEvent, State, Url, WindowEvent};
use tauri_plugin_dialog::DialogExt;

struct ServerState(Mutex<Option<Child>>);

struct StartupState {
    initial_repo: Option<String>,
    startup_error: Option<String>,
    node_available: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LauncherState {
    node_available: bool,
    initial_repo: Option<String>,
    startup_error: Option<String>,
    recent_repos: Vec<String>,
}

fn parse_cli_repo_arg(args: &[String]) -> Result<Option<String>, String> {
    let raw = match args.get(1) {
        Some(arg) if !arg.starts_with('-') => arg,
        _ => return Ok(None),
    };
    let path = PathBuf::from(raw);
    if path.is_dir() {
        let canonical = path.canonicalize().unwrap_or(path);
        Ok(Some(canonical.to_string_lossy().to_string()))
    } else {
        Err(format!("Folder passed on command line does not exist: {raw}"))
    }
}

fn stop_active_server(state: &ServerState) {
    let child = state.0.lock().ok().and_then(|mut guard| guard.take());
    if let Some(c) = child {
        server::terminate_child(c);
    }
}

#[tauri::command]
fn get_initial_state(
    app: AppHandle,
    startup: State<'_, StartupState>,
) -> LauncherState {
    let recent_repos = app
        .path()
        .app_config_dir()
        .map(|dir| recents::load_recent_repos(&recents::recent_repos_path(&dir)))
        .unwrap_or_default();

    LauncherState {
        node_available: startup.node_available,
        initial_repo: startup.initial_repo.clone(),
        startup_error: startup.startup_error.clone(),
        recent_repos,
    }
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    let selected = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().blocking_pick_folder()
    })
    .await
    .ok()
    .flatten()?;

    selected.into_path().ok().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
async fn open_repo(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, ServerState>,
    path: String,
) -> Result<String, String> {
    let repo_path = PathBuf::from(&path);
    if !repo_path.is_dir() {
        return Err(format!("Folder does not exist: {path}"));
    }

    // Stop any previous server before starting a new one so no orphan node process remains.
    stop_active_server(&state);

    let spawn_path = repo_path.clone();
    let running = tauri::async_runtime::spawn_blocking(move || server::spawn_and_wait(&spawn_path))
        .await
        .map_err(|e| format!("Failed to spawn server task: {e}"))??;

    let url = running.url.clone();
    let prev = if let Ok(mut guard) = state.0.lock() {
        guard.replace(running.child)
    } else {
        server::terminate_child(running.child);
        return Err("Internal error: server state lock poisoned.".to_string());
    };
    if let Some(prev_child) = prev {
        server::terminate_child(prev_child);
    }

    if let Ok(config_dir) = app.path().app_config_dir() {
        let store = recents::recent_repos_path(&config_dir);
        let _ = recents::record_recent_repo(&store, &repo_path);
    }

    let parsed = Url::parse(&url).map_err(|e| format!("Invalid server URL {url}: {e}"))?;
    window
        .navigate(parsed)
        .map_err(|e| format!("Failed to navigate window to {url}: {e}"))?;

    Ok(url)
}

fn main() {
    // Must execute before Tauri initializes GTK / WebKitGTK.
    env::apply_linux_env_safeguards();

    let args: Vec<String> = std::env::args().collect();
    let (initial_repo, startup_error) = match parse_cli_repo_arg(&args) {
        Ok(repo) => (repo, None),
        Err(err) => (None, Some(err)),
    };
    let node_available = server::find_node_binary().is_some();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(ServerState(Mutex::new(None)))
        .manage(StartupState {
            initial_repo,
            startup_error,
            node_available,
        })
        .invoke_handler(tauri::generate_handler![
            get_initial_state,
            pick_folder,
            open_repo
        ])
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed) {
                let state = window.state::<ServerState>();
                stop_active_server(&state);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building FlumeMap desktop app");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            let state = app_handle.state::<ServerState>();
            stop_active_server(&state);
        }
    });
}
