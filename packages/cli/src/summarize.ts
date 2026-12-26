import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SummariesStoreSchema,
  SummaryEntrySchema,
  SummaryNodeIdSchema,
  buildGraph,
  compareAscii,
  extractRelPathFromNodeId,
  getSummaryFreshness,
  normalizeSummaryText,
  parseGraph,
  readSummaries,
  upsertSummaries,
  type Graph,
  type SummaryEntry,
} from "@flumemap/core";
import { FLUMEMAP_DIR, GRAPH_FILENAME } from "./parse.js";

export const SUMMARIES_FILENAME = "summaries.json";

export interface MissingSummaryItem {
  nodeId: string;
  kind: "file" | "function";
  hash: string | null;
  status: "missing" | "stale";
  path: string | null;
  parentId?: string;
  role?: string;
  startLine?: number;
  endLine?: number;
  signature?: string;
}

export interface MissingSummariesReport {
  total: number;
  missing: number;
  stale: number;
  items: MissingSummaryItem[];
}

export interface ApplySummariesResult {
  applied: number;
  dryRun: boolean;
  summariesPath: string;
  nodeIds: string[];
}

function getSummariesPath(cwd: string): string {
  return join(cwd, FLUMEMAP_DIR, SUMMARIES_FILENAME);
}

// Read graph.json without writing .flumemap/* so `--missing` and `--dry-run` stay strictly read-only.
async function loadGraphReadOnly(cwd: string, refresh: boolean): Promise<Graph> {
  const graphPath = join(cwd, FLUMEMAP_DIR, GRAPH_FILENAME);
  if (refresh || !existsSync(graphPath)) {
    return buildGraph(cwd, { useCache: false });
  }
  try {
    return parseGraph(JSON.parse(readFileSync(graphPath, "utf8")));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to load ${graphPath}: ${reason}. Re-run with --refresh to rebuild it.`,
    );
  }
}

/** Build a deterministic ASCII-sorted report of missing and stale File and Function Summaries. */
export async function buildMissingSummariesReport(
  cwd: string,
  options: { refresh?: boolean } = {},
): Promise<MissingSummariesReport> {
  const graph = await loadGraphReadOnly(cwd, options.refresh ?? false);
  const store = readSummaries(getSummariesPath(cwd));

  const items: MissingSummaryItem[] = [];
  let missing = 0;
  let stale = 0;

  for (const node of graph.nodes) {
    if (node.kind !== "file" && node.kind !== "function") {
      continue;
    }
    const status = getSummaryFreshness(node, store.entries);
    if (status !== "missing" && status !== "stale") {
      continue;
    }
    if (status === "missing") {
      missing++;
    } else {
      stale++;
    }
    const item: MissingSummaryItem = {
      nodeId: node.id,
      kind: node.kind,
      hash: node.hash ?? null,
      status,
      path: extractRelPathFromNodeId(node.id),
      ...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
    };
    if (node.kind === "file") {
      item.role = node.role;
    } else {
      if (node.startLine !== undefined) item.startLine = node.startLine;
      if (node.endLine !== undefined) item.endLine = node.endLine;
      if (node.signature !== undefined) item.signature = node.signature;
    }
    items.push(item);
  }

  items.sort((a, b) => compareAscii(a.nodeId, b.nodeId));

  return {
    total: items.length,
    missing,
    stale,
    items,
  };
}

/** Parse and validate either a v1 `{ version, entries }` store or a flat `Record<NodeId, SummaryEntry>`. */
export function parseSummariesInput(rawText: string): Record<string, SummaryEntry> {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON input for summaries: ${reason}`);
  }

  if (parsedJson === null || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
    throw new Error(
      "Expected JSON object ({ version, entries } or flat Record<NodeId, SummaryEntry>).",
    );
  }

  const record = parsedJson as Record<string, unknown>;
  const isEnvelope = "version" in record && "entries" in record;
  const rawEntries = isEnvelope ? SummariesStoreSchema.parse(record).entries : SummariesStoreSchema.shape.entries.parse(record);

  const normalized: Record<string, SummaryEntry> = {};
  for (const [nodeId, entry] of Object.entries(rawEntries)) {
    normalized[nodeId] = {
      ...entry,
      text: normalizeSummaryText(entry.text),
    };
  }
  return normalized;
}

/** Validate and merge a JSON summaries payload into `.flumemap/summaries.json`. */
export function applySummariesPayload(
  cwd: string,
  rawText: string,
  options: { dryRun?: boolean } = {},
): ApplySummariesResult {
  const entries = parseSummariesInput(rawText);
  const nodeIds = Object.keys(entries).sort(compareAscii);
  const summariesPath = getSummariesPath(cwd);
  const dryRun = options.dryRun ?? false;

  if (!dryRun) {
    upsertSummaries(summariesPath, entries);
  }

  return {
    applied: nodeIds.length,
    dryRun,
    summariesPath,
    nodeIds,
  };
}

/** Validate and persist a single `source: "agent"` Summary entry. */
export function setSummaryEntry(
  cwd: string,
  nodeId: string,
  hash: string,
  text: string,
  options: { dryRun?: boolean } = {},
): ApplySummariesResult {
  const validNodeId = SummaryNodeIdSchema.parse(nodeId);
  const validEntry = SummaryEntrySchema.parse({
    hash,
    text: normalizeSummaryText(text),
    source: "agent",
    updatedAt: new Date().toISOString(),
  });
  const summariesPath = getSummariesPath(cwd);
  const dryRun = options.dryRun ?? false;

  if (!dryRun) {
    upsertSummaries(summariesPath, { [validNodeId]: validEntry });
  }

  return {
    applied: 1,
    dryRun,
    summariesPath,
    nodeIds: [validNodeId],
  };
}
