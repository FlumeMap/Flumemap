import {
  BUILT_IN_FILE_ROLES,
  compareAscii,
  extractSymbolFromNodeId,
  type FileNode,
} from "@flumemap/core/schema";
import { getFileIdForNode } from "../graph-queries.js";
import type { ModuleSummary, PrototypeDataset } from "../types.js";

export type ReviewStatus = "unreviewed" | "reviewed" | "flagged";

export const REVIEW_STATUSES: readonly ReviewStatus[] = [
  "unreviewed",
  "reviewed",
  "flagged",
] as const;

export const EDITABLE_FILE_ROLES: readonly string[] = [
  ...BUILT_IN_FILE_ROLES,
  "unclassified",
];

/**
 * Returns a derived PrototypeDataset with live file-role overrides applied
 * so Overview metrics, Module roleCounts, and FileInspector badges update immediately.
 */
export function applyRoleOverrides(
  dataset: PrototypeDataset,
  roleOverrides: Record<string, string>,
): PrototypeDataset {
  const overrideKeys = Object.keys(roleOverrides);
  if (overrideKeys.length === 0) return dataset;

  const updatedNodes = dataset.graph.nodes.map((node) => {
    if (node.kind === "file" && roleOverrides[node.id]) {
      return { ...node, role: roleOverrides[node.id]! };
    }
    return node;
  });

  const updatedAllNodesById: PrototypeDataset["allNodesById"] = {
    ...dataset.allNodesById,
  };
  for (const node of updatedNodes) {
    updatedAllNodesById[node.id] = node;
  }

  const updatedModules: ModuleSummary[] = dataset.modules.map((mod) => {
    const files = mod.files.map((f) =>
      roleOverrides[f.id] ? { ...f, role: roleOverrides[f.id]! } : f,
    );
    const roleCounts: Record<string, number> = {};
    for (const f of files) {
      roleCounts[f.role] = (roleCounts[f.role] ?? 0) + 1;
    }
    const hubs = mod.hubs.map((h) => ({
      ...h,
      role: roleOverrides[h.fileId] ?? h.role,
    }));
    return { ...mod, files, roleCounts, hubs };
  });

  return {
    ...dataset,
    graph: {
      ...dataset.graph,
      nodes: updatedNodes,
    },
    modules: updatedModules,
    allNodesById: updatedAllNodesById,
  };
}

export interface RepoOverviewMetrics {
  fileCount: number;
  unclassifiedCount: number;
  internalImports: number;
  totalImports: number;
  routeCount: number;
  reviewedCount: number;
  flaggedCount: number;
  unreviewedCount: number;
  mostDependedOn: Array<{
    file: FileNode;
    inCount: number;
    totalCount: number;
  }>;
  readingStarts: FileNode[];
}

export function computeRepoOverviewMetrics(
  dataset: PrototypeDataset,
  reviewStatuses: Record<string, ReviewStatus>,
): RepoOverviewMetrics {
  const files = dataset.graph.nodes.filter(
    (n): n is FileNode => n.kind === "file",
  );
  const inCounts: Record<string, number> = {};
  const totalCounts: Record<string, number> = {};
  for (const f of files) {
    inCounts[f.id] = 0;
    totalCounts[f.id] = 0;
  }

  let internalImports = 0;
  for (const edge of dataset.graph.edges) {
    const fromFile = getFileIdForNode(dataset.allNodesById, edge.from);
    const toFile = getFileIdForNode(dataset.allNodesById, edge.to);
    if (fromFile && toFile && fromFile !== toFile) {
      internalImports += 1;
      inCounts[toFile] = (inCounts[toFile] ?? 0) + 1;
      totalCounts[fromFile] = (totalCounts[fromFile] ?? 0) + 1;
      totalCounts[toFile] = (totalCounts[toFile] ?? 0) + 1;
    } else if (fromFile && !toFile) {
      totalCounts[fromFile] = (totalCounts[fromFile] ?? 0) + 1;
    } else if (toFile && !fromFile) {
      inCounts[toFile] = (inCounts[toFile] ?? 0) + 1;
      totalCounts[toFile] = (totalCounts[toFile] ?? 0) + 1;
    }
  }

  let mostDependedOn = [...files]
    .map((file) => ({
      file,
      inCount: inCounts[file.id] ?? 0,
      totalCount: totalCounts[file.id] ?? 0,
    }))
    .filter((item) => item.totalCount > 0)
    .sort((a, b) => b.inCount - a.inCount || b.totalCount - a.totalCount)
    .slice(0, 6);

  if (mostDependedOn.length === 0) {
    const seenHubIds = new Set<string>();
    mostDependedOn = dataset.modules
      .flatMap((mod) => mod.hubs)
      .filter((hub) => {
        if (seenHubIds.has(hub.fileId)) return false;
        seenHubIds.add(hub.fileId);
        return true;
      })
      .sort((a, b) => b.edgeCount - a.edgeCount)
      .slice(0, 6)
      .map((hub) => {
        const file = dataset.allNodesById[hub.fileId];
        return file?.kind === "file"
          ? { file, inCount: hub.edgeCount, totalCount: hub.edgeCount }
          : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }

  const effectiveInternalImports =
    internalImports > 0
      ? internalImports
      : dataset.graph.metadata.resolutionStats.resolvedImports;

  const readingStarts = files.filter((file) => (inCounts[file.id] ?? 0) === 0);
  const unclassifiedCount = files.filter(
    (f) => f.role === "unclassified" || f.role === "unknown",
  ).length;

  let reviewedCount = 0;
  let flaggedCount = 0;
  for (const file of files) {
    const status = reviewStatuses[file.id] ?? "unreviewed";
    if (status === "reviewed") reviewedCount += 1;
    else if (status === "flagged") flaggedCount += 1;
  }

  return {
    fileCount: files.length,
    unclassifiedCount,
    internalImports: effectiveInternalImports,
    totalImports: dataset.graph.metadata.resolutionStats.totalImports,
    routeCount: dataset.entryPoints.length,
    reviewedCount,
    flaggedCount,
    unreviewedCount: Math.max(0, files.length - reviewedCount - flaggedCount),
    mostDependedOn,
    readingStarts,
  };
}

export function formatFrameworkLabel(
  frameworks?: string[],
  emptyLabel = "No framework detected",
): string {
  if (!frameworks || frameworks.length === 0) return emptyLabel;
  const labels = [...new Set(frameworks)]
    .sort(compareAscii)
    .map((fw) => `${fw.charAt(0).toUpperCase()}${fw.slice(1)}`);
  return `TypeScript / ${labels.join(", ")}`;
}

export function formatNodeDisplayName(
  dataset: PrototypeDataset,
  nodeId: string,
): string {
  const node = dataset.allNodesById[nodeId];
  if (!node) return nodeId;
  if (node.kind === "function") {
    return dataset.functionMeta[node.id]?.name ?? node.id.split("#")[1] ?? node.id;
  }
  return node.id.replace(/^(module|file|entry):/, "");
}

/** Push the previously selected node onto the inspector Back stack without consecutive duplicates. */
export function pushInspectorHistory(
  history: readonly string[],
  previousNodeId: string | null,
  nextNodeId: string,
): string[] {
  if (!previousNodeId || previousNodeId === nextNodeId) return [...history];
  if (history[history.length - 1] === previousNodeId) return [...history];
  return [...history, previousNodeId];
}

/** Pop the most recent node ID from the inspector Back stack. */
export function popInspectorHistory(history: readonly string[]): {
  previousId: string | null;
  history: string[];
} {
  if (history.length === 0) return { previousId: null, history: [] };
  const next = [...history];
  const previousId = next.pop() ?? null;
  return { previousId, history: next };
}

/** Build a `vscode://file/<absPath>:<line>` URI when `repoRoot` is known. */
export function buildVscodeUri(
  repoRoot: string | undefined,
  relPath: string,
  line?: number,
): string | null {
  if (!repoRoot) return null;
  const root = repoRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const rel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const suffix = line && line > 0 ? `:${line}` : "";
  return `vscode://file/${root}/${rel}${suffix}`;
}

/** Build a v1 callee-name → target `fn:...` ID map for outgoing `calls` edges (ASCII-sorted for determinism). */
export function buildOutgoingCallTargets(
  dataset: PrototypeDataset,
  sourceNodeId: string,
): Map<string, string> {
  const candidates: Array<{ sym: string; targetId: string }> = [];
  const sourceNode = dataset.allNodesById[sourceNodeId];
  const isFileSource = sourceNode?.kind === "file";

  for (const edge of dataset.graph.edges) {
    if (edge.kind !== "calls") continue;
    const fromMatches =
      edge.from === sourceNodeId ||
      (isFileSource && dataset.allNodesById[edge.from]?.parentId === sourceNodeId);
    if (!fromMatches || !edge.to.startsWith("fn:")) continue;
    const sym = dataset.functionMeta[edge.to]?.name ?? extractSymbolFromNodeId(edge.to);
    if (sym) candidates.push({ sym, targetId: edge.to });
  }

  candidates.sort((a, b) => compareAscii(a.sym, b.sym) || compareAscii(a.targetId, b.targetId));
  const targets = new Map<string, string>();
  for (const { sym, targetId } of candidates) {
    if (!targets.has(sym)) targets.set(sym, targetId);
  }
  return targets;
}

/** Count unresolved references and cycle issues attributed to each function in a file. */
export function countIssuesByFunction(
  dataset: PrototypeDataset,
  fileId: string,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const issue of dataset.issues) {
    if (issue.fileId !== fileId) continue;
    if (issue.nodeId.startsWith("fn:")) {
      counts.set(issue.nodeId, (counts.get(issue.nodeId) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Resolve a relative import specifier from `ScopeBindings.imports` to a target
 * `file:...` node among outgoing `imports` edges of `fromFileId` (ASCII-sorted).
 */
export function resolveScopeImportFileId(
  dataset: PrototypeDataset,
  fromFileId: string | undefined,
  specifier: string,
): string | null {
  if (!fromFileId || !specifier.startsWith(".")) return null;
  const specBase = specifier.split("/").pop()?.replace(/\.[^.]+$/, "") ?? "";
  if (!specBase) return null;

  const specSuffix = specifier.replace(/^\.{1,2}\//, "").replace(/\.[^.]+$/, "");
  const candidates = dataset.graph.edges
    .filter((e) => e.kind === "imports" && e.from === fromFileId && e.to.startsWith("file:"))
    .map((e) => e.to)
    .sort(compareAscii);

  for (const fileId of candidates) {
    const relNoExt = fileId.replace(/^file:/, "").replace(/\.[^.]+$/, "");
    if (relNoExt.endsWith(specSuffix)) return fileId;
  }
  for (const fileId of candidates) {
    const fileBase = fileId.replace(/^file:/, "").split("/").pop()?.replace(/\.[^.]+$/, "");
    if (fileBase === specBase) return fileId;
  }
  return null;
}

/** Find an entry point associated with a node (direct handler or owning file), deterministic via ASCII order. */
export function findEntryPointForNode(
  dataset: PrototypeDataset,
  nodeId: string,
): string | null {
  const node = dataset.allNodesById[nodeId];
  if (node?.kind === "entry_point") return node.id;
  const directEntries = dataset.graph.edges
    .filter((e) => e.kind === "handles" && e.to === nodeId && e.from.startsWith("entry:"))
    .map((e) => e.from)
    .sort(compareAscii);
  if (directEntries.length > 0) return directEntries[0]!;
  const fileId = getFileIdForNode(dataset.allNodesById, nodeId);
  if (!fileId) return null;
  const fileEntries = dataset.entryPoints
    .filter((ep) => ep.parentId === fileId)
    .map((ep) => ep.id)
    .sort(compareAscii);
  return fileEntries[0] ?? null;
}
