import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

export const FOCUS_VERSION = 1 as const;

export const DEFAULT_FOCUS_TONE = "info" as const;

export const DEFAULT_FOCUS_MAX_HISTORY = 20 as const;

export const FOCUS_TONES = ["info", "warn", "danger", "success"] as const;

export const FocusToneSchema = z.enum(FOCUS_TONES);

export type FocusTone = z.infer<typeof FocusToneSchema>;

export const FOCUS_VIEWS = ["architecture", "flow"] as const;

export const FocusViewSchema = z.enum(FOCUS_VIEWS);

export type FocusView = z.infer<typeof FocusViewSchema>;

export const FOCUS_SOURCES = ["ui", "cli", "exec"] as const;

export const FocusSourceSchema = z.enum(FOCUS_SOURCES);

export type FocusSource = z.infer<typeof FocusSourceSchema>;

export const FocusItemSchema = z.object({
  id: z.string().min(1),
  tone: FocusToneSchema.default(DEFAULT_FOCUS_TONE),
});

export type FocusItem = z.infer<typeof FocusItemSchema>;

export const FocusEntrySchema = z.object({
  id: z.string().min(1),
  items: z.array(FocusItemSchema).min(1),
  label: z.string().optional(),
  note: z.string().optional(),
  entryPointId: z.string().min(1).optional(),
  view: FocusViewSchema.optional(),
  source: FocusSourceSchema,
  createdAt: z.iso.datetime(),
});

export type FocusEntry = z.infer<typeof FocusEntrySchema>;

const FocusMaxHistorySchema = z.number().int().min(1);

export const FocusStoreSchema = z.object({
  version: z.literal(FOCUS_VERSION),
  active: FocusEntrySchema.nullable(),
  history: z.array(FocusEntrySchema),
  maxHistory: FocusMaxHistorySchema.default(DEFAULT_FOCUS_MAX_HISTORY),
});

export const FocusSchema = FocusStoreSchema;

export type FocusStore = z.infer<typeof FocusStoreSchema>;

/** Create an empty versioned Focus store. */
export function createEmptyFocusStore(
  maxHistory: number = DEFAULT_FOCUS_MAX_HISTORY,
): FocusStore {
  return {
    version: FOCUS_VERSION,
    active: null,
    history: [],
    maxHistory: FocusMaxHistorySchema.parse(maxHistory),
  };
}

/** Load `.flumemap/focus.json`, returning an empty v1 store if missing, corrupt, or invalid. */
export function readFocus(filePath: string): FocusStore {
  if (!existsSync(filePath)) {
    return createEmptyFocusStore();
  }
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    const parsed = FocusStoreSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // Corrupt or unreadable focus store falls back to an empty store.
  }
  return createEmptyFocusStore();
}

function buildHistory(
  active: FocusEntry | null,
  entries: readonly FocusEntry[],
  maxHistory: number,
): FocusEntry[] {
  const combined = active ? [active, ...entries] : entries;
  return combined.slice(0, maxHistory);
}

/** Validate, enforce maxHistory trimming, and persist a Focus store with deterministic JSON formatting. */
export function writeFocus(filePath: string, store: FocusStore): FocusStore {
  const parsed = FocusStoreSchema.parse(store);
  const normalized: FocusStore = {
    version: FOCUS_VERSION,
    active: parsed.active,
    history: buildHistory(null, parsed.history, parsed.maxHistory),
    maxHistory: parsed.maxHistory,
  };
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return normalized;
}

/** Set a new active Focus entry, moving the previous active entry to the front of FIFO history. */
export function pushFocusEntry(
  store: FocusStore,
  entry: FocusEntry,
): FocusStore {
  const parsedEntry = FocusEntrySchema.parse(entry);
  // Idempotent by entry ID so retrying a push after a dropped connection never duplicates history.
  if (store.active?.id === parsedEntry.id) {
    return store;
  }
  return {
    ...store,
    active: parsedEntry,
    history: buildHistory(store.active, store.history, store.maxHistory),
  };
}

/** Clear the active Focus entry, moving it to the front of FIFO history. */
export function clearActiveFocus(store: FocusStore): FocusStore {
  return {
    ...store,
    active: null,
    history: buildHistory(store.active, store.history, store.maxHistory),
  };
}

/** Promote a history entry to active and preserve the previous active entry at the front of history. */
export function restoreFocusFromHistory(
  store: FocusStore,
  entryId: string,
): FocusStore {
  const index = store.history.findIndex((entry) => entry.id === entryId);
  if (index === -1) {
    return store;
  }
  const selected = store.history[index];
  const remaining = [
    ...store.history.slice(0, index),
    ...store.history.slice(index + 1),
  ];
  // Move the displaced active entry to the front so no entry is lost when restoring.
  return {
    ...store,
    active: selected,
    history: buildHistory(store.active, remaining, store.maxHistory),
  };
}

/** Update maxHistory (must be an integer >= 1) and trim existing history if lowered. */
export function setFocusMaxHistory(
  store: FocusStore,
  maxHistory: number,
): FocusStore {
  const validated = FocusMaxHistorySchema.parse(maxHistory);
  return {
    ...store,
    maxHistory: validated,
    history: buildHistory(null, store.history, validated),
  };
}
