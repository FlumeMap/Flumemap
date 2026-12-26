import { join } from "node:path";
import { format } from "node:util";
import vm from "node:vm";
import {
  compareAscii,
  createEmptySummariesStore,
  findCycles,
  getBlastRadius,
  getFlow,
  getHubs,
  getSummaryFreshness,
  Project,
  readSummaries,
  ts,
  type BlastRadiusResult,
  type CyclesResult,
  type Graph,
  type HubsResult,
  type Node,
  type SummariesStore,
  type SummaryEntry,
  type SummaryFreshness,
} from "@flumemap/core";
import {
  FLUMEMAP_DIR,
  FLUMEMAP_DTS,
  SUMMARIES_FILENAME,
  loadOrParseGraph,
} from "./parse.js";

export interface RunExecOptions {
  cwd: string;
  code: string;
  timeoutMs?: number;
  maxOutput?: number;
  full?: boolean;
  refresh?: boolean;
}

export interface RunExecResult {
  output: string;
  truncated: boolean;
}

export interface SummaryLookupResult {
  status: SummaryFreshness;
  entry?: SummaryEntry;
  currentHash?: string;
}

export interface MissingSummariesOptions {
  status?: "missing" | "stale";
  kind?: "file" | "function";
  entryId?: string;
  moduleId?: string;
}

export interface MissingSummaryEntry {
  nodeId: string;
  kind: "file" | "function";
  status: "missing" | "stale";
  currentHash?: string;
  entry?: SummaryEntry;
}

export interface GraphQueryApi {
  entries(): Node[];
  find(pattern: string, opts?: { kind?: Node["kind"] }): Node[];
  callers(id: string, depth?: number): Node[];
  deps(id: string, depth?: number): Node[];
  paths(fromId: string, toId: string): Node[][];
  cycles(): CyclesResult;
  blastRadius(id: string): BlastRadiusResult;
  hubs(): HubsResult;
  summary(id: string): SummaryLookupResult;
  missingSummaries(opts?: MissingSummariesOptions): MissingSummaryEntry[];
}

const SANDBOX_CONSOLE_DTS = `declare const console: {
  log(...args: unknown[]): void;
};
`;

/** Type-check `code` against `dtsContent` using an in-memory virtual `ts.CompilerHost`, then transpile to JS. */
function typecheckAndTranspile(
  code: string,
  dtsContent: string,
): { jsCode: string; hasTrailingExpr: boolean } {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      lib: ["lib.es2022.d.ts"],
    },
  });
  project.createSourceFile("sandbox.d.ts", SANDBOX_CONSOLE_DTS);
  project.createSourceFile("flumemap.d.ts", dtsContent);
  const queryFile = project.createSourceFile("query.ts", code);

  const diagnostics = project.getPreEmitDiagnostics();
  if (diagnostics.length > 0) {
    const formatted = ts.formatDiagnostics(
      diagnostics.map((d) => d.compilerObject),
      {
        getCurrentDirectory: () => "/",
        getCanonicalFileName: (f) => f,
        getNewLine: () => "\n",
      },
    );
    throw new Error(`Type-check failed:\n${formatted.trimEnd()}`);
  }

  const statements = queryFile.compilerNode.statements;
  const lastStmt = statements.at(-1);
  const hasTrailingExpr = lastStmt !== undefined && ts.isExpressionStatement(lastStmt);

  const transpiled = ts.transpileModule(code, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
    },
  });
  return { jsCode: transpiled.outputText, hasTrailingExpr };
}

function pushAdj(adj: Map<string, string[]>, key: string, target: string): void {
  const list = adj.get(key) ?? [];
  list.push(target);
  adj.set(key, list);
}

function cloneNode(node: Node): Node {
  return { ...node };
}

function traverseNeighbors(
  graph: Graph,
  startId: string,
  direction: "callers" | "deps",
  depth: number,
): Node[] {
  if (depth <= 0) {
    return [];
  }
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const startNode = nodeById.get(startId);
  if (!startNode) {
    return [];
  }

  const allowedKinds =
    startNode.kind === "file"
      ? new Set(["imports", "calls", "handles"])
      : new Set(["calls", "handles"]);

  const adj = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!allowedKinds.has(edge.kind)) {
      continue;
    }
    const key = direction === "deps" ? edge.from : edge.to;
    const target = direction === "deps" ? edge.to : edge.from;
    pushAdj(adj, key, target);
  }

  const visited = new Set<string>([startId]);
  const found = new Set<string>();
  let frontier = [startId];

  for (let hop = 0; hop < depth && frontier.length > 0; hop++) {
    const nextFrontier: string[] = [];
    for (const current of frontier) {
      for (const neighbor of adj.get(current) ?? []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          found.add(neighbor);
          nextFrontier.push(neighbor);
        }
      }
    }
    frontier = nextFrontier;
  }

  return [...found]
    .sort(compareAscii)
    .map((id) => nodeById.get(id))
    .filter((n): n is Node => n !== undefined)
    .map(cloneNode);
}

/** Build the strictly synchronous `g.*` query helpers over a loaded `Graph` and optional Summaries store. */
export function createGraphQueryApi(
  graph: Graph,
  summaries: SummariesStore = createEmptySummariesStore(),
): GraphQueryApi {
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));

  return Object.freeze({
    entries(): Node[] {
      return graph.nodes
        .filter((n) => n.kind === "entry_point")
        .sort((a, b) => compareAscii(a.id, b.id))
        .map(cloneNode);
    },

    find(pattern: string, opts?: { kind?: Node["kind"] }): Node[] {
      const needle = pattern.toLowerCase();
      return graph.nodes
        .filter((n) => {
          if (opts?.kind && n.kind !== opts.kind) {
            return false;
          }
          if (n.id.toLowerCase().includes(needle)) {
            return true;
          }
          if (n.kind === "entry_point" && n.label?.toLowerCase().includes(needle)) {
            return true;
          }
          if (n.kind === "function" && n.signature?.toLowerCase().includes(needle)) {
            return true;
          }
          return false;
        })
        .sort((a, b) => compareAscii(a.id, b.id))
        .map(cloneNode);
    },

    callers(id: string, depth = 1): Node[] {
      return traverseNeighbors(graph, id, "callers", depth);
    },

    deps(id: string, depth = 1): Node[] {
      return traverseNeighbors(graph, id, "deps", depth);
    },

    paths(fromId: string, toId: string): Node[][] {
      if (!nodeById.has(fromId) || !nodeById.has(toId)) {
        return [];
      }
      const adj = new Map<string, string[]>();
      for (const edge of graph.edges) {
        pushAdj(adj, edge.from, edge.to);
      }
      for (const list of adj.values()) {
        list.sort(compareAscii);
      }

      const results: Node[][] = [];
      const MAX_PATHS = 50;
      const MAX_DEPTH = 25;
      const stack: string[] = [fromId];
      const onPath = new Set<string>([fromId]);

      const dfs = (current: string): void => {
        if (results.length >= MAX_PATHS) {
          return;
        }
        if (current === toId) {
          results.push(
            stack
              .map((id) => nodeById.get(id))
              .filter((n): n is Node => n !== undefined)
              .map(cloneNode),
          );
          return;
        }
        if (stack.length >= MAX_DEPTH) {
          return;
        }
        for (const next of adj.get(current) ?? []) {
          if (!onPath.has(next)) {
            onPath.add(next);
            stack.push(next);
            dfs(next);
            stack.pop();
            onPath.delete(next);
          }
        }
      };

      dfs(fromId);
      return results;
    },

    cycles(): CyclesResult {
      return findCycles(graph);
    },

    blastRadius(id: string): BlastRadiusResult {
      return getBlastRadius(graph, id);
    },

    hubs(): HubsResult {
      return getHubs(graph);
    },

    summary(id: string): SummaryLookupResult {
      const node = nodeById.get(id);
      if (!node || (node.kind !== "file" && node.kind !== "function")) {
        return { status: "missing" };
      }
      const status = getSummaryFreshness(node, summaries.entries) ?? "missing";
      const entry = summaries.entries[node.id];
      const result: SummaryLookupResult = { status };
      if (entry) {
        result.entry = { ...entry };
      }
      if (node.hash !== undefined) {
        result.currentHash = node.hash;
      }
      return result;
    },

    missingSummaries(opts?: MissingSummariesOptions): MissingSummaryEntry[] {
      let flowAllowedIds: Set<string> | undefined;
      if (opts?.entryId !== undefined) {
        flowAllowedIds = new Set<string>();
        const flow = getFlow(graph, opts.entryId);
        for (const flowNode of flow.nodes) {
          flowAllowedIds.add(flowNode.id);
          // Include parent Files of reachable Functions so Flow-scoped File queries work naturally.
          if (flowNode.kind === "function" && flowNode.parentId !== undefined) {
            flowAllowedIds.add(flowNode.parentId);
          }
        }
      }

      const items: MissingSummaryEntry[] = [];
      for (const node of graph.nodes) {
        if (node.kind !== "file" && node.kind !== "function") {
          continue;
        }
        if (opts?.kind !== undefined && node.kind !== opts.kind) {
          continue;
        }
        if (flowAllowedIds !== undefined && !flowAllowedIds.has(node.id)) {
          continue;
        }
        if (opts?.moduleId !== undefined) {
          const moduleId =
            node.kind === "file"
              ? node.parentId
              : node.parentId !== undefined
                ? nodeById.get(node.parentId)?.parentId
                : undefined;
          if (moduleId !== opts.moduleId) {
            continue;
          }
        }

        const status = getSummaryFreshness(node, summaries.entries);
        if (status === null || status === "fresh") {
          continue;
        }
        if (opts?.status !== undefined && status !== opts.status) {
          continue;
        }

        const entry = summaries.entries[node.id];
        const item: MissingSummaryEntry = {
          nodeId: node.id,
          kind: node.kind,
          status,
        };
        if (node.hash !== undefined) {
          item.currentHash = node.hash;
        }
        if (entry) {
          item.entry = { ...entry };
        }
        items.push(item);
      }

      return items.sort((a, b) => compareAscii(a.nodeId, b.nodeId));
    },
  });
}

function omissionHint(omittedItems: number, omittedChars: number): string {
  return `... [truncated: omitted ${omittedItems} items (${omittedChars} chars); pass --full to show all]`;
}

function formatTruncatedOutput(
  items: string[],
  maxOutput: number,
  full: boolean,
): { output: string; truncated: boolean } {
  const joined = items.join("\n");
  if (full || joined.length <= maxOutput) {
    return { output: joined, truncated: false };
  }

  // Truncate at console.log item boundaries so multi-line items are never split mid-payload.
  const kept: string[] = [];
  let usedChars = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const sep = kept.length === 0 ? 0 : 1;
    const remainingItems = items.length - (i + 1);
    const remainingChars =
      joined.length - (usedChars + sep + item.length + (remainingItems > 0 ? 1 : 0));
    const hint =
      remainingItems > 0 ? `\n${omissionHint(remainingItems, remainingChars)}` : "";

    if (usedChars + sep + item.length + hint.length <= maxOutput) {
      kept.push(item);
      usedChars += sep + item.length;
    } else {
      const omittedItems = items.length - kept.length;
      const omittedChars = joined.length - usedChars - (kept.length > 0 ? 1 : 0);
      const finalHint = omissionHint(omittedItems, omittedChars);
      if (kept.length === 0) {
        const prefixBudget = maxOutput - finalHint.length - 1;
        if (prefixBudget > 0) {
          const prefix = item.slice(0, prefixBudget);
          const boundedHint = omissionHint(omittedItems, joined.length - prefix.length);
          return {
            output: `${prefix}\n${boundedHint}`.slice(0, maxOutput),
            truncated: true,
          };
        }
        return {
          output: finalHint.slice(0, maxOutput),
          truncated: true,
        };
      }
      return {
        output: `${kept.join("\n")}\n${finalHint}`,
        truncated: true,
      };
    }
  }

  return { output: joined, truncated: false };
}

/** Auto-parse if needed, type-check against `.flumemap/flumemap.d.ts`, transpile, and execute in a read-only `node:vm` sandbox. */
export async function runExec(options: RunExecOptions): Promise<RunExecResult> {
  const timeoutMs = options.timeoutMs ?? 2000;
  const maxOutput = options.maxOutput ?? 4000;
  const full = options.full ?? false;

  const { graph } = await loadOrParseGraph(options.cwd, options.refresh ?? false);
  const summaries = readSummaries(
    join(options.cwd, FLUMEMAP_DIR, SUMMARIES_FILENAME),
  );

  const { jsCode, hasTrailingExpr } = typecheckAndTranspile(options.code, FLUMEMAP_DTS);

  const outputItems: string[] = [];
  const sandbox = Object.assign(Object.create(null) as Record<string, unknown>, {
    console: Object.freeze({
      log: (...args: unknown[]) => {
        outputItems.push(format(...args));
      },
    }),
    g: createGraphQueryApi(graph, summaries),
  });

  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });
  const script = new vm.Script(jsCode, { filename: "flumemap-exec.js" });
  const evalResult: unknown = script.runInContext(context, { timeout: timeoutMs });
  if (hasTrailingExpr && evalResult !== undefined) {
    outputItems.push(format(evalResult));
  }

  return formatTruncatedOutput(outputItems, maxOutput, full);
}
