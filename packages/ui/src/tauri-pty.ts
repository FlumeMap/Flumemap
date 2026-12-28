/** Event emitted by the desktop Rust backend when the active PTY produces output. */
export const PTY_DATA_EVENT = "pty://data";
/** Event emitted by the desktop Rust backend when the active PTY shell exits. */
export const PTY_EXIT_EVENT = "pty://exit";

export type TauriUnlistenFn = () => void;

export interface TauriEvent<T> {
  payload: T;
}

export interface TauriGlobal {
  core?: {
    invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  event?: {
    listen?: <T = unknown>(
      event: string,
      handler: (event: TauriEvent<T>) => void,
    ) => Promise<TauriUnlistenFn>;
  };
}

export interface TauriWindowLike {
  __TAURI__?: TauriGlobal;
}

export interface PtySpawnOptions {
  cols?: number;
  rows?: number;
}

export interface TauriPtyClient {
  readonly isAvailable: boolean;
  getActiveRepo: () => Promise<string | null>;
  spawn: (options?: PtySpawnOptions) => Promise<void>;
  write: (data: string) => Promise<void>;
  resize: (cols: number, rows: number) => Promise<void>;
  close: () => Promise<void>;
  onData: (handler: (chunk: string) => void) => Promise<TauriUnlistenFn>;
  onExit: (handler: () => void) => Promise<TauriUnlistenFn>;
}

const noop = () => {};

function getDefaultWindow(): TauriWindowLike | undefined {
  return typeof window !== "undefined" ? (window as unknown as TauriWindowLike) : undefined;
}

/** Returns true when running inside a Tauri webview with `withGlobalTauri` enabled. */
export function isTauriRuntime(win: TauriWindowLike | undefined = getDefaultWindow()): boolean {
  return typeof win?.__TAURI__?.core?.invoke === "function";
}

/**
 * Thin adapter over Tauri's global IPC API for the single active PTY session.
 * Degrades cleanly to no-ops outside Tauri (browser mode).
 */
export function createTauriPtyClient(
  win: TauriWindowLike | undefined = getDefaultWindow(),
): TauriPtyClient {
  const invoke = win?.__TAURI__?.core?.invoke;
  const listen = win?.__TAURI__?.event?.listen;

  if (typeof invoke !== "function") {
    return {
      isAvailable: false,
      getActiveRepo: async () => null,
      spawn: async () => {},
      write: async () => {},
      resize: async () => {},
      close: async () => {},
      onData: async () => noop,
      onExit: async () => noop,
    };
  }

  return {
    isAvailable: true,
    getActiveRepo: async () => (await invoke<string | null>("get_active_repo")) ?? null,
    spawn: async (options = {}) => {
      await invoke<void>("pty_spawn", {
        cols: options.cols,
        rows: options.rows,
      });
    },
    write: async (data) => {
      await invoke<void>("pty_write", { data });
    },
    resize: async (cols, rows) => {
      await invoke<void>("pty_resize", { cols, rows });
    },
    close: async () => {
      await invoke<void>("pty_close");
    },
    onData: async (handler) => {
      if (typeof listen !== "function") return noop;
      return listen<string>(PTY_DATA_EVENT, (event) => {
        if (typeof event.payload === "string") {
          handler(event.payload);
        }
      });
    },
    onExit: async (handler) => {
      if (typeof listen !== "function") return noop;
      return listen<unknown>(PTY_EXIT_EVENT, () => {
        handler();
      });
    },
  };
}
