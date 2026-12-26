// Browser-safe Summary contract imported by @flumemap/ui; keep free of node:* imports.
import { z } from "zod";
import {
  FileIdSchema,
  FunctionIdSchema,
  compareAscii,
  type Node,
} from "./schema.js";

export const SUMMARY_VERSION = 1 as const;

export const MAX_SUMMARY_LENGTH = 200 as const;

export const SUMMARY_SOURCES = ["llm", "agent"] as const;

export const SummarySourceSchema = z.enum(SUMMARY_SOURCES);

export type SummarySource = z.infer<typeof SummarySourceSchema>;

export const SummaryNodeIdSchema = z.union([FileIdSchema, FunctionIdSchema]);

export type SummaryNodeId = z.infer<typeof SummaryNodeIdSchema>;

export const SummaryEntrySchema = z.object({
  hash: z.string().min(1),
  text: z.string().min(1),
  source: SummarySourceSchema,
  model: z.string().min(1).optional(),
  updatedAt: z.iso.datetime().optional(),
});

export type SummaryEntry = z.infer<typeof SummaryEntrySchema>;

export const SummariesStoreSchema = z.object({
  version: z.literal(SUMMARY_VERSION),
  entries: z.record(SummaryNodeIdSchema, SummaryEntrySchema),
});

export type SummariesStore = z.infer<typeof SummariesStoreSchema>;

/** Create an empty versioned Summaries store. */
export function createEmptySummariesStore(): SummariesStore {
  return { version: SUMMARY_VERSION, entries: {} };
}

/** Validate an unknown value as a v1 Summaries store without throwing. */
export function safeParseSummariesStore(input: unknown) {
  return SummariesStoreSchema.safeParse(input);
}

// Require a newline after an optional fence language tag so single-line fences keep their first word.
const CODE_FENCE_RE = /^```(?:[a-zA-Z0-9_-]*\r?\n)?([\s\S]*?)```$/;
const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ["“", "”"],
  ["‘", "’"],
];
// Require whitespace after punctuation so paths like `src/auth.ts` stay intact.
const SENTENCE_BOUNDARY_RE = /^(.*?[.!?]["'”’)\]]?)\s+[A-Z0-9"'(\[]/;

function stripWrappingQuotes(value: string): string {
  for (const [open, close] of QUOTE_PAIRS) {
    if (
      value.length >= open.length + close.length &&
      value.startsWith(open) &&
      value.endsWith(close)
    ) {
      return value.slice(open.length, value.length - close.length).trim();
    }
  }
  return value;
}

/** Normalize raw LLM/agent text into one clean plain-English sentence, rejecting empty text. */
export function normalizeSummaryText(raw: string): string {
  let text = raw.trim();
  while (true) {
    const fenced = CODE_FENCE_RE.exec(text);
    const next = fenced ? fenced[1].trim() : stripWrappingQuotes(text);
    if (next === text) {
      break;
    }
    text = next;
  }
  text = text.replace(/\s+/g, " ").trim();

  if (text.length === 0) {
    throw new Error("Summary text must not be empty.");
  }

  const firstSentence = SENTENCE_BOUNDARY_RE.exec(text);
  if (firstSentence) {
    text = stripWrappingQuotes(firstSentence[1].trim());
  }

  if (text.length > MAX_SUMMARY_LENGTH) {
    const budget = MAX_SUMMARY_LENGTH - 1;
    const slice = text.slice(0, budget);
    const lastSpace = slice.lastIndexOf(" ");
    const truncated = (lastSpace > 0 ? slice.slice(0, lastSpace) : slice)
      .trimEnd()
      .replace(/[,;:]+$/, "");
    text = `${truncated}…`;
  }

  return text;
}

export type SummaryFreshness = "fresh" | "stale" | "missing";

/** Classify a File or Function Summary as fresh, stale, or missing; returns null for Modules and Entry Points. */
export function getSummaryFreshness(
  node: Node,
  entries: Record<string, SummaryEntry>,
): SummaryFreshness | null {
  if (node.kind !== "file" && node.kind !== "function") {
    return null;
  }
  const entry = entries[node.id];
  if (!entry) {
    return "missing";
  }
  if (!node.hash || entry.hash !== node.hash) {
    return "stale";
  }
  return "fresh";
}

/** Classify all File and Function Nodes in deterministic ASCII nodeId order, skipping Modules and Entry Points. */
export function classifySummaryFreshness(
  nodes: readonly Node[],
  store: SummariesStore,
): Record<string, SummaryFreshness> {
  const classified: Array<[string, SummaryFreshness]> = [];
  for (const node of nodes) {
    const status = getSummaryFreshness(node, store.entries);
    if (status !== null) {
      classified.push([node.id, status]);
    }
  }
  classified.sort(([a], [b]) => compareAscii(a, b));
  return Object.fromEntries(classified);
}
