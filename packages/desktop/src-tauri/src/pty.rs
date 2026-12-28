//! Single active PTY shell session backed by `portable-pty`.

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

const DEFAULT_COLS: u16 = 80;
const DEFAULT_ROWS: u16 = 24;
const READ_BUF_SIZE: usize = 4096;

/// Event emitted to the webview when the active PTY produces output.
pub const PTY_DATA_EVENT: &str = "pty://data";
/// Event emitted to the webview when the active PTY shell exits.
pub const PTY_EXIT_EVENT: &str = "pty://exit";

/// Resolve the default shell on Unix (`$SHELL`, falling back to `/bin/sh`).
#[cfg_attr(not(unix), allow(dead_code))]
pub fn resolve_unix_shell<F>(get_env: F) -> String
where
    F: Fn(&str) -> Option<String>,
{
    get_env("SHELL")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/bin/sh".to_string())
}

/// Resolve the default shell on Windows (`pwsh`, `powershell.exe`, `$COMSPEC`, then `cmd.exe`).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn resolve_windows_shell<E, P>(get_env: E, exists_in_path: P) -> String
where
    E: Fn(&str) -> Option<String>,
    P: Fn(&str) -> bool,
{
    for candidate in ["pwsh.exe", "pwsh", "powershell.exe", "powershell"] {
        if exists_in_path(candidate) {
            return candidate.to_string();
        }
    }
    get_env("COMSPEC")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "cmd.exe".to_string())
}

/// Resolve the default interactive shell for the current platform.
pub fn resolve_default_shell() -> String {
    #[cfg(unix)]
    {
        resolve_unix_shell(|key| std::env::var(key).ok())
    }
    #[cfg(windows)]
    {
        let path_var = std::env::var_os("PATH");
        resolve_windows_shell(
            |key| std::env::var(key).ok(),
            |bin| crate::server::find_in_path(bin, path_var.as_deref()).is_some(),
        )
    }
}

struct PtySession {
    id: u64,
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
}

impl PtySession {
    fn terminate(mut self) {
        // Drop writer and master before waiting so the shell sees EOF/SIGHUP.
        drop(self.writer);
        drop(self.master);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Manages at most one active PTY shell session at a time.
#[derive(Default)]
pub struct PtyManager {
    session: Arc<Mutex<Option<PtySession>>>,
    next_id: AtomicU64,
}

impl PtyManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Spawn a new shell session in `cwd`, closing any existing session first.
    pub fn spawn<F, G>(
        &self,
        cwd: &Path,
        cols: Option<u16>,
        rows: Option<u16>,
        on_data: F,
        on_exit: G,
    ) -> Result<(), String>
    where
        F: Fn(String) + Send + 'static,
        G: Fn() + Send + 'static,
    {
        if !cwd.is_dir() {
            return Err(format!("Working directory does not exist: {}", cwd.display()));
        }

        self.close();

        let size = PtySize {
            rows: rows.unwrap_or(DEFAULT_ROWS).max(1),
            cols: cols.unwrap_or(DEFAULT_COLS).max(1),
            pixel_width: 0,
            pixel_height: 0,
        };

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(size)
            .map_err(|e| format!("Failed to open PTY: {e}"))?;

        let shell = resolve_default_shell();
        let mut cmd = CommandBuilder::new(&shell);
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to spawn shell '{shell}': {e}"))?;
        // Dropping the slave in the parent ensures reader receives EOF when the shell exits.
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Failed to clone PTY reader: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("Failed to open PTY writer: {e}"))?;

        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let prev = {
            let mut guard = self
                .session
                .lock()
                .map_err(|_| "Internal error: PTY state lock poisoned.".to_string())?;
            guard.replace(PtySession {
                id,
                writer,
                master: pair.master,
                child,
            })
        };
        if let Some(old) = prev {
            old.terminate();
        }

        let session_ref = Arc::clone(&self.session);
        thread::spawn(move || {
            let mut buf = [0u8; READ_BUF_SIZE];
            let mut pending = Vec::<u8>::new();
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        pending.extend_from_slice(&buf[..n]);
                        let text = drain_utf8_prefix(&mut pending);
                        if !text.is_empty() {
                            on_data(text);
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }

            if !pending.is_empty() {
                on_data(String::from_utf8_lossy(&pending).into_owned());
            }

            // Only emit exit if this thread still owns the current session.
            let should_emit = if let Ok(mut guard) = session_ref.lock() {
                if guard.as_ref().map(|s| s.id) == Some(id) {
                    if let Some(mut finished) = guard.take() {
                        let _ = finished.child.wait();
                    }
                    true
                } else {
                    false
                }
            } else {
                false
            };

            if should_emit {
                on_exit();
            }
        });

        Ok(())
    }

    /// Write raw bytes/text to the active PTY session.
    pub fn write(&self, data: &str) -> Result<(), String> {
        let mut guard = self
            .session
            .lock()
            .map_err(|_| "Internal error: PTY state lock poisoned.".to_string())?;
        let session = guard
            .as_mut()
            .ok_or_else(|| "No active PTY session.".to_string())?;
        session
            .writer
            .write_all(data.as_bytes())
            .and_then(|_| session.writer.flush())
            .map_err(|e| format!("Failed to write to PTY: {e}"))
    }

    /// Resize the active PTY session.
    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        let guard = self
            .session
            .lock()
            .map_err(|_| "Internal error: PTY state lock poisoned.".to_string())?;
        let session = guard
            .as_ref()
            .ok_or_else(|| "No active PTY session.".to_string())?;
        session
            .master
            .resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed to resize PTY: {e}"))
    }

    /// Terminate and drop the active PTY session, if any.
    pub fn close(&self) {
        let session = self.session.lock().ok().and_then(|mut guard| guard.take());
        if let Some(s) = session {
            s.terminate();
        }
    }

    #[cfg(test)]
    pub fn is_active(&self) -> bool {
        self.session
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }
}

/// Convert complete UTF-8 bytes at the front of `buf`, leaving any trailing
/// incomplete multi-byte sequence for the next read.
fn drain_utf8_prefix(buf: &mut Vec<u8>) -> String {
    match std::str::from_utf8(buf) {
        Ok(s) => {
            let out = s.to_string();
            buf.clear();
            out
        }
        Err(err) => {
            let valid_up_to = err.valid_up_to();
            let mut out = String::from_utf8_lossy(&buf[..valid_up_to]).into_owned();
            if let Some(error_len) = err.error_len() {
                out.push('\u{FFFD}');
                buf.drain(..valid_up_to + error_len);
            } else {
                buf.drain(..valid_up_to);
            }
            out
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    #[test]
    fn resolve_unix_shell_uses_env_or_falls_back_to_bin_sh() {
        assert_eq!(
            resolve_unix_shell(|k| (k == "SHELL").then(|| "/bin/zsh".to_string())),
            "/bin/zsh"
        );
        assert_eq!(
            resolve_unix_shell(|k| (k == "SHELL").then(|| "   ".to_string())),
            "/bin/sh"
        );
        assert_eq!(resolve_unix_shell(|_| None), "/bin/sh");
    }

    #[test]
    fn resolve_windows_shell_prefers_pwsh_then_powershell_then_comspec() {
        assert_eq!(
            resolve_windows_shell(|_| None, |bin| bin == "pwsh.exe"),
            "pwsh.exe"
        );
        assert_eq!(
            resolve_windows_shell(|_| None, |bin| bin == "powershell.exe"),
            "powershell.exe"
        );
        assert_eq!(
            resolve_windows_shell(
                |k| (k == "COMSPEC").then(|| r"C:\Windows\System32\cmd.exe".to_string()),
                |_| false
            ),
            r"C:\Windows\System32\cmd.exe"
        );
        assert_eq!(resolve_windows_shell(|_| None, |_| false), "cmd.exe");
    }

    #[test]
    fn drain_utf8_prefix_preserves_split_multibyte_sequence() {
        let mut buf = "hi €".as_bytes().to_vec();
        let last = buf.pop().unwrap();
        let first_chunk = drain_utf8_prefix(&mut buf);
        assert_eq!(first_chunk, "hi ");
        assert_eq!(buf.len(), 2);

        buf.push(last);
        let second_chunk = drain_utf8_prefix(&mut buf);
        assert_eq!(second_chunk, "€");
        assert!(buf.is_empty());
    }

    #[test]
    fn spawn_write_resize_and_close_pty_session() {
        let manager = PtyManager::new();
        let cwd = std::env::temp_dir();
        let (tx, rx) = mpsc::channel::<String>();

        manager
            .spawn(&cwd, Some(100), Some(30), move |chunk| {
                let _ = tx.send(chunk);
            }, || {})
            .expect("spawn should succeed");
        assert!(manager.is_active());

        manager.resize(120, 40).expect("resize should succeed");
        manager
            .write("echo FLUMEMAP_PTY_OK\n")
            .expect("write should succeed");

        let mut output = String::new();
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && !output.contains("FLUMEMAP_PTY_OK") {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(200)) {
                output.push_str(&chunk);
            }
        }
        assert!(
            output.contains("FLUMEMAP_PTY_OK"),
            "expected PTY output to contain marker, got: {output:?}"
        );

        manager.close();
        assert!(!manager.is_active());
        assert!(manager.write("echo nope\n").is_err());
    }

    #[test]
    fn spawning_new_session_replaces_previous_without_stale_exit() {
        let manager = PtyManager::new();
        let cwd = std::env::temp_dir();
        let (exit_tx, exit_rx) = mpsc::channel::<&'static str>();
        let first_tx = exit_tx.clone();

        manager
            .spawn(&cwd, Some(80), Some(24), |_| {}, move || {
                let _ = first_tx.send("first");
            })
            .expect("first spawn should succeed");

        manager
            .spawn(&cwd, Some(80), Some(24), |_| {}, move || {
                let _ = exit_tx.send("second");
            })
            .expect("second spawn should succeed");

        assert!(manager.is_active());
        assert_ne!(exit_rx.recv_timeout(Duration::from_millis(250)).ok(), Some("first"));
        manager.close();
        assert!(!manager.is_active());
    }

    #[test]
    fn spawn_rejects_missing_directory() {
        let manager = PtyManager::new();
        let missing = Path::new("/tmp/flumemap-definitely-does-not-exist-987654");
        assert!(manager.spawn(missing, None, None, |_| {}, || {}).is_err());
        assert!(!manager.is_active());
    }
}
