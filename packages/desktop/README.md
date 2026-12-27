# `@flumemap/desktop` (Tauri v2 Shell)

Lightweight Tauri v2 desktop wrapper around the existing FlumeMap web UI and local Node.js server.

## Prerequisites

- **Rust toolchain** (`cargo`, `rustc`)
- **Node.js** (`>=24`) on `PATH` (not bundled in Spec 1)
- **Built FlumeMap packages** (`pnpm build` from repo root so `packages/cli/dist/bin.js` and `packages/ui/dist/` exist)
- **Linux system libraries:** `webkit2gtk-4.1`, `gtk+-3.0`, `librsvg-2.0`, `libsoup-3.0`, `openssl`

## Build & Run

```bash
# 1. Build JS/TS CLI and UI bundles from repo root
pnpm build

# 2. Build the Tauri shell (debug)
cd packages/desktop/src-tauri
cargo build

# 3. Run unit tests
cargo test

# 4. Launch with picker + Recent Repos
./target/debug/flumemap-app

# 5. Launch directly into a repo (skips picker)
./target/debug/flumemap-app /path/to/repo
```

## Linux NVIDIA / Wayland Safeguards

When `/dev/nvidia0` exists on Linux, `flumemap-app` automatically sets:

- `WEBKIT_DISABLE_DMABUF_RENDERER=1`
- `__NV_DISABLE_EXPLICIT_SYNC=1`

before GTK/WebKit initializes, unless already set by the user or opted out with:

```bash
FLUMEMAP_GPU=1 ./target/debug/flumemap-app
```

## Manual Linux Go/No-Go Smoothness Check (Issue #41)

Before starting Spec 2 (#42, embedded terminal), run the app against a real repository and record observations in a comment on #41:

1. Launch `./target/debug/flumemap-app <real-repo-path>`.
2. Pan and zoom the React Flow canvas rapidly (trackpad/mouse wheel + drag).
3. Fold and unfold modules / file groups.
4. Click nodes and inspect highlight cards and the right detail pane.
5. Close the window and verify no orphan `node` server process remains: `pgrep -fa "flumemap.*serve"`.
6. (Optional) Test missing-Node error card with `PATH=/usr/bin:/bin ./target/debug/flumemap-app` (on systems where `node` is outside `/usr/bin`).
