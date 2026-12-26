import type { FileNode, FunctionNode, Node } from "@flumemap/core/schema";
import {
  getSummaryFreshness,
  type SummaryEntry,
  type SummaryFreshness,
} from "@flumemap/core/summary";

export type ResolvedSummarySource = "fresh" | "stale" | "jsdoc" | "fallback";

export interface ResolvedSummary {
  text: string;
  source: ResolvedSummarySource;
  freshness: SummaryFreshness;
  isStale: boolean;
}

export type SummaryCoverageFilter = "all" | SummaryFreshness;

export interface SummaryCoverageCounts {
  fresh: number;
  stale: number;
  missing: number;
  total: number;
}

// Require whitespace after punctuation so paths like `src/auth.ts` stay intact.
const SENTENCE_BOUNDARY_RE = /^(.*?[.!?]["'”’)\]]?)\s+[A-Z0-9"'(\[]/;

/** Extract the first plain sentence from raw JSDoc text, or null when empty. */
export function extractFirstSentence(jsdoc: string | undefined): string | null {
  if (!jsdoc) return null;
  const collapsed = jsdoc.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return null;
  const match = SENTENCE_BOUNDARY_RE.exec(collapsed);
  return match ? match[1]!.trim() : collapsed;
}

/** Build a quiet deterministic one-line fallback for a File node. */
export function buildFileFallback(file: FileNode): string {
  const folder = file.parentId?.replace(/^module:/, "") ?? "root";
  return `${file.role} file in ${folder}`;
}

/**
 * Resolve the Plain-English explanation for a File or Function node:
 * fresh cached Summary → stale cached Summary → JSDoc first sentence → deterministic fallback.
 */
export function resolveNodeSummary(params: {
  node: FileNode | FunctionNode;
  entries: Record<string, SummaryEntry>;
  freshnessOverride?: SummaryFreshness;
  jsdoc?: string;
  fallback: string;
}): ResolvedSummary {
  const { node, entries, freshnessOverride, jsdoc, fallback } = params;
  const entry = entries[node.id];
  const freshness =
    freshnessOverride ?? getSummaryFreshness(node, entries) ?? "missing";

  if (entry) {
    if (freshness === "fresh") {
      return {
        text: entry.text,
        source: "fresh",
        freshness: "fresh",
        isStale: false,
      };
    }
    if (freshness === "stale") {
      return {
        text: entry.text,
        source: "stale",
        freshness: "stale",
        isStale: true,
      };
    }
  }

  const firstSentence = extractFirstSentence(jsdoc);
  if (firstSentence) {
    return {
      text: firstSentence,
      source: "jsdoc",
      freshness: "missing",
      isStale: false,
    };
  }

  return {
    text: fallback,
    source: "fallback",
    freshness: "missing",
    isStale: false,
  };
}

/** Count fresh, stale, and missing Summaries across all File and Function nodes. */
export function computeSummaryCoverageCounts(
  nodes: readonly Node[],
  entries: Record<string, SummaryEntry>,
  freshnessOverrides?: Record<string, SummaryFreshness>,
): SummaryCoverageCounts {
  let fresh = 0;
  let stale = 0;
  let missing = 0;

  for (const node of nodes) {
    if (node.kind !== "file" && node.kind !== "function") continue;
    const status =
      freshnessOverrides?.[node.id] ??
      getSummaryFreshness(node, entries) ??
      "missing";
    if (status === "fresh") fresh += 1;
    else if (status === "stale") stale += 1;
    else missing += 1;
  }

  return { fresh, stale, missing, total: fresh + stale + missing };
}

/** Return true when a node's Summary freshness satisfies the active coverage filter. */
export function matchesSummaryCoverageFilter(
  status: SummaryFreshness,
  filter: SummaryCoverageFilter,
): boolean {
  return filter === "all" || status === filter;
}
