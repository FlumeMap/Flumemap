import type { FocusEntry, FocusStore } from "@flumemap/core";
import { Crosshair, History, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  FOCUS_TONE_STYLES,
  formatFocusEntrySummary,
  formatFocusItemShortLabel,
} from "./focus-transport.js";

const MAX_OVERLAY_CHIPS = 3;

export interface FocusHistoryControlProps {
  focusStore: FocusStore;
  onRestoreFocus: (entryId: string) => void;
  onSetMaxHistory: (maxHistory: number) => void;
}

/**
 * Compact Focus History button and dropdown placed to the left of Settings in HeaderBar.
 * Displays the active Focus entry pinned at the top (highlighted and disabled) followed
 * by restorable prior snapshots and an editable maxHistory input.
 */
export function FocusHistoryControl({
  focusStore,
  onRestoreFocus,
  onSetMaxHistory,
}: FocusHistoryControlProps) {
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
  const priorEntries = active
    ? focusStore.history.filter((entry) => entry.id !== active.id)
    : focusStore.history;
  const totalCount = priorEntries.length + (active ? 1 : 0);

  if (totalCount === 0) {
    return null;
  }

  const commitMaxHistory = (rawValue: string = maxHistoryDraft) => {
    const parsed = Number.parseInt(rawValue, 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed !== focusStore.maxHistory) {
      onSetMaxHistory(parsed);
    } else {
      setMaxHistoryDraft(String(focusStore.maxHistory));
    }
  };

  const renderEntryRow = (entry: FocusEntry, isActive: boolean) => {
    const entryTone = entry.items[0]?.tone ?? "info";
    const entryStyle = FOCUS_TONE_STYLES[entryTone];
    return (
      <button
        key={entry.id}
        type="button"
        role="menuitem"
        disabled={isActive}
        aria-current={isActive ? "true" : undefined}
        onClick={() => {
          if (isActive) return;
          onRestoreFocus(entry.id);
          setHistoryOpen(false);
        }}
        className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[0.6875rem] transition-colors ${
          isActive
            ? `cursor-default border ${entryStyle.badge}`
            : "text-zinc-200 hover:bg-white/[0.06]"
        }`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${entryStyle.dot}`} />
          <span className="truncate">{formatFocusEntrySummary(entry)}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
          {isActive && (
            <span className="text-[0.625rem] uppercase tracking-wider opacity-80">
              Active
            </span>
          )}
          <span className={isActive ? "opacity-80" : "text-zinc-500"}>
            {entry.items.length}
          </span>
        </span>
      </button>
    );
  };

  return (
    <div ref={dropdownRef} className="relative">
      <button
        type="button"
        data-testid="focus-history-toggle"
        aria-expanded={historyOpen}
        aria-label={`Focus history (${totalCount})`}
        title={`Focus history (${totalCount})`}
        onClick={() => setHistoryOpen((prev) => !prev)}
        className={`inline-flex h-7 items-center gap-1.5 rounded border px-2 font-mono text-[0.6875rem] tabular-nums transition-colors duration-150 active:scale-[0.98] ${
          historyOpen
            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
            : "border-white/[0.08] bg-white/[0.02] text-zinc-300 hover:border-white/[0.16] hover:text-zinc-100"
        }`}
      >
        <History className="h-3.5 w-3.5 text-zinc-400" />
        <span>{totalCount}</span>
      </button>

      {historyOpen && (
        <div
          role="menu"
          data-testid="focus-history-menu"
          aria-label="Focus history"
          className="absolute right-0 top-full z-50 mt-2 w-72 rounded-md border border-white/[0.1] bg-[#0b0d11] p-1.5 font-mono shadow-xl shadow-black/50"
        >
          <div className="mb-1 flex items-center justify-between gap-2 border-b border-white/[0.08] px-2 pb-1.5">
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
              onChange={(e) => setMaxHistoryDraft(e.currentTarget.value)}
              onBlur={(e) => commitMaxHistory(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  commitMaxHistory(e.currentTarget.value);
                }
              }}
              className="h-6 w-16 rounded border border-white/[0.1] bg-black/40 px-1.5 text-right text-[0.6875rem] tabular-nums text-zinc-100 focus:border-emerald-400/50 focus:outline-none"
            />
          </div>

          <div className="max-h-56 space-y-0.5 overflow-y-auto">
            {active && renderEntryRow(active, true)}
            {priorEntries.map((entry) => renderEntryRow(entry, false))}
          </div>
        </div>
      )}
    </div>
  );
}

export interface FocusCanvasOverlayProps {
  active: FocusEntry | null;
  onClearFocus: () => void;
}

/**
 * Floating pill displayed at the top-left of GraphCanvas showing the active Focus
 * target(s) with semantic tone dots, full-ID hover titles, and a Clear button.
 */
export function FocusCanvasOverlay({ active, onClearFocus }: FocusCanvasOverlayProps) {
  if (!active) {
    return null;
  }

  const primaryTone = active.items[0]?.tone ?? "info";
  const toneStyle = FOCUS_TONE_STYLES[primaryTone];
  const visibleItems = active.items.slice(0, MAX_OVERLAY_CHIPS);
  const overflowCount = active.items.length - visibleItems.length;
  const fullTitle = active.items.map((item) => item.id).join("\n");

  return (
    <div
      data-testid="focus-overlay"
      title={fullTitle}
      className="pointer-events-auto inline-flex h-8 max-w-full items-center gap-1.5 rounded border border-white/[0.1] bg-[#0b0d11]/92 pl-2 pr-1 font-mono text-[0.6875rem] text-zinc-200 shadow-lg shadow-black/40 backdrop-blur-sm"
    >
      <Crosshair className={`h-3.5 w-3.5 shrink-0 ${toneStyle.text}`} />
      <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
        {visibleItems.map((item) => {
          const itemStyle = FOCUS_TONE_STYLES[item.tone];
          return (
            <span
              key={item.id}
              title={item.id}
              className="inline-flex max-w-[140px] items-center gap-1.5 rounded border border-white/[0.06] bg-white/[0.03] px-1.5 py-0.5 text-[0.6875rem] leading-none text-zinc-100"
            >
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${itemStyle.dot}`} />
              <span className="truncate">{formatFocusItemShortLabel(item.id)}</span>
            </span>
          );
        })}
        {overflowCount > 0 && (
          <span
            className="shrink-0 rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[0.6875rem] leading-none tabular-nums text-zinc-400"
            title={active.items.slice(MAX_OVERLAY_CHIPS).map((item) => item.id).join("\n")}
          >
            +{overflowCount}
          </span>
        )}
      </div>
      <button
        type="button"
        data-testid="focus-clear-button"
        aria-label="Clear Focus"
        title="Clear Focus (Esc)"
        onClick={onClearFocus}
        className="ml-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-rose-500/15 hover:text-rose-200"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
