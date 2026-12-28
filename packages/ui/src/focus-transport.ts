import type { FocusEntry, FocusItem, FocusStore, FocusTone, FocusView } from "@flumemap/core";

export const DEFAULT_UI_FOCUS_TONE: FocusTone = "info";
export const DEFAULT_UI_FOCUS_MAX_HISTORY = 20;
export const FOCUS_TONE_LIST: readonly FocusTone[] = ["info", "warn", "danger", "success"];

export interface FocusToneStyle {
  label: string;
  dot: string;
  border: string;
  bar: string;
  row: string;
  text: string;
  badge: string;
}

/** Fixed semantic palette shared across Focus borders, rows, badges, and menu swatches. */
export const FOCUS_TONE_STYLES: Record<FocusTone, FocusToneStyle> = {
  info: {
    label: "Info",
    dot: "bg-sky-400",
    border: "border-sky-400/75 bg-[#0d1420] ring-1 ring-inset ring-sky-400/40",
    bar: "bg-sky-400",
    row: "bg-sky-500/20 text-sky-100 ring-1 ring-inset ring-sky-400/50",
    text: "text-sky-200",
    badge: "border-sky-400/40 bg-sky-500/15 text-sky-200",
  },
  warn: {
    label: "Warn",
    dot: "bg-amber-400",
    border: "border-amber-400/75 bg-[#1b150c] ring-1 ring-inset ring-amber-400/40",
    bar: "bg-amber-400",
    row: "bg-amber-500/20 text-amber-100 ring-1 ring-inset ring-amber-400/50",
    text: "text-amber-200",
    badge: "border-amber-400/40 bg-amber-500/15 text-amber-200",
  },
  danger: {
    label: "Danger",
    dot: "bg-rose-400",
    border: "border-rose-400/75 bg-[#1c1116] ring-1 ring-inset ring-rose-400/40",
    bar: "bg-rose-400",
    row: "bg-rose-500/20 text-rose-100 ring-1 ring-inset ring-rose-400/50",
    text: "text-rose-200",
    badge: "border-rose-400/40 bg-rose-500/15 text-rose-200",
  },
  success: {
    label: "Success",
    dot: "bg-emerald-400",
    border: "border-emerald-400/75 bg-[#0d1614] ring-1 ring-inset ring-emerald-400/40",
    bar: "bg-emerald-400",
    row: "bg-emerald-500/20 text-emerald-100 ring-1 ring-inset ring-emerald-400/50",
    text: "text-emerald-200",
    badge: "border-emerald-400/40 bg-emerald-500/15 text-emerald-200",
  },
};

export function createEmptyUiFocusStore(
  maxHistory: number = DEFAULT_UI_FOCUS_MAX_HISTORY,
): FocusStore {
  return {
    version: 1,
    active: null,
    history: [],
    maxHistory,
  };
}

export function formatFocusItemShortLabel(id: string): string {
  return id.includes("#")
    ? id.split("#")[1]!
    : id.replace(/^(module|file|entry):/, "");
}

export function formatFocusEntrySummary(entry: FocusEntry): string {
  if (entry.label?.trim()) return entry.label.trim();
  const first = entry.items[0]?.id ?? "";
  const short = formatFocusItemShortLabel(first);
  if (entry.items.length <= 1) return short || "Focus";
  return `${short} +${entry.items.length - 1}`;
}

/** Formats a single-line pointer for clipboard copy or Spec 2's Tauri PTY write. */
export function formatFocusPointer(entry: FocusEntry): string {
  const count = entry.items.length;
  const countLabel = `${count} ${count === 1 ? "target" : "targets"}`;
  const summary = formatFocusEntrySummary(entry);
  return `Read active in .flumemap/focus.json — ${summary} (${countLabel})`;
}

/** Order-independent equality check for Focus items (matches both id and tone). */
export function focusItemsEqual(
  a: ReadonlyArray<FocusItem>,
  b: ReadonlyArray<FocusItem>,
): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map<string, FocusTone>();
  for (const item of a) {
    byId.set(item.id, item.tone);
  }
  if (byId.size !== b.length) return false;
  return b.every((item) => byId.get(item.id) === item.tone);
}

/** Appends a Focus item or updates its tone if the same node ID is already present. */
export function mergeFocusItem(
  items: ReadonlyArray<FocusItem>,
  id: string,
  tone: FocusTone = DEFAULT_UI_FOCUS_TONE,
): FocusItem[] {
  const index = items.findIndex((item) => item.id === id);
  if (index === -1) {
    return [...items, { id, tone }];
  }
  return items.map((item, i) => (i === index ? { id, tone } : item));
}

export function buildFocusEntry(params: {
  items: ReadonlyArray<{ id: string; tone?: FocusTone }>;
  label?: string;
  note?: string;
  entryPointId?: string;
  view?: FocusView;
}): FocusEntry {
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? `focus-${crypto.randomUUID()}`
      : `focus-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const items: FocusItem[] = params.items.map((item) => ({
    id: item.id,
    tone: item.tone ?? DEFAULT_UI_FOCUS_TONE,
  }));

  return {
    id,
    items,
    ...(params.label !== undefined ? { label: params.label } : {}),
    ...(params.note !== undefined ? { note: params.note } : {}),
    ...(params.entryPointId !== undefined ? { entryPointId: params.entryPointId } : {}),
    ...(params.view !== undefined ? { view: params.view } : {}),
    source: "ui",
    createdAt: new Date().toISOString(),
  };
}

export type FocusNotifyHook = (pointer: string, entry: FocusEntry) => void | Promise<void>;

export interface PtyFocusNotifier {
  /** `onNotify` hook passed to `createFocusTransport`. */
  notify: FocusNotifyHook;
  /** Called by the terminal panel when the PTY session finishes spawning or exits/unmounts. */
  setReady: (ready: boolean) => void;
  /** Called on user keyboard/paste input so a later Focus click will not erase user text. */
  markUserInput: () => void;
}

/**
 * Bridges `FocusTransport.onNotify` to the Tauri PTY dock: opens the dock on
 * Focus, pastes immediately when the shell is ready, or holds the latest pointer
 * until spawn finishes. Never appends a newline/Enter so the user can review first.
 */
export function createPtyFocusNotifier(params: {
  openTerminal: () => void;
  writePty: (data: string) => Promise<void>;
}): PtyFocusNotifier {
  let ready = false;
  let pendingPointer: string | null = null;
  let lastPastedPointer: string | null = null;

  const flush = async () => {
    if (!ready || pendingPointer === null) return;
    const pointer = pendingPointer;
    pendingPointer = null;
    const prefix =
      lastPastedPointer !== null ? "\x7f".repeat([...lastPastedPointer].length) : "";
    try {
      await params.writePty(`${prefix}${pointer}`);
      lastPastedPointer = pointer;
    } catch (err) {
      lastPastedPointer = null;
      // Do not reject push() after /api/focus already persisted focus.json,
      // or UI state would diverge from disk if the PTY died before onExit fired.
      console.error("[flumemap:focus] Failed to paste pointer into PTY", err);
    }
  };

  return {
    notify: async (pointer) => {
      params.openTerminal();
      pendingPointer = pointer;
      if (ready) {
        await flush();
      }
    },
    setReady: (nextReady) => {
      ready = nextReady;
      if (!ready) {
        lastPastedPointer = null;
        return;
      }
      if (pendingPointer !== null) {
        void flush();
      }
    },
    markUserInput: () => {
      lastPastedPointer = null;
    },
  };
}

export interface FocusTransport {
  fetchFocus: () => Promise<FocusStore>;
  push: (entry: FocusEntry) => Promise<FocusStore>;
  clear: () => Promise<FocusStore>;
  restore: (entryId: string) => Promise<FocusStore>;
  setMaxHistory: (maxHistory: number) => Promise<FocusStore>;
}

export interface CreateFocusTransportOptions {
  fetchImpl?: typeof fetch;
  writeClipboard?: (text: string) => Promise<void>;
  /** Replacement hook for notifying an external consumer (e.g., Spec 2's Tauri PTY write). */
  onNotify?: FocusNotifyHook;
}

async function defaultWriteClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Ignore clipboard permission errors in headless/sandboxed browsers.
    }
  }
}

async function fetchWithSingleRetry(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit | undefined,
  label: string,
  retryOnNetworkError: boolean,
): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (err) {
    if (retryOnNetworkError && err instanceof TypeError) {
      console.warn(`[flumemap:focus] ${label} hit network error, retrying once`, err);
      try {
        return await fetchImpl(url, init);
      } catch (retryErr) {
        console.error(`[flumemap:focus] ${label} failed after retry`, retryErr);
        throw retryErr;
      }
    }
    console.error(`[flumemap:focus] ${label} failed`, err);
    throw err;
  }
}

async function postFocusAction(
  fetchImpl: typeof fetch,
  payload: Record<string, unknown>,
  retryOnNetworkError: boolean,
): Promise<FocusStore> {
  const action = String(payload.action ?? "unknown");
  const res = await fetchWithSingleRetry(
    fetchImpl,
    "/api/focus",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
    `POST /api/focus (${action})`,
    retryOnNetworkError,
  );
  if (!res.ok) {
    const err = new Error(`Failed to update /api/focus (${res.status})`);
    console.error(`[flumemap:focus] POST /api/focus (${action}) returned ${res.status}`);
    throw err;
  }
  return (await res.json()) as FocusStore;
}

/**
 * Shared Focus transport seam: always persists through `/api/focus`, then
 * invokes `onNotify` (or copies a 1-line pointer to the clipboard in browser mode).
 */
export function createFocusTransport(
  options: CreateFocusTransportOptions = {},
): FocusTransport {
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const writeClipboard = options.writeClipboard ?? defaultWriteClipboard;

  return {
    async fetchFocus(): Promise<FocusStore> {
      try {
        const res = await fetchWithSingleRetry(
          fetchImpl,
          "/api/focus",
          undefined,
          "GET /api/focus",
          true,
        );
        if (!res.ok) {
          return createEmptyUiFocusStore();
        }
        return (await res.json()) as FocusStore;
      } catch {
        return createEmptyUiFocusStore();
      }
    },

    async push(entry: FocusEntry): Promise<FocusStore> {
      // Do not auto-retry push because the server may have already appended history.
      const store = await postFocusAction(fetchImpl, { action: "push", entry }, false);
      const pointer = formatFocusPointer(entry);
      if (options.onNotify) {
        await options.onNotify(pointer, entry);
      } else {
        await writeClipboard(pointer);
      }
      return store;
    },

    async clear(): Promise<FocusStore> {
      return postFocusAction(fetchImpl, { action: "clear" }, true);
    },

    async restore(entryId: string): Promise<FocusStore> {
      return postFocusAction(fetchImpl, { action: "restore", entryId }, true);
    },

    async setMaxHistory(maxHistory: number): Promise<FocusStore> {
      return postFocusAction(fetchImpl, { action: "setMaxHistory", maxHistory }, true);
    },
  };
}
