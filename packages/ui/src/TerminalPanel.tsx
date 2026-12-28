import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createTauriPtyClient,
  type TauriPtyClient,
  type TauriUnlistenFn,
} from "./tauri-pty.js";

const DEFAULT_RESIZE_DEBOUNCE_MS = 100;
const SOFTWARE_RENDERER_PATTERN = /swiftshader|llvmpipe|software|basic render/i;
// Focus in/out and DSR/DA/OSC/DCS replies emitted by xterm.js on its own (not user typing).
const TERMINAL_AUTO_RESPONSE_PATTERN = /^\x1b(\[[IO]|\[\??[\d;]*[Rcn]|[\]P_])/;

/**
 * Probes whether hardware-accelerated WebGL is available and not backed by a
 * software rasterizer (e.g., llvmpipe or SwiftShader on Linux/WebKitGTK).
 */
export function shouldUseWebglAddon(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    if (!gl) return false;
    const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(
      debugInfo
        ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER),
    );
    return !SOFTWARE_RENDERER_PATTERN.test(renderer);
  } catch {
    return false;
  }
}

export interface TerminalPanelHandle {
  /** Writes text directly into the active PTY session (e.g., from the Focus bridge). */
  write: (data: string) => Promise<void>;
  /** Focuses the embedded terminal input. */
  focus: () => void;
}

export interface TerminalPanelProps {
  /** Optional PTY client override (defaults to the Tauri global IPC adapter). */
  ptyClient?: TauriPtyClient;
  /** Debounce delay in ms for container resize -> `fit()` + `pty_resize`. */
  resizeDebounceMs?: number;
  /** Called when the active shell exits. */
  onExit?: () => void;
  /** Called with `true` after the PTY finishes spawning and `false` on exit/unmount. */
  onReadyChange?: (ready: boolean) => void;
  /** Called when the user types or pastes directly into the terminal. */
  onUserInput?: () => void;
  className?: string;
}

/**
 * Self-contained embedded xterm.js terminal connected to the Tauri PTY bridge.
 * Falls back cleanly from WebGL to the standard DOM renderer on failure or context loss,
 * and degrades gracefully to a static notice outside Tauri (browser mode).
 */
export const TerminalPanel = forwardRef<TerminalPanelHandle, TerminalPanelProps>(
  function TerminalPanel(
    {
      ptyClient,
      resizeDebounceMs = DEFAULT_RESIZE_DEBOUNCE_MS,
      onExit,
      onReadyChange,
      onUserInput,
      className = "",
    },
    ref,
  ) {
    const client = useMemo(() => ptyClient ?? createTauriPtyClient(), [ptyClient]);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const terminalRef = useRef<Terminal | null>(null);
    const onExitRef = useRef(onExit);
    onExitRef.current = onExit;
    const onReadyChangeRef = useRef(onReadyChange);
    onReadyChangeRef.current = onReadyChange;
    const onUserInputRef = useRef(onUserInput);
    onUserInputRef.current = onUserInput;

    const [error, setError] = useState<string | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        write: async (data: string) => {
          if (!client.isAvailable) return;
          await client.write(data);
        },
        focus: () => {
          terminalRef.current?.focus();
        },
      }),
      [client],
    );

    useEffect(() => {
      if (!client.isAvailable) return;
      const container = containerRef.current;
      if (!container) return;

      const terminal = new Terminal({
        cursorBlink: true,
        fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
        fontSize: 13,
        theme: {
          background: "#0b0e14",
          foreground: "#e4e4e7",
          cursor: "#38bdf8",
          selectionBackground: "rgba(56, 189, 248, 0.25)",
        },
      });
      terminalRef.current = terminal;

      const fitAddon = new FitAddon();
      terminal.loadAddon(fitAddon);
      terminal.open(container);

      // WebGL can throw, lose context, or fall back to slow software rasterizers
      // (Linux/NVIDIA/WebKitGTK); use xterm's standard DOM renderer in those cases.
      let webglAddon: WebglAddon | null = null;
      let candidate: WebglAddon | null = null;
      if (shouldUseWebglAddon()) {
        try {
          candidate = new WebglAddon();
          const activeCandidate = candidate;
          activeCandidate.onContextLoss(() => {
            activeCandidate.dispose();
            if (webglAddon === activeCandidate) {
              webglAddon = null;
            }
          });
          terminal.loadAddon(activeCandidate);
          webglAddon = activeCandidate;
        } catch {
          candidate?.dispose();
          webglAddon = null;
        }
      }

      try {
        fitAddon.fit();
      } catch {
        // Container may have zero dimensions during initial layout.
      }

      let disposed = false;
      let refreshFrameId: number | null = null;
      let unlistenData: TauriUnlistenFn | null = null;
      let unlistenExit: TauriUnlistenFn | null = null;

      // Schedule a single-row repaint on the next frame so WebKitGTK does not hold
      // the latest typed character until the next cursor blink tick.
      const scheduleCursorRowRefresh = () => {
        if (refreshFrameId !== null) return;
        refreshFrameId = window.requestAnimationFrame(() => {
          refreshFrameId = null;
          if (disposed) return;
          const row = terminal.buffer.active.cursorY;
          terminal.refresh(row, row);
        });
      };

      const dataSubscription = terminal.onData((data) => {
        if (!TERMINAL_AUTO_RESPONSE_PATTERN.test(data)) {
          onUserInputRef.current?.();
        }
        void client.write(data).catch(() => {});
      });

      terminal.attachCustomKeyEventHandler((event) => {
        if (event.type !== "keydown") return true;
        if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return true;
        const key = event.key.toLowerCase();
        if (key === "c") {
          if (terminal.hasSelection()) {
            void navigator.clipboard?.writeText(terminal.getSelection()).catch(() => {});
          }
          return false;
        }
        if (key === "v") {
          void navigator.clipboard
            ?.readText()
            .then((text) => {
              if (!disposed && text) {
                terminal.paste(text);
              }
            })
            .catch(() => {});
          return false;
        }
        return true;
      });

      const startSession = async () => {
        try {
          // Attach listeners before spawning so initial prompt output is not missed.
          const [offData, offExit] = await Promise.all([
            client.onData((chunk) => {
              if (!disposed) {
                terminal.write(chunk);
                scheduleCursorRowRefresh();
              }
            }),
            client.onExit(() => {
              if (!disposed) {
                onReadyChangeRef.current?.(false);
                onExitRef.current?.();
              }
            }),
          ]);

          if (disposed) {
            offData();
            offExit();
            return;
          }

          unlistenData = offData;
          unlistenExit = offExit;

          await client.spawn({
            cols: terminal.cols,
            rows: terminal.rows,
          });
          if (!disposed) {
            terminal.focus();
            onReadyChangeRef.current?.(true);
          }
        } catch (err) {
          if (!disposed) {
            const message = err instanceof Error ? err.message : String(err);
            setError(message);
          }
        }
      };

      void startSession();

      let resizeTimer: ReturnType<typeof setTimeout> | null = null;
      const observer =
        typeof ResizeObserver !== "undefined"
          ? new ResizeObserver(() => {
              if (resizeTimer !== null) {
                clearTimeout(resizeTimer);
              }
              resizeTimer = setTimeout(() => {
                resizeTimer = null;
                if (disposed) return;
                // Skip fitting while hidden (`display: none`) so collapsing the dock
                // does not push a bogus resize to the active PTY.
                if (container.clientWidth === 0 || container.clientHeight === 0) return;
                try {
                  fitAddon.fit();
                } catch {
                  return;
                }
                void client.resize(terminal.cols, terminal.rows).catch(() => {});
              }, resizeDebounceMs);
            })
          : null;

      observer?.observe(container);

      return () => {
        disposed = true;
        onReadyChangeRef.current?.(false);
        if (refreshFrameId !== null) {
          window.cancelAnimationFrame(refreshFrameId);
          refreshFrameId = null;
        }
        if (resizeTimer !== null) {
          clearTimeout(resizeTimer);
        }
        observer?.disconnect();
        dataSubscription.dispose();
        unlistenData?.();
        unlistenExit?.();
        void client.close().catch(() => {});
        webglAddon?.dispose();
        fitAddon.dispose();
        terminal.dispose();
        terminalRef.current = null;
      };
    }, [client, resizeDebounceMs]);

    if (!client.isAvailable) {
      return (
        <div
          data-testid="terminal-unavailable"
          className={`flex h-full w-full items-center justify-center bg-[#0b0e14] px-4 text-center text-xs text-zinc-400 ${className}`}
        >
          Embedded terminal is available in the FlumeMap desktop app.
        </div>
      );
    }

    return (
      // Keep padding on the outer wrapper so FitAddon measures the exact content box
      // of containerRef (border-box height includes padding, which would add ~1 extra row).
      <div className={`relative h-full w-full overflow-hidden bg-[#0b0e14] p-2 ${className}`}>
        <div
          ref={containerRef}
          data-testid="terminal-container"
          className="h-full w-full"
        />
        {error ? (
          <div
            role="alert"
            className="absolute inset-x-2 bottom-2 rounded border border-rose-400/40 bg-rose-950/90 px-3 py-1.5 text-xs text-rose-200"
          >
            Terminal error: {error}
          </div>
        ) : null}
      </div>
    );
  },
);
