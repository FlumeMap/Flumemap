// Prevents an extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod env;
mod logger;
mod pty;
mod recents;
mod server;

use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, Url, WindowEvent};
use tauri_plugin_dialog::DialogExt;

struct ServerState(Mutex<Option<server::RunningServer>>);
struct ActiveRepoState(Mutex<Option<PathBuf>>);
struct PtyState(pty::PtyManager);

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
    let running = state.0.lock().ok().and_then(|mut guard| guard.take());
    if let Some(server) = running {
        server::terminate_child(server.child);
    }
}

fn shutdown_active_session(
    pty_state: &PtyState,
    server_state: &ServerState,
    repo_state: &ActiveRepoState,
) {
    pty_state.0.close();
    stop_active_server(server_state);
    if let Ok(mut guard) = repo_state.0.lock() {
        *guard = None;
    }
}

#[tauri::command]
fn get_active_repo(repo_state: State<'_, ActiveRepoState>) -> Option<String> {
    repo_state
        .0
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
fn pty_spawn(
    app: AppHandle,
    repo_state: State<'_, ActiveRepoState>,
    pty_state: State<'_, PtyState>,
    cols: Option<u16>,
    rows: Option<u16>,
) -> Result<(), String> {
    let repo_dir = repo_state
        .0
        .lock()
        .map_err(|_| "Internal error: active repo state lock poisoned.".to_string())?
        .clone()
        .ok_or_else(|| "No repository is currently open.".to_string())?;

    let data_app = app.clone();
    let exit_app = app;
    pty_state.0.spawn(
        &repo_dir,
        cols,
        rows,
        move |chunk| {
            let _ = data_app.emit(pty::PTY_DATA_EVENT, chunk);
        },
        move || {
            let _ = exit_app.emit(pty::PTY_EXIT_EVENT, ());
        },
    )
}

#[tauri::command]
fn pty_write(pty_state: State<'_, PtyState>, data: String) -> Result<(), String> {
    pty_state.0.write(&data)
}

#[tauri::command]
fn pty_resize(pty_state: State<'_, PtyState>, cols: u16, rows: u16) -> Result<(), String> {
    pty_state.0.resize(cols, rows)
}

#[tauri::command]
fn pty_close(pty_state: State<'_, PtyState>) -> Result<(), String> {
    pty_state.0.close();
    Ok(())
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
    repo_state: State<'_, ActiveRepoState>,
    pty_state: State<'_, PtyState>,
    path: String,
) -> Result<String, String> {
    let repo_path = PathBuf::from(&path);
    if !repo_path.is_dir() {
        return Err(format!("Folder does not exist: {path}"));
    }

    // Stop any previous PTY and server before starting a new repo so no orphan processes remain.
    shutdown_active_session(&pty_state, &state, &repo_state);

    let spawn_path = repo_path.clone();
    let log_path = app.path().app_log_dir().ok().map(|dir| logger::app_log_path(&dir));
    let running = tauri::async_runtime::spawn_blocking(move || {
        server::spawn_and_wait(&spawn_path, log_path)
    })
        .await
        .map_err(|e| format!("Failed to spawn server task: {e}"))??;

    let url = running.url.clone();
    let prev = if let Ok(mut guard) = state.0.lock() {
        guard.replace(running)
    } else {
        server::terminate_child(running.child);
        return Err("Internal error: server state lock poisoned.".to_string());
    };
    if let Some(prev_server) = prev {
        server::terminate_child(prev_server.child);
    }

    if let Ok(config_dir) = app.path().app_config_dir() {
        let store = recents::recent_repos_path(&config_dir);
        let _ = recents::record_recent_repo(&store, &repo_path);
    }

    let canonical_repo = repo_path.canonicalize().unwrap_or(repo_path);
    if let Ok(mut guard) = repo_state.0.lock() {
        *guard = Some(canonical_repo);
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
        .manage(ActiveRepoState(Mutex::new(None)))
        .manage(PtyState(pty::PtyManager::new()))
        .manage(StartupState {
            initial_repo,
            startup_error,
            node_available,
        })
        .invoke_handler(tauri::generate_handler![
            get_initial_state,
            pick_folder,
            open_repo,
            get_active_repo,
            pty_spawn,
            pty_write,
            pty_resize,
            pty_close
        ])
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed) {
                let pty_state = window.state::<PtyState>();
                let server_state = window.state::<ServerState>();
                let repo_state = window.state::<ActiveRepoState>();
                shutdown_active_session(&pty_state, &server_state, &repo_state);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building FlumeMap desktop app");

    // Shut down the active PTY and local server cleanly on Ctrl+C (SIGINT) / SIGTERM.
    let signal_handle = app.handle().clone();
    let _ = ctrlc::set_handler(move || {
        let pty_state = signal_handle.state::<PtyState>();
        let server_state = signal_handle.state::<ServerState>();
        let repo_state = signal_handle.state::<ActiveRepoState>();
        shutdown_active_session(&pty_state, &server_state, &repo_state);
        signal_handle.exit(0);
    });

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            let pty_state = app_handle.state::<PtyState>();
            let server_state = app_handle.state::<ServerState>();
            let repo_state = app_handle.state::<ActiveRepoState>();
            shutdown_active_session(&pty_state, &server_state, &repo_state);
        }
    });
}
