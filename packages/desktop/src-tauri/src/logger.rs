//! Lightweight rotating file logger for the desktop shell (`app.log`).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LOG_BYTES: u64 = 512 * 1024;

/// Resolve the rotating log file path inside the OS app-log directory.
pub fn app_log_path(log_dir: &Path) -> PathBuf {
    log_dir.join("app.log")
}

fn rotate_if_needed(path: &Path) {
    let len = match fs::metadata(path) {
        Ok(m) => m.len(),
        Err(_) => return,
    };
    if len < MAX_LOG_BYTES {
        return;
    }
    let backup = path.with_extension("log.old");
    let _ = fs::remove_file(&backup);
    let _ = fs::rename(path, &backup);
}

fn unix_timestamp_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Emit a diagnostic line to stderr and, when available, append it to `app.log`.
pub fn log_line(log_path: Option<&Path>, tag: &str, message: &str) {
    let line = format!("[{}][{tag}] {message}", unix_timestamp_secs());
    eprintln!("{line}");

    let Some(path) = log_path else {
        return;
    };
    if let Some(parent) = path.parent() {
        if fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    rotate_if_needed(path);
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{line}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("flumemap-logger-test-{label}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn appends_lines_and_creates_parent_directories() {
        let root = make_temp_dir("append");
        let log_file = app_log_path(&root.join("nested/logs"));

        log_line(Some(&log_file), "server", "first line");
        log_line(Some(&log_file), "server", "second line");

        let contents = fs::read_to_string(&log_file).unwrap();
        assert!(contents.contains("[server] first line"));
        assert!(contents.contains("[server] second line"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rotates_log_file_when_size_cap_is_exceeded() {
        let root = make_temp_dir("rotate");
        let log_file = app_log_path(&root);
        fs::write(&log_file, vec![b'x'; MAX_LOG_BYTES as usize]).unwrap();

        log_line(Some(&log_file), "server", "after rotate");

        let backup = log_file.with_extension("log.old");
        assert!(backup.is_file());
        assert_eq!(fs::metadata(&backup).unwrap().len(), MAX_LOG_BYTES);
        let current = fs::read_to_string(&log_file).unwrap();
        assert!(current.contains("[server] after rotate"));

        let _ = fs::remove_dir_all(&root);
    }
}
