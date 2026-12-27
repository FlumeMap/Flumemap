//! Conditional Linux WebKitGTK / NVIDIA startup safeguards.
//!
//! Applied before Tauri initializes GTK/WebKit so the flags actually take effect.

use std::path::Path;

pub const GPU_OPT_IN_ENV: &str = "FLUMEMAP_GPU";
pub const WEBKIT_DMABUF_ENV: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
pub const NV_EXPLICIT_SYNC_ENV: &str = "__NV_DISABLE_EXPLICIT_SYNC";
pub const NVIDIA_DEVICE_PATH: &str = "/dev/nvidia0";

/// Compute the env vars to apply based on hardware presence and existing overrides.
pub fn compute_linux_env_overrides<F>(nvidia_present: bool, get_env: F) -> Vec<(&'static str, &'static str)>
where
    F: Fn(&str) -> Option<String>,
{
    if !nvidia_present {
        return Vec::new();
    }
    if get_env(GPU_OPT_IN_ENV).as_deref() == Some("1") {
        return Vec::new();
    }

    let mut to_set = Vec::new();
    if get_env(WEBKIT_DMABUF_ENV).is_none() {
        to_set.push((WEBKIT_DMABUF_ENV, "1"));
    }
    if get_env(NV_EXPLICIT_SYNC_ENV).is_none() {
        to_set.push((NV_EXPLICIT_SYNC_ENV, "1"));
    }
    to_set
}

/// Apply conditional NVIDIA/Wayland WebKitGTK safeguards on Linux.
/// Must run before Tauri/WebKit initialization.
pub fn apply_linux_env_safeguards() {
    #[cfg(target_os = "linux")]
    {
        let nvidia_present = Path::new(NVIDIA_DEVICE_PATH).exists();
        let vars = compute_linux_env_overrides(nvidia_present, |key| std::env::var(key).ok());
        for (key, value) in vars {
            std::env::set_var(key, value);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn lookup<'a>(map: &'a HashMap<&'a str, &'a str>) -> impl Fn(&str) -> Option<String> + 'a {
        move |key| map.get(key).map(|v| (*v).to_string())
    }

    #[test]
    fn no_overrides_without_nvidia_device() {
        let env = HashMap::new();
        assert!(compute_linux_env_overrides(false, lookup(&env)).is_empty());
    }

    #[test]
    fn sets_both_vars_when_nvidia_present_and_unset() {
        let env = HashMap::new();
        assert_eq!(
            compute_linux_env_overrides(true, lookup(&env)),
            vec![(WEBKIT_DMABUF_ENV, "1"), (NV_EXPLICIT_SYNC_ENV, "1")]
        );
    }

    #[test]
    fn respects_gpu_opt_in_flag() {
        let mut env = HashMap::new();
        env.insert(GPU_OPT_IN_ENV, "1");
        assert!(compute_linux_env_overrides(true, lookup(&env)).is_empty());
    }

    #[test]
    fn non_one_gpu_flag_still_applies_safeguards() {
        let mut env = HashMap::new();
        env.insert(GPU_OPT_IN_ENV, "0");
        assert_eq!(
            compute_linux_env_overrides(true, lookup(&env)),
            vec![(WEBKIT_DMABUF_ENV, "1"), (NV_EXPLICIT_SYNC_ENV, "1")]
        );
    }

    #[test]
    fn respects_explicit_user_env_overrides() {
        let mut env = HashMap::new();
        env.insert(WEBKIT_DMABUF_ENV, "0");
        assert_eq!(
            compute_linux_env_overrides(true, lookup(&env)),
            vec![(NV_EXPLICIT_SYNC_ENV, "1")]
        );

        env.insert(NV_EXPLICIT_SYNC_ENV, "0");
        assert!(compute_linux_env_overrides(true, lookup(&env)).is_empty());
    }
}
