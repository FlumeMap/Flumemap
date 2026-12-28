import { RotateCw, Terminal, X } from "lucide-react";
import { forwardRef, useCallback, useEffect, useRef, useState } from "react";
import { TerminalPanel, type TerminalPanelHandle } from "./TerminalPanel.js";
import type { TauriPtyClient } from "./tauri-pty.js";

export const DEFAULT_TERMINAL_HEIGHT = 260;
export const MIN_TERMINAL_HEIGHT = 120;
const MAX_TERMINAL_HEIGHT_RATIO = 0.7;

/** Computes the maximum allowed dock height for a given viewport height. */
function getMaxTerminalHeight(viewportHeight: number): number {
  return Math.max(
    MIN_TERMINAL_HEIGHT,
    Math.floor(viewportHeight * MAX_TERMINAL_HEIGHT_RATIO),
  );
}

/** Clamps dock height within sensible min/max bounds relative to the viewport. */
export function clampTerminalHeight(height: number, viewportHeight: number): number {
  return Math.min(getMaxTerminalHeight(viewportHeight), Math.max(MIN_TERMINAL_HEIGHT, Math.round(height)));
}

export interface TerminalDockProps {
  /** Whether the dock is currently visible. Closing hides it without killing the PTY. */
  open: boolean;
  /** Identifies the active repository; changing it restarts the shell session. */
  repoKey: string;
  /** Active Tauri PTY client (dock renders nothing when `!ptyClient.isAvailable`). */
  ptyClient: TauriPtyClient;
  /** Called when the user clicks the dock's hide button. */
  onClose: () => void;
  /** Called with `true` after the PTY finishes spawning and `false` on exit/unmount. */
  onReadyChange?: (ready: boolean) => void;
  /** Called when the user types or pastes directly into the terminal. */
  onUserInput?: () => void;
}

/**
 * Full-width bottom terminal dock (VS Code style) mounted below both side panels.
 * Spawns lazily on first open, keeps the PTY alive while hidden, and supports
 * drag-resizing its top border within viewport-relative bounds.
 */
export const TerminalDock = forwardRef<TerminalPanelHandle, TerminalDockProps>(
  function TerminalDock({ open, repoKey, ptyClient, onClose, onReadyChange, onUserInput }, ref) {
    const [hasOpened, setHasOpened] = useState(open);
    const [sessionId, setSessionId] = useState(0);
    const [height, setHeight] = useState(DEFAULT_TERMINAL_HEIGHT);
    const [viewportHeight, setViewportHeight] = useState(() =>
      typeof window !== "undefined" ? window.innerHeight : 900,
    );
    const dragCleanupRef = useRef<(() => void) | null>(null);

    useEffect(() => {
      if (open) setHasOpened(true);
    }, [open]);

    useEffect(() => {
      const onWindowResize = () => {
        setViewportHeight(window.innerHeight);
      };
      window.addEventListener("resize", onWindowResize);
      return () => {
        window.removeEventListener("resize", onWindowResize);
        dragCleanupRef.current?.();
      };
    }, []);

    const handleResizeStart = useCallback(
      (event: React.MouseEvent<HTMLDivElement>) => {
        event.preventDefault();
        dragCleanupRef.current?.();

        const startY = event.clientY;
        const startHeight = height;

        const onMouseMove = (moveEvent: MouseEvent) => {
          const deltaY = startY - moveEvent.clientY;
          setHeight(clampTerminalHeight(startHeight + deltaY, window.innerHeight));
        };

        const cleanup = () => {
          window.removeEventListener("mousemove", onMouseMove);
          window.removeEventListener("mouseup", cleanup);
          dragCleanupRef.current = null;
        };

        dragCleanupRef.current = cleanup;
        window.addEventListener("mousemove", onMouseMove);
        window.addEventListener("mouseup", cleanup);
      },
      [height],
    );

    if (!ptyClient.isAvailable || !hasOpened) {
      return null;
    }

    const maxHeight = getMaxTerminalHeight(viewportHeight);
    const clampedHeight = clampTerminalHeight(height, viewportHeight);

    return (
      <section
        data-testid="terminal-dock"
        aria-label="Embedded terminal"
        style={{ height: `${clampedHeight}px` }}
        className={`relative flex w-full shrink-0 flex-col border-t border-white/[0.08] bg-[#0b0e14] ${
          open ? "" : "hidden"
        }`}
      >
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize terminal dock"
          aria-valuemin={MIN_TERMINAL_HEIGHT}
          aria-valuemax={maxHeight}
          aria-valuenow={clampedHeight}
          onMouseDown={handleResizeStart}
          className="absolute inset-x-0 -top-1 z-10 h-2 cursor-ns-resize transition-colors hover:bg-emerald-500/30"
        />

        <div className="flex h-8 w-full shrink-0 items-center justify-between border-b border-white/[0.08] bg-[#0b0d11] px-3">
          <div className="flex items-center gap-2 font-mono text-[0.6875rem] text-zinc-300">
            <Terminal className="h-3.5 w-3.5 text-emerald-400" />
            <span>Terminal</span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setSessionId((prev) => prev + 1)}
              aria-label="Restart terminal"
              title="Restart terminal"
              className="inline-flex h-6 w-6 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
            >
              <RotateCw className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Hide terminal"
              title="Hide terminal"
              className="inline-flex h-6 w-6 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden">
          <TerminalPanel
            key={`${repoKey}:${sessionId}`}
            ref={ref}
            ptyClient={ptyClient}
            onReadyChange={onReadyChange}
            onUserInput={onUserInput}
          />
        </div>
      </section>
    );
  },
);
