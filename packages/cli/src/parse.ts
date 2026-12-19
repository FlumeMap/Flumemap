import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildGraph, parseGraph, type BuildGraphOptions, type Graph } from "@traceflow/core";

export const TRACEFLOW_DIR = ".traceflow";
export const GRAPH_FILENAME = "graph.json";
export const DTS_FILENAME = "traceflow.d.ts";

/** TypeScript declarations for the synchronous `g` sandbox helper used by `traceflow exec`. */
export const TRACEFLOW_DTS = `interface GraphNode {
  id: string;
  kind: "module" | "file" | "function" | "entry_point";
  parentId?: string;
  role?: string;
  label?: string;
  hash?: string;
  startLine?: number;
  endLine?: number;
  isAnonymous?: boolean;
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

declare const g: {
  entries(): GraphNode[];
  find(pattern: string, opts?: { kind?: GraphNode["kind"] }): GraphNode[];
  callers(id: string, depth?: number): GraphNode[];
  deps(id: string, depth?: number): GraphNode[];
  paths(fromId: string, toId: string): GraphNode[][];
  cycles(): CyclesResult;
  blastRadius(id: string): BlastRadiusResult;
  hubs(): HubsResult;
};
`;

export interface ParseRepoResult {
  graph: Graph;
  graphPath: string;
  dtsPath: string;
}

/** Write `.traceflow/traceflow.d.ts` into the target `.traceflow` directory. */
export function writeTraceflowDts(traceflowDir: string): string {
  mkdirSync(traceflowDir, { recursive: true });
  const dtsPath = join(traceflowDir, DTS_FILENAME);
  writeFileSync(dtsPath, TRACEFLOW_DTS, "utf8");
  return dtsPath;
}

/** Parse the repository at `cwd` and write `.traceflow/graph.json` and `.traceflow/traceflow.d.ts`. */
export async function parseRepo(
  cwd: string,
  options?: BuildGraphOptions,
): Promise<ParseRepoResult> {
  const graph = await buildGraph(cwd, options);
  const traceflowDir = join(cwd, TRACEFLOW_DIR);
  const dtsPath = writeTraceflowDts(traceflowDir);

  const graphPath = join(traceflowDir, GRAPH_FILENAME);
  writeFileSync(graphPath, `${JSON.stringify(graph, null, 2)}\n`, "utf8");

  return { graph, graphPath, dtsPath };
}

/** Load `.traceflow/graph.json` or parse the repo if missing or `refresh` is true. */
export async function loadOrParseGraph(
  cwd: string,
  refresh = false,
): Promise<{ graph: Graph; dtsPath: string }> {
  const traceflowDir = join(cwd, TRACEFLOW_DIR);
  const graphPath = join(traceflowDir, GRAPH_FILENAME);
  const dtsPath = join(traceflowDir, DTS_FILENAME);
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
    writeTraceflowDts(traceflowDir);
  }
  return { graph, dtsPath };
}
