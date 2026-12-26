import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { compareAscii } from "./schema.js";
import {
  SUMMARY_VERSION,
  SummariesStoreSchema,
  createEmptySummariesStore,
  normalizeSummaryText,
  safeParseSummariesStore,
  type SummariesStore,
  type SummaryEntry,
} from "./summary.js";

function sortEntries(
  entries: Record<string, SummaryEntry>,
): Record<string, SummaryEntry> {
  const sorted = Object.entries(entries).sort(([a], [b]) => compareAscii(a, b));
  return Object.fromEntries(sorted);
}

/** Load `.flumemap/summaries.json`, returning an empty v1 store if missing, corrupt, or invalid. */
export function readSummaries(summariesPath: string): SummariesStore {
  if (!existsSync(summariesPath)) {
    return createEmptySummariesStore();
  }
  try {
    const raw = JSON.parse(readFileSync(summariesPath, "utf8")) as unknown;
    const parsed = safeParseSummariesStore(raw);
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // Corrupt or unreadable summaries store falls back to an empty store.
  }
  return createEmptySummariesStore();
}

/** Validate, normalize, and persist a Summaries store to disk with deterministic ASCII key order. */
export function writeSummaries(
  summariesPath: string,
  store: SummariesStore,
): SummariesStore {
  const parsed = SummariesStoreSchema.parse(store);
  const entries: Record<string, SummaryEntry> = {};
  for (const [nodeId, entry] of Object.entries(parsed.entries)) {
    entries[nodeId] = {
      ...entry,
      text: normalizeSummaryText(entry.text),
    };
  }
  const normalized: SummariesStore = {
    version: SUMMARY_VERSION,
    entries: sortEntries(entries),
  };
  mkdirSync(dirname(summariesPath), { recursive: true });
  writeFileSync(
    summariesPath,
    `${JSON.stringify(normalized, null, 2)}\n`,
    "utf8",
  );
  return normalized;
}

/** Merge updates into `.flumemap/summaries.json`, normalizing text and overwriting entries in place by nodeId. */
export function upsertSummaries(
  summariesPath: string,
  updates: Record<string, SummaryEntry>,
): SummariesStore {
  const existing = readSummaries(summariesPath);
  return writeSummaries(summariesPath, {
    version: SUMMARY_VERSION,
    entries: { ...existing.entries, ...updates },
  });
}
