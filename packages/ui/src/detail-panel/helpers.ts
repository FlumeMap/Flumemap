import { BUILT_IN_FILE_ROLES, compareAscii, type FileNode } from "@traceflow/core/schema";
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
