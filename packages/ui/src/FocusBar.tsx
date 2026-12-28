import type { FocusStore } from "@flumemap/core";
import { ChevronDown, Crosshair, History, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  FOCUS_TONE_STYLES,
  formatFocusEntrySummary,
} from "./focus-transport.js";

export interface FocusBarProps {
  focusStore: FocusStore;
  onClearFocus: () => void;
  onRestoreFocus: (entryId: string) => void;
  onSetMaxHistory: (maxHistory: number) => void;
}

/**
 * Compact Focus bar displaying the active Focus label/summary, target count,
 * bounded History dropdown with editable maxHistory, and Clear action.
 */
export function FocusBar({
  focusStore,
  onClearFocus,
  onRestoreFocus,
  onSetMaxHistory,
}: FocusBarProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [maxHistoryDraft, setMaxHistoryDraft] = useState(String(focusStore.maxHistory));
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMaxHistoryDraft(String(focusStore.maxHistory));
  }, [focusStore.maxHistory]);

  useEffect(() => {
    if (!historyOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (dropdownRef.current && e.target instanceof Node && !dropdownRef.current.contains(e.target)) {
        setHistoryOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setHistoryOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [historyOpen]);

  const active = focusStore.active;
  if (!active && focusStore.history.length === 0) {
    return null;
  }

  const primaryTone = active?.items[0]?.tone ?? "info";
  const toneStyle = FOCUS_TONE_STYLES[primaryTone];

  const commitMaxHistory = (rawValue: string = maxHistoryDraft) => {
    const parsed = Number.parseInt(rawValue, 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed !== focusStore.maxHistory) {
      onSetMaxHistory(parsed);
    } else {
      setMaxHistoryDraft(String(focusStore.maxHistory));
    }
  };

  return (
    <div
      data-testid="focus-bar"
      className="flex h-9 w-full shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0d1016] px-4 font-mono text-xs text-zinc-200"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Crosshair className={`h-3.5 w-3.5 shrink-0 ${active ? toneStyle.text : "text-zinc-500"}`} />
        {active ? (
          <>
            <span className="text-[0.6875rem] uppercase tracking-wider text-zinc-500">
              Focus
            </span>
            <span className={`truncate font-medium ${toneStyle.text}`}>
              {formatFocusEntrySummary(active)}
            </span>
            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-[0.6875rem] leading-none tabular-nums ${toneStyle.badge}`}
            >
              {active.items.length} {active.items.length === 1 ? "target" : "targets"}
            </span>
          </>
        ) : (
          <span className="text-zinc-500">No active Focus</span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <div ref={dropdownRef} className="relative">
          <button
            type="button"
            data-testid="focus-history-toggle"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((prev) => !prev)}
            className="inline-flex h-6 items-center gap-1.5 rounded border border-white/[0.08] bg-white/[0.02] px-2 text-[0.6875rem] text-zinc-300 transition-colors hover:border-white/[0.16] hover:text-zinc-100"
          >
            <History className="h-3 w-3 text-zinc-400" />
            <span>History ({focusStore.history.length})</span>
            <ChevronDown className="h-3 w-3 text-zinc-500" />
          </button>

          {historyOpen && (
            <div
              role="menu"
              data-testid="focus-history-menu"
              aria-label="Focus history"
              className="absolute right-0 top-full z-50 mt-1.5 w-72 rounded-md border border-white/[0.1] bg-[#0b0d11] p-1.5 shadow-xl shadow-black/50"
            >
              <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-2 pb-1.5 mb-1">
                <label
                  htmlFor="focus-max-history-input"
                  className="text-[0.6875rem] text-zinc-400"
                >
                  Max history
                </label>
                <input
                  id="focus-max-history-input"
                  data-testid="focus-max-history-input"
                  type="number"
                  min={1}
                  value={maxHistoryDraft}
                  onChange={(e) => setMaxHistoryDraft(e.target.value)}
                  onBlur={(e) => commitMaxHistory(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      commitMaxHistory(e.currentTarget.value);
                    }
                  }}
                  className="h-6 w-16 rounded border border-white/[0.1] bg-black/40 px-1.5 text-right text-[0.6875rem] tabular-nums text-zinc-100 focus:border-emerald-400/50 focus:outline-none"
                />
              </div>

              {focusStore.history.length === 0 ? (
                <div className="px-2 py-2 text-[0.6875rem] text-zinc-500">
                  No prior Focus snapshots
                </div>
              ) : (
                <div className="max-h-56 overflow-y-auto">
                  {focusStore.history.map((entry) => {
                    const entryTone = entry.items[0]?.tone ?? "info";
                    const entryStyle = FOCUS_TONE_STYLES[entryTone];
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onRestoreFocus(entry.id);
                          setHistoryOpen(false);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[0.6875rem] text-zinc-200 transition-colors hover:bg-white/[0.06]"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${entryStyle.dot}`} />
                          <span className="truncate">{formatFocusEntrySummary(entry)}</span>
                        </span>
                        <span className="shrink-0 tabular-nums text-zinc-500">
                          {entry.items.length}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {active && (
          <button
            type="button"
            data-testid="focus-clear-button"
            onClick={onClearFocus}
            className="inline-flex h-6 items-center gap-1 rounded border border-white/[0.08] bg-white/[0.02] px-2 text-[0.6875rem] text-zinc-300 transition-colors hover:border-rose-400/40 hover:bg-rose-500/10 hover:text-rose-200"
          >
            <X className="h-3 w-3" />
            <span>Clear</span>
          </button>
        )}
      </div>
    </div>
  );
}
