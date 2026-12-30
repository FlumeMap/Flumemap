import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildGraph, parseGraph, type BuildGraphOptions, type Graph } from "@flumemap/core";

/** Single source of truth for `.flumemap/*` layout constants shared across CLI commands and server. */
export const FLUMEMAP_DIR = ".flumemap";
export const GRAPH_FILENAME = "graph.json";
export const DTS_FILENAME = "flumemap.d.ts";
export const SUMMARIES_FILENAME = "summaries.json";
export const FOCUS_FILENAME = "focus.json";

/** TypeScript declarations for the synchronous `g` sandbox helper used by `flumemap exec`. */
export const FLUMEMAP_DTS = `interface GraphNode {
  id: string;
  kind: "module" | "file" | "function" | "entry_point";
  parentId?: string;
  role?: string;
  label?: string;
  hash?: string;
  startLine?: number;
  endLine?: number;
  isAnonymous?: boolean;
  exported?: boolean;
  signature?: string;
  jsdoc?: string;
}

interface GraphEdge {
  from: string;
  to: string;
  kind: "imports" | "calls" | "handles";
  order?: number;
}

interface BlastRadiusResult {
  nodeId: string;
  kind: GraphNode["kind"] | "unknown";
  upstream: string[];
  downstream: string[];
  edges: GraphEdge[];
}

interface HubEntry {
  nodeId: string;
  inDegree: number;
  outDegree: number;
  totalDegree: number;
}

interface CyclesResult {
  imports: string[][];
  calls: string[][];
}

interface HubsResult {
  imports: HubEntry[];
  calls: HubEntry[];
}

type SummaryFreshness = "fresh" | "stale" | "missing";

interface SummaryEntry {
  hash: string;
  text: string;
  source: "llm" | "agent";
  model?: string;
  updatedAt?: string;
}

interface SummaryLookupResult {
  status: SummaryFreshness;
  entry?: SummaryEntry;
  currentHash?: string;
}

interface MissingSummariesOptions {
  status?: "missing" | "stale";
  kind?: "file" | "function";
  entryId?: string;
  moduleId?: string;
}

interface MissingSummaryEntry {
  nodeId: string;
  kind: "file" | "function";
  status: "missing" | "stale";
  currentHash?: string;
  entry?: SummaryEntry;
}

declare const g: {
  entries(): GraphNode[];
  find(pattern: string, opts?: { kind?: GraphNode["kind"] }): GraphNode[];
  callers(id: string, depth?: number): GraphNode[];
  deps(id: string, depth?: number): GraphNode[];
  paths(fromId: string, toId: string): GraphNode[][];
  cycles(): CyclesResult;
  blastRadius(id: string): BlastRadiusResult;
  hubs(): HubsResult;
  summary(id: string): SummaryLookupResult;
  missingSummaries(opts?: MissingSummariesOptions): MissingSummaryEntry[];
};
`;

export interface ParseRepoResult {
  graph: Graph;
  graphPath: string;
  dtsPath: string;
}

/** Write `.flumemap/flumemap.d.ts` into the target `.flumemap` directory. */
export function writeFlumemapDts(flumemapDir: string): string {
  mkdirSync(flumemapDir, { recursive: true });
  const dtsPath = join(flumemapDir, DTS_FILENAME);
  writeFileSync(dtsPath, FLUMEMAP_DTS, "utf8");
  return dtsPath;
}

/** Parse the repository at `cwd` and write `.flumemap/graph.json` and `.flumemap/flumemap.d.ts`. */
export async function parseRepo(
  cwd: string,
  options?: BuildGraphOptions,
): Promise<ParseRepoResult> {
  const graph = await buildGraph(cwd, options);
  for (const warning of graph.metadata.warnings ?? []) {
    console.warn(warning);
  }
  const flumemapDir = join(cwd, FLUMEMAP_DIR);
  const dtsPath = writeFlumemapDts(flumemapDir);

  const graphPath = join(flumemapDir, GRAPH_FILENAME);
  writeFileSync(graphPath, `${JSON.stringify(graph, null, 2)}\n`, "utf8");

  return { graph, graphPath, dtsPath };
}

/** Load `.flumemap/graph.json` or parse the repo if missing or `refresh` is true. */
export async function loadOrParseGraph(
  cwd: string,
  refresh = false,
): Promise<{ graph: Graph; dtsPath: string }> {
  const flumemapDir = join(cwd, FLUMEMAP_DIR);
  const graphPath = join(flumemapDir, GRAPH_FILENAME);
  const dtsPath = join(flumemapDir, DTS_FILENAME);
  if (refresh || !existsSync(graphPath)) {
    const res = await parseRepo(cwd);
    return { graph: res.graph, dtsPath: res.dtsPath };
  }
  let graph: Graph;
  try {
    graph = parseGraph(JSON.parse(readFileSync(graphPath, "utf8")));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to load ${graphPath}: ${reason}. Re-run with --refresh to rebuild it.`,
    );
  }
  if (!existsSync(dtsPath)) {
    writeFlumemapDts(flumemapDir);
  }
  return { graph, dtsPath };
}
