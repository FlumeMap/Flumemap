//! Local `flumemap` HTTP server discovery, spawning, readiness polling, and shutdown.

use std::env;
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const DEFAULT_READY_TIMEOUT: Duration = Duration::from_secs(30);
const POLL_INTERVAL: Duration = Duration::from_millis(100);
const SHUTDOWN_GRACE_PERIOD: Duration = Duration::from_millis(800);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CliEntry {
    /// Run `node <script> serve --port <port> --no-open`.
    NodeScript(PathBuf),
    /// Run `flumemap serve --port <port> --no-open` from `PATH`.
    GlobalBin(PathBuf),
}

pub struct RunningServer {
    pub child: Child,
    pub url: String,
    // Keeps the Linux spawning thread alive so `PR_SET_PDEATHSIG` only fires
    // when the desktop process exits, not when a worker thread is retired.
    _owner_guard: mpsc::Sender<()>,
}

/// Find an executable named `bin_name` in the given `PATH` string.
pub fn find_in_path(bin_name: &str, path_var: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    let path_var = path_var?;
    for dir in env::split_paths(path_var) {
        let candidate = dir.join(bin_name);
        if is_executable(&candidate) {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            for ext in ["exe", "cmd", "bat"] {
                let with_ext = dir.join(format!("{bin_name}.{ext}"));
                if is_executable(&with_ext) {
                    return Some(with_ext);
                }
            }
        }
    }
    None
}

fn is_executable(path: &Path) -> bool {
    let meta = match path.metadata() {
        Ok(m) if m.is_file() => m,
        _ => return false,
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        true
    }
}

/// Check whether `node` is available on `PATH`.
pub fn find_node_binary() -> Option<PathBuf> {
    find_in_path("node", env::var_os("PATH").as_deref())
}

/// Pick an ephemeral free port on `127.0.0.1`.
pub fn pick_free_port() -> Result<u16, String> {
    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Failed to bind local port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read bound port: {e}"))?
        .port();
    Ok(port)
}

/// Resolve the `flumemap` CLI entrypoint: local monorepo `dist/bin.js` first, then `PATH`.
pub fn resolve_cli_entry(
    exe_dir: Option<&Path>,
    manifest_dir: Option<&Path>,
    repo_dir: &Path,
    path_var: Option<&std::ffi::OsStr>,
) -> Option<CliEntry> {
    let mut candidates = Vec::new();
    if let Some(exe) = exe_dir {
        // target/debug/flumemap-app -> packages/cli/dist/bin.js
        candidates.push(exe.join("../../../cli/dist/bin.js"));
        candidates.push(exe.join("../../cli/dist/bin.js"));
    }
    if let Some(manifest) = manifest_dir {
        // packages/desktop/src-tauri -> packages/cli/dist/bin.js
        candidates.push(manifest.join("../../cli/dist/bin.js"));
    }
    candidates.push(repo_dir.join("packages/cli/dist/bin.js"));

    for candidate in candidates {
        if candidate.is_file() {
            return Some(CliEntry::NodeScript(
                candidate.canonicalize().unwrap_or(candidate),
            ));
        }
    }

    find_in_path("flumemap", path_var).map(CliEntry::GlobalBin)
}

/// Build the `Command` for spawning the local FlumeMap HTTP server.
pub fn build_server_command(
    node_bin: &Path,
    entry: &CliEntry,
    repo_dir: &Path,
    port: u16,
) -> Command {
    let mut cmd = match entry {
        CliEntry::NodeScript(script) => {
            let mut c = Command::new(node_bin);
            c.arg(script);
            c
        }
        CliEntry::GlobalBin(bin) => Command::new(bin),
    };
    cmd.args(["serve", "--port", &port.to_string(), "--no-open"])
        .current_dir(repo_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Put the server in its own process group so wrapper scripts and child
        // node processes can all be signaled together on shutdown.
        cmd.process_group(0);
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        const PR_SET_PDEATHSIG: std::ffi::c_int = 1;
        const SIGTERM: std::ffi::c_ulong = 15;
        extern "C" {
            fn prctl(
                option: std::ffi::c_int,
                arg2: std::ffi::c_ulong,
                arg3: std::ffi::c_ulong,
                arg4: std::ffi::c_ulong,
                arg5: std::ffi::c_ulong,
            ) -> std::ffi::c_int;
            fn getppid() -> std::ffi::c_int;
        }
        let parent_pid = std::process::id() as std::ffi::c_int;
        // Ask the kernel to send SIGTERM if the desktop shell exits abruptly
        // (Ctrl+C, crash, or SIGKILL), bypassing Tauri's shutdown hooks.
        unsafe {
            cmd.pre_exec(move || {
                if prctl(PR_SET_PDEATHSIG, SIGTERM, 0, 0, 0) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                if getppid() != parent_pid {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::BrokenPipe,
                        "Parent process exited before server started",
                    ));
                }
                Ok(())
            });
        }
    }
    cmd
}

fn spawn_command_with_owner_thread(
    mut cmd: Command,
) -> Result<(Child, mpsc::Sender<()>), String> {
    let (result_tx, result_rx) = mpsc::channel();
    let (guard_tx, guard_rx) = mpsc::channel::<()>();

    thread::Builder::new()
        .name("flumemap-server-owner".to_string())
        .spawn(move || {
            let spawned = cmd
                .spawn()
                .map_err(|e| format!("Failed to launch FlumeMap server: {e}"));
            let ok = spawned.is_ok();
            let _ = result_tx.send(spawned);
            if ok {
                // On Linux, `PR_SET_PDEATHSIG` tracks the spawning OS thread.
                // Park this thread until the server handle is dropped.
                let _ = guard_rx.recv();
            }
        })
        .map_err(|e| format!("Failed to start server owner thread: {e}"))?;

    let child = result_rx
        .recv()
        .map_err(|_| "Server owner thread exited before spawning server.".to_string())??;
    Ok((child, guard_tx))
}

/// Spawn the local FlumeMap server for `repo_dir` and wait until `/api/overview` returns HTTP 200.
pub fn spawn_and_wait(repo_dir: &Path, log_path: Option<PathBuf>) -> Result<RunningServer, String> {
    if !repo_dir.is_dir() {
        return Err(format!(
            "Directory does not exist: {}",
            repo_dir.display()
        ));
    }

    let node_bin = find_node_binary().ok_or_else(|| {
        "Node.js (>=24) was not found on PATH. Install Node.js and restart FlumeMap.".to_string()
    })?;

    let exe_path = env::current_exe().ok();
    let exe_dir = exe_path.as_deref().and_then(Path::parent);
    let manifest_dir = option_env!("CARGO_MANIFEST_DIR").map(Path::new);
    let entry = resolve_cli_entry(exe_dir, manifest_dir, repo_dir, env::var_os("PATH").as_deref())
        .ok_or_else(|| {
            "Could not find FlumeMap CLI (`packages/cli/dist/bin.js` or `flumemap` on PATH). Run `pnpm build` first.".to_string()
        })?;

    let port = pick_free_port()?;
    let (mut child, owner_guard) =
        spawn_command_with_owner_thread(build_server_command(&node_bin, &entry, repo_dir, port))?;

    // Stream stderr line-by-line so post-startup crashes and runtime errors are
    // never swallowed, while retaining startup output for actionable failures.
    let stderr_tail = Arc::new(Mutex::new(String::new()));
    let ready = Arc::new(AtomicBool::new(false));
    if let Some(stderr) = child.stderr.take() {
        let tail = Arc::clone(&stderr_tail);
        let ready_flag = Arc::clone(&ready);
        let log_file = log_path;
        thread::Builder::new()
            .name("flumemap-server-stderr".to_string())
            .spawn(move || {
                for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                    if !ready_flag.load(Ordering::Relaxed) {
                        if let Ok(mut guard) = tail.lock() {
                            if !guard.is_empty() {
                                guard.push('\n');
                            }
                            guard.push_str(&line);
                        }
                    }
                    crate::logger::log_line(log_file.as_deref(), "server", &line);
                }
                if ready_flag.load(Ordering::Relaxed) {
                    crate::logger::log_line(
                        log_file.as_deref(),
                        "server",
                        "server stderr closed (process exited)",
                    );
                }
            })
            .ok();
    }

    if let Err(err) = wait_for_server_ready(port, DEFAULT_READY_TIMEOUT, &mut child, &stderr_tail) {
        terminate_child(child);
        drop(owner_guard);
        return Err(err);
    }
    ready.store(true, Ordering::Relaxed);

    Ok(RunningServer {
        child,
        url: format!("http://127.0.0.1:{port}"),
        _owner_guard: owner_guard,
    })
}

fn wait_for_server_ready(
    port: u16,
    timeout: Duration,
    child: &mut Child,
    stderr_tail: &Arc<Mutex<String>>,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|e| format!("Failed checking server status: {e}"))?
        {
            // Give the stderr reader thread a brief moment to flush.
            thread::sleep(Duration::from_millis(40));
            let detail = stderr_tail
                .lock()
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            return if detail.is_empty() {
                Err(format!("FlumeMap server exited early ({status})."))
            } else {
                Err(format!("FlumeMap server exited early ({status}):\n{detail}"))
            };
        }

        if probe_overview_ok(port) {
            return Ok(());
        }

        if Instant::now() >= deadline {
            return Err(format!(
                "Timed out waiting for FlumeMap server on http://127.0.0.1:{port}."
            ));
        }

        thread::sleep(POLL_INTERVAL);
    }
}

fn probe_overview_ok(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_millis(250)) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(250)));

    let req = format!(
        "GET /api/overview HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }

    let mut line = String::new();
    if BufReader::new(stream).read_line(&mut line).is_err() {
        return false;
    }
    line.contains(" 200 ")
}

/// Gracefully stop the spawned server process (SIGTERM on Unix, then SIGKILL if needed).
pub fn terminate_child(mut child: Child) {
    #[cfg(unix)]
    {
        let pgid = format!("-{}", child.id());
        let _ = Command::new("kill")
            .args(["-TERM", "--", &pgid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();

        let deadline = Instant::now() + SHUTDOWN_GRACE_PERIOD;
        while Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => thread::sleep(Duration::from_millis(25)),
                Err(_) => break,
            }
        }

        let _ = Command::new("kill")
            .args(["-KILL", "--", &pgid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }

    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!("flumemap-server-test-{label}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn pick_free_port_returns_nonzero_ephemeral_port() {
        let port = pick_free_port().unwrap();
        assert!(port > 0);
    }

    #[test]
    fn resolve_cli_entry_prefers_local_monorepo_dist() {
        let root = make_temp_dir("resolve");
        let manifest = root.join("packages/desktop/src-tauri");
        let cli_bin = root.join("packages/cli/dist/bin.js");
        fs::create_dir_all(&manifest).unwrap();
        fs::create_dir_all(cli_bin.parent().unwrap()).unwrap();
        fs::write(&cli_bin, "// stub").unwrap();

        let resolved = resolve_cli_entry(None, Some(&manifest), &root, None);
        assert_eq!(
            resolved,
            Some(CliEntry::NodeScript(cli_bin.canonicalize().unwrap()))
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn build_server_command_passes_serve_port_and_no_open() {
        let cmd = build_server_command(
            Path::new("/usr/bin/node"),
            &CliEntry::NodeScript(PathBuf::from("/opt/flumemap/bin.js")),
            Path::new("/tmp/my-repo"),
            43123,
        );
        let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect();
        assert_eq!(
            args,
            vec!["/opt/flumemap/bin.js", "serve", "--port", "43123", "--no-open"]
        );
        assert_eq!(cmd.get_current_dir(), Some(Path::new("/tmp/my-repo")));
    }

    #[test]
    fn find_in_path_locates_executable_and_skips_missing() {
        let dir = make_temp_dir("path");
        let bin = dir.join("fake-node");
        fs::write(&bin, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = fs::metadata(&bin).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&bin, perms).unwrap();
        }

        let path_var = env::join_paths([&dir]).unwrap();
        assert_eq!(find_in_path("fake-node", Some(&path_var)), Some(bin));
        assert_eq!(find_in_path("does-not-exist", Some(&path_var)), None);

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn server_owner_thread_keeps_child_alive_after_caller_thread_exits() {
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let cmd = build_server_command(
                Path::new("sh"),
                &CliEntry::GlobalBin(PathBuf::from("sleep")),
                Path::new("/tmp"),
                0,
            );
            // Replace args so we just run `sleep 5` under the same process/pdeathsig flags.
            let _ = cmd;
            let mut sleep_cmd = Command::new("sleep");
            sleep_cmd.arg("5").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            #[cfg(unix)]
            {
                use std::os::unix::process::CommandExt;
                sleep_cmd.process_group(0);
            }
            #[cfg(target_os = "linux")]
            {
                use std::os::unix::process::CommandExt;
                const PR_SET_PDEATHSIG: std::ffi::c_int = 1;
                const SIGTERM: std::ffi::c_ulong = 15;
                extern "C" {
                    fn prctl(
                        option: std::ffi::c_int,
                        arg2: std::ffi::c_ulong,
                        arg3: std::ffi::c_ulong,
                        arg4: std::ffi::c_ulong,
                        arg5: std::ffi::c_ulong,
                    ) -> std::ffi::c_int;
                }
                unsafe {
                    sleep_cmd.pre_exec(|| {
                        if prctl(PR_SET_PDEATHSIG, SIGTERM, 0, 0, 0) != 0 {
                            return Err(std::io::Error::last_os_error());
                        }
                        Ok(())
                    });
                }
            }
            tx.send(spawn_command_with_owner_thread(sleep_cmd)).unwrap();
        })
        .join()
        .unwrap();

        let (mut child, guard) = rx.recv().unwrap().unwrap();
        thread::sleep(Duration::from_millis(150));
        let status = child.try_wait().unwrap();
        terminate_child(child);
        drop(guard);
        assert!(status.is_none(), "child should stay alive after caller thread exits");
    }
}
