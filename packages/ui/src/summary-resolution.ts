import type { FileNode, FunctionNode, Node } from "@flumemap/core/schema";
import {
  getSummaryFreshness,
  type SummaryEntry,
  type SummaryFreshness,
} from "@flumemap/core/summary";
import { matchesRailFilter } from "./rail-taxonomy.js";

export type ResolvedSummarySource = "fresh" | "stale" | "jsdoc" | "fallback";

export interface ResolvedSummary {
  text: string;
  source: ResolvedSummarySource;
  freshness: SummaryFreshness;
  isStale: boolean;
}

export type SummaryCoverageFilter = "all" | SummaryFreshness;

export interface SummaryCoverageKindCounts {
  fn: number;
  file: number;
}

export interface SummaryCoverageCounts {
  fresh: number;
  stale: number;
  missing: number;
  total: number;
  byKind: Record<SummaryFreshness, SummaryCoverageKindCounts>;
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
  const byKind: Record<SummaryFreshness, SummaryCoverageKindCounts> = {
    fresh: { fn: 0, file: 0 },
    stale: { fn: 0, file: 0 },
    missing: { fn: 0, file: 0 },
  };

  for (const node of nodes) {
    if (node.kind !== "file" && node.kind !== "function") continue;
    const status =
      freshnessOverrides?.[node.id] ??
      getSummaryFreshness(node, entries) ??
      "missing";
    if (node.kind === "file") byKind[status].file += 1;
    else byKind[status].fn += 1;
  }

  const fresh = byKind.fresh.fn + byKind.fresh.file;
  const stale = byKind.stale.fn + byKind.stale.file;
  const missing = byKind.missing.fn + byKind.missing.file;

  return { fresh, stale, missing, total: fresh + stale + missing, byKind };
}

/** Format compact split Function/File coverage count label (e.g. `33 fn / 17 fl`). */
export function formatCoverageCountLabel(counts: SummaryCoverageKindCounts): string {
  return `${counts.fn} fn / ${counts.file} fl`;
}

/** Format pluralized hover title for split Function/File coverage counts (e.g. `33 functions / 17 files`). */
export function formatCoverageCountTitle(counts: SummaryCoverageKindCounts): string {
  const fnLabel = counts.fn === 1 ? "function" : "functions";
  const fileLabel = counts.file === 1 ? "file" : "files";
  return `${counts.fn} ${fnLabel} / ${counts.file} ${fileLabel}`;
}

/** Return true when a node's Summary freshness satisfies the active coverage filter. */
export function matchesSummaryCoverageFilter(
  status: SummaryFreshness,
  filter: SummaryCoverageFilter,
): boolean {
  return filter === "all" || status === filter;
}

export interface CoverageMatchTargets {
  matchedFileIds: Set<string>;
  matchedModuleIds: Set<string>;
}

/**
 * Compute File and parent Module IDs matching both `summaryCoverageFilter` and
 * `activeRoleFilter` using AND logic. Returns empty sets when filter is `"all"`.
 */
export function computeCoverageMatchTargets(params: {
  nodes: readonly Node[];
  entries: Record<string, SummaryEntry>;
  freshnessOverrides?: Record<string, SummaryFreshness>;
  summaryCoverageFilter: SummaryCoverageFilter;
  activeRoleFilter: string | null;
}): CoverageMatchTargets {
  const {
    nodes,
    entries,
    freshnessOverrides,
    summaryCoverageFilter,
    activeRoleFilter,
  } = params;
  const matchedFileIds = new Set<string>();
  const matchedModuleIds = new Set<string>();
  if (summaryCoverageFilter === "all") {
    return { matchedFileIds, matchedModuleIds };
  }

  for (const node of nodes) {
    if (node.kind !== "file") continue;
    if (activeRoleFilter && !matchesRailFilter(node, activeRoleFilter)) continue;
    const status =
      freshnessOverrides?.[node.id] ??
      getSummaryFreshness(node, entries) ??
      "missing";
    if (!matchesSummaryCoverageFilter(status, summaryCoverageFilter)) continue;
    matchedFileIds.add(node.id);
    if (node.parentId) {
      matchedModuleIds.add(node.parentId);
    }
  }

  return { matchedFileIds, matchedModuleIds };
}
