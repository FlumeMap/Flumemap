//! Persistent Recent Repos list stored in the OS app-config directory.

use std::fs;
use std::path::{Path, PathBuf};

pub const RECENT_REPOS_FILENAME: &str = "recent-repos.json";
pub const MAX_RECENT_REPOS: usize = 10;

/// Load recent repository paths from a JSON file; returns empty list if missing or invalid.
pub fn load_recent_repos(path: &Path) -> Vec<String> {
    let raw = match fs::read_to_string(path) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    serde_json::from_str::<Vec<String>>(&raw).unwrap_or_default()
}

/// Insert `repo` at the front, deduplicating existing entries and capping length.
pub fn add_recent_repo_entry(existing: Vec<String>, repo: String, max_items: usize) -> Vec<String> {
    let mut updated = Vec::with_capacity(existing.len() + 1);
    updated.push(repo.clone());
    for entry in existing {
        if entry != repo {
            updated.push(entry);
        }
    }
    updated.truncate(max_items);
    updated
}

/// Persist a recent repository path to `store_path`, returning the updated list.
pub fn record_recent_repo(store_path: &Path, repo: &Path) -> Result<Vec<String>, String> {
    let canonical = fs::canonicalize(repo).unwrap_or_else(|_| repo.to_path_buf());
    let repo_str = canonical.to_string_lossy().to_string();
    let updated = add_recent_repo_entry(load_recent_repos(store_path), repo_str, MAX_RECENT_REPOS);

    if let Some(parent) = store_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create config directory {}: {e}", parent.display()))?;
    }
    let json = serde_json::to_string_pretty(&updated)
        .map_err(|e| format!("Failed to serialize recent repos: {e}"))?;
    fs::write(store_path, json)
        .map_err(|e| format!("Failed to write {}: {e}", store_path.display()))?;

    Ok(updated)
}

pub fn recent_repos_path(config_dir: &Path) -> PathBuf {
    config_dir.join(RECENT_REPOS_FILENAME)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_store_path(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir()
            .join(format!("flumemap-recents-test-{label}-{nanos}"))
            .join(RECENT_REPOS_FILENAME)
    }

    #[test]
    fn deduplicates_and_moves_existing_to_front() {
        let initial = vec!["/a".to_string(), "/b".to_string(), "/c".to_string()];
        let updated = add_recent_repo_entry(initial, "/b".to_string(), 10);
        assert_eq!(updated, vec!["/b", "/a", "/c"]);
    }

    #[test]
    fn caps_list_at_max_items() {
        let initial: Vec<String> = (0..10).map(|i| format!("/repo-{i}")).collect();
        let updated = add_recent_repo_entry(initial, "/new".to_string(), MAX_RECENT_REPOS);
        assert_eq!(updated.len(), MAX_RECENT_REPOS);
        assert_eq!(updated[0], "/new");
        assert!(!updated.contains(&"/repo-9".to_string()));
    }

    #[test]
    fn persists_and_reloads_round_trip() {
        let path = temp_store_path("roundtrip");
        let dir = path.parent().unwrap().to_path_buf();
        let _ = fs::create_dir_all(&dir);

        assert!(load_recent_repos(&path).is_empty());

        let first = record_recent_repo(&path, &dir).unwrap();
        assert_eq!(first.len(), 1);
        let reloaded = load_recent_repos(&path);
        assert_eq!(reloaded, first);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn malformed_json_returns_empty_list() {
        let path = temp_store_path("malformed");
        let dir = path.parent().unwrap().to_path_buf();
        fs::create_dir_all(&dir).unwrap();
        fs::write(&path, "{not valid json").unwrap();

        assert!(load_recent_repos(&path).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
