import {
  compareAscii,
  extractFileIdFromNodeId,
  extractSymbolFromNodeId,
  type Edge,
  type EdgeKind,
  type EntriesResponse,
  type EntryPointNode,
  type FileNode,
  type FlowResponse,
  type FunctionNode,
  type Graph,
  type ModuleNode,
  type OverviewResponse,
  type ScopeBindings,
  type ScopeImportBinding,
  type SourceResponse,
  type UnresolvedReference,
} from "@flumemap/core/schema";
import { createEmptySummariesStore } from "@flumemap/core/summary";
import type {
  FunctionMeta,
  IssueItem,
  ModuleSummary,
  PrototypeDataset,
} from "./types.js";

export type {
  EntriesResponse,
  FlowResponse,
  OverviewResponse,
  ScopeBindings,
  ScopeImportBinding,
  SourceResponse,
};

export interface FetchSourceOptions {
  start?: number;
  end?: number;
  signal?: AbortSignal;
}

/** Fetch a source file or line slice (with AST scope bindings) from `/api/source`. */
export async function fetchSource(
  file: string,
  options?: FetchSourceOptions,
): Promise<SourceResponse> {
  const params = new URLSearchParams({ file });
  if (options?.start !== undefined) params.set("start", String(options.start));
  if (options?.end !== undefined) params.set("end", String(options.end));
  const res = await fetch(`/api/source?${params.toString()}`, {
    signal: options?.signal,
  });
  if (!res.ok) {
    let message = `Failed to load source (${res.status})`;
    try {
      const err = (await res.json()) as { error?: string };
      if (err.error) message = err.error;
    } catch {
      // Keep status-based fallback message.
    }
    throw new Error(message);
  }
  return (await res.json()) as SourceResponse;
}

function parseEntryMethodAndPath(tag: string, label: string): { method: string; path: string } {
  const spaceIdx = label.indexOf(" ");
  if (spaceIdx > 0) {
    const prefix = label.slice(0, spaceIdx).toUpperCase();
    const rest = label.slice(spaceIdx + 1).trim();
    if (tag === "http") {
      return {
        method: prefix,
        path: rest || "/",
      };
    }
    if (prefix === tag.toUpperCase() && rest) {
      return {
        method: prefix,
        path: rest,
      };
    }
  }
  return {
    method: tag.toUpperCase(),
    path: label,
  };
}

function unresolvedKey(ref: UnresolvedReference): string {
  return `${ref.kind}:${ref.from}:${ref.line ?? 0}:${ref.codeSnippet}`;
}

function buildDeterministicFallback(
  fn: FunctionNode,
  fileRole: string,
  entryLabel: string,
  edges: Edge[],
): string {
  const callees: string[] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    if (edge.kind === "calls" && edge.from === fn.id) {
      const name = edge.to.includes("#") ? edge.to.split("#")[1]! : edge.to;
      if (!seen.has(name)) {
        seen.add(name);
        callees.push(name);
      }
    }
  }

  if (callees.length === 0) {
    return `${fileRole} · ${entryLabel} · leaf`;
  }
  const shown = callees.slice(0, 3).join(", ");
  const extra = callees.length > 3 ? ` (+${callees.length - 3})` : "";
  return `${fileRole} · ${entryLabel} → ${shown}${extra}`;
}

/**
 * Converts live `/api/overview`, `/api/entries`, and any cached `/api/flow` responses
 * into the `PrototypeDataset` shape consumed by the UI shell.
 */
export function buildDatasetFromApi(
  overview: OverviewResponse,
  entriesRes: EntriesResponse,
  flowsByEntry: Record<string, FlowResponse>,
): PrototypeDataset {
  const moduleNodes: ModuleNode[] = overview.modules.map((m) => ({
    id: m.id as ModuleNode["id"],
    kind: "module",
  }));

  const fileNodes: FileNode[] = overview.files ?? [];
  const fileById = new Map<string, FileNode>(fileNodes.map((f) => [f.id, f]));

  const entryPoints: PrototypeDataset["entryPoints"] = entriesRes.entries.map((e) => {
    const label = e.label ?? e.id.replace(/^entry:[^:]+:/, "");
    const { method, path } = parseEntryMethodAndPath(e.tag, label);
    const parentFile = e.fileId ? fileById.get(e.fileId) : undefined;
    const moduleId = e.moduleId ?? parentFile?.parentId ?? "module:root";
    return {
      id: e.id as EntryPointNode["id"],
      kind: "entry_point",
      parentId: e.fileId as EntryPointNode["parentId"],
      label,
      moduleId,
      method,
      path,
    };
  });

  const entryById = new Map(entryPoints.map((ep) => [ep.id, ep]));

  // Merge function nodes, edges, and unresolved items from overview and all fetched flows.
  const fnNodesById = new Map<string, FunctionNode>();
  const edgeMap = new Map<string, Edge>();
  const unresolvedMap = new Map<string, UnresolvedReference>();

  for (const fn of overview.functions ?? []) {
    fnNodesById.set(fn.id, fn);
  }

  for (const edge of overview.importEdges ?? []) {
    edgeMap.set(`${edge.kind}:${edge.from}->${edge.to}:${edge.order ?? ""}`, edge);
  }

  for (const edge of overview.handlesEdges ?? []) {
    edgeMap.set(`${edge.kind}:${edge.from}->${edge.to}:${edge.order ?? ""}`, edge);
  }

  for (const ref of overview.unresolved.items) {
    unresolvedMap.set(unresolvedKey(ref), ref);
  }

  const functionMeta: Record<string, FunctionMeta> = {};

  for (const entryId of Object.keys(flowsByEntry).sort(compareAscii)) {
    const flow = flowsByEntry[entryId]!;
    const entry = entryById.get(entryId as EntryPointNode["id"]);
    const entryLabel = entry?.label ?? entryId.replace(/^entry:[^:]+:/, "");

    for (const node of flow.nodes) {
      if (node.kind === "file" && !fileById.has(node.id)) {
        fileById.set(node.id, node);
      } else if (node.kind === "function") {
        fnNodesById.set(node.id, node);
      }
    }

    for (const edge of flow.edges) {
      edgeMap.set(`${edge.kind}:${edge.from}->${edge.to}:${edge.order ?? ""}`, edge);
    }

    for (const ref of flow.unresolved) {
      unresolvedMap.set(unresolvedKey(ref), ref);
    }

    for (const node of flow.nodes) {
      if (node.kind !== "function") continue;
      const parentFile = node.parentId ? fileById.get(node.parentId) : undefined;
      const role = parentFile?.role ?? "service";
      const name = extractSymbolFromNodeId(node.id) ?? node.id;
      if (!functionMeta[node.id]) {
        functionMeta[node.id] = {
          name,
          signature: node.signature ?? `${name}()`,
          jsdoc: node.jsdoc,
          deterministicFallback: buildDeterministicFallback(node, role, entryLabel, flow.edges),
        };
      }
    }
  }

  const allFileNodes = Array.from(fileById.values()).sort((a, b) => compareAscii(a.id, b.id));
  const allUnresolved = Array.from(unresolvedMap.values()).sort((a, b) =>
    compareAscii(unresolvedKey(a), unresolvedKey(b)),
  );

  const allNodesById: PrototypeDataset["allNodesById"] = {};
  for (const m of moduleNodes) allNodesById[m.id] = m;
  for (const f of allFileNodes) allNodesById[f.id] = f;
  for (const ep of entryPoints) allNodesById[ep.id] = ep;
  for (const fn of fnNodesById.values()) allNodesById[fn.id] = fn;

  // Build issues list from unresolved references and cycles.
  const issues: IssueItem[] = [];
  allUnresolved.forEach((ref, idx) => {
    const fnNode = allNodesById[ref.from];
    const fileId =
      fnNode?.kind === "file"
        ? fnNode.id
        : fnNode?.kind === "function" && fnNode.parentId
          ? fnNode.parentId
          : fnNode?.kind === "entry_point" && fnNode.parentId
            ? fnNode.parentId
            : (extractFileIdFromNodeId(ref.from) ?? "");
    const fileNode = fileId ? fileById.get(fileId) : undefined;
    const moduleId = fileNode?.parentId ?? "module:root";
    const shortFrom =
      extractSymbolFromNodeId(ref.from) ??
      ref.from.replace(/^(file|entry):/, "");
    issues.push({
      id: `unresolved-${idx}`,
      kind: "unresolved",
      severity: ref.reason === "dynamic" ? "error" : "warning",
      moduleId,
      fileId,
      nodeId: ref.from,
      title: `${ref.reason} ${ref.kind} in ${shortFrom}`,
      detail: `${ref.codeSnippet}${ref.line ? ` (line ${ref.line})` : ""}`,
      ref,
    });
  });

  const allCycles = [...overview.cycles.imports, ...overview.cycles.calls];
  allCycles.forEach((cyclePath, idx) => {
    if (cyclePath.length === 0) return;
    const firstId = cyclePath[0]!;
    const fileId = extractFileIdFromNodeId(firstId) ?? "";
    const fileNode = fileId ? fileById.get(fileId) : undefined;
    const moduleId = fileNode?.parentId ?? "module:root";
    const shortNames = cyclePath.map(
      (id) => extractSymbolFromNodeId(id) ?? id.replace(/^(file|module):/, ""),
    );
    issues.push({
      id: `cycle-${idx}`,
      kind: "cycle",
      severity: "warning",
      moduleId,
      fileId,
      nodeId: firstId,
      title: `Cycle: ${shortNames.join(" ↔ ")}`,
      detail: `${cyclePath.length}-node circular dependency`,
      cyclePath,
    });
  });

  // Group module edges by from->to.
  const modEdgeMap = new Map<
    string,
    { fromModule: string; toModule: string; edgeCount: number; kinds: Set<EdgeKind> }
  >();
  for (const me of overview.moduleEdges) {
    const key = `${me.from}->${me.to}`;
    const existing = modEdgeMap.get(key);
    if (existing) {
      existing.edgeCount += me.count;
      existing.kinds.add(me.kind);
    } else {
      modEdgeMap.set(key, {
        fromModule: me.from,
        toModule: me.to,
        edgeCount: me.count,
        kinds: new Set([me.kind]),
      });
    }
  }
  const moduleEdges: PrototypeDataset["moduleEdges"] = Array.from(modEdgeMap.values())
    .map((me) => ({
      fromModule: me.fromModule,
      toModule: me.toModule,
      edgeCount: me.edgeCount,
      kinds: Array.from(me.kinds).sort(compareAscii),
    }))
    .sort((a, b) => compareAscii(a.fromModule, b.fromModule) || compareAscii(a.toModule, b.toModule));

  // Pre-index files, entry points, and issues by moduleId for O(1) lookup per module.
  const filesByModule = new Map<string, FileNode[]>();
  for (const f of allFileNodes) {
    if (!f.parentId) continue;
    let list = filesByModule.get(f.parentId);
    if (!list) {
      list = [];
      filesByModule.set(f.parentId, list);
    }
    list.push(f);
  }

  const entriesByModule = new Map<string, PrototypeDataset["entryPoints"]>();
  for (const ep of entryPoints) {
    let list = entriesByModule.get(ep.moduleId);
    if (!list) {
      list = [];
      entriesByModule.set(ep.moduleId, list);
    }
    list.push(ep);
  }

  const issueCountsByModule = new Map<string, { unresolved: number; cycle: number }>();
  for (const issue of issues) {
    let counts = issueCountsByModule.get(issue.moduleId);
    if (!counts) {
      counts = { unresolved: 0, cycle: 0 };
      issueCountsByModule.set(issue.moduleId, counts);
    }
    if (issue.kind === "unresolved" && issue.ref.reason === "unresolvable") {
      // Only unresolvable refs count toward module warning badges; external/dynamic remain in `issues` for insights.
      counts.unresolved++;
    } else if (issue.kind === "cycle") {
      counts.cycle++;
    }
  }

  // Build ModuleSummary[]
  const importHubMap = new Map(overview.hubs.imports.map((h) => [h.nodeId, h]));
  const modules: ModuleSummary[] = moduleNodes.map((modNode) => {
    const modFiles = filesByModule.get(modNode.id) ?? [];
    const modEntries = entriesByModule.get(modNode.id) ?? [];
    const roleCounts: Record<string, number> = {};
    for (const f of modFiles) {
      roleCounts[f.role] = (roleCounts[f.role] ?? 0) + 1;
    }
    const hubs = modFiles
      .map((f) => {
        const hub = importHubMap.get(f.id);
        return hub
          ? {
              fileId: f.id,
              path: f.id.replace(/^file:/, ""),
              role: f.role,
              edgeCount: hub.totalDegree,
            }
          : null;
      })
      .filter((h): h is NonNullable<typeof h> => h !== null)
      .sort((a, b) => b.edgeCount - a.edgeCount || compareAscii(a.fileId, b.fileId));

    const issueCounts = issueCountsByModule.get(modNode.id);
    const label = modNode.id.replace(/^module:/, "") || "root";

    return {
      node: modNode,
      label,
      description: `${modFiles.length} files · ${modEntries.length} entry points`,
      files: modFiles,
      entryPoints: modEntries,
      roleCounts,
      hubs,
      unresolvedCount: issueCounts?.unresolved ?? 0,
      cycleCount: issueCounts?.cycle ?? 0,
    };
  });

  const graph: Graph = {
    metadata: overview.metadata,
    nodes: [
      ...moduleNodes,
      ...allFileNodes,
      ...entryPoints.map(({ moduleId: _m, method: _method, path: _path, ...ep }) => ep),
      ...Array.from(fnNodesById.values()),
    ].sort((a, b) => compareAscii(a.id, b.id)),
    edges: Array.from(edgeMap.values()).sort(
      (a, b) =>
        compareAscii(a.kind, b.kind) ||
        compareAscii(a.from, b.from) ||
        compareAscii(a.to, b.to) ||
        (a.order ?? 0) - (b.order ?? 0),
    ),
    unresolved: allUnresolved,
  };

  return {
    repoName: overview.repoName ?? "flumemap",
    repoRoot: overview.repoRoot,
    graph,
    modules,
    moduleEdges,
    functionMeta,
    issues,
    entryPoints,
    allNodesById,
    summaries: overview.summaries ?? createEmptySummariesStore(),
    summaryFreshness: overview.summaryFreshness ?? {},
  };
}
