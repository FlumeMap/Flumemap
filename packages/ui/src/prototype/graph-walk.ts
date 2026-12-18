import type { Edge, FileNode, FunctionNode } from "@traceflow/core/schema";
import { getFileIdForNode } from "./arch-layout-helpers.js";
import type { PrototypeDataset } from "./types.js";

export type WalkDirection = "inbound" | "outbound";
export type EdgeBadge = "re-export" | "dynamic" | "type-only";

export interface WalkFileEntry {
  fileId: string;
  relPath: string;
  role: string;
  depth: number;
  edgeCount: number;
  edgeKinds: Edge["kind"][];
  badges: EdgeBadge[];
}

export interface WalkFileGraphOptions {
  dataset: PrototypeDataset;
  startFileId: string;
  direction: WalkDirection;
  maxDepth?: number;
}

export interface WalkFileGraphResult {
  step1: WalkFileEntry[];
  step2: WalkFileEntry[];
  furtherOutCount: number;
}

interface AggregatedFileEdge {
  targetId: string;
  count: number;
  kinds: Set<Edge["kind"]>;
}

function collectDynamicFileIds(dataset: PrototypeDataset): Set<string> {
  const dynamicFiles = new Set<string>();
  for (const ref of dataset.graph.unresolved ?? []) {
    if (ref.reason !== "dynamic") continue;
    const fileId = getFileIdForNode(dataset.allNodesById, ref.from);
    if (fileId) dynamicFiles.add(fileId);
  }
  return dynamicFiles;
}

function deriveBadges(
  fileNode: FileNode,
  otherFileId: string,
  dynamicFiles: Set<string>,
): EdgeBadge[] {
  const badges: EdgeBadge[] = [];
  const relPath = fileNode.id.replace(/^file:/, "");
  if (relPath.endsWith("/index.ts") || relPath.endsWith("/index.tsx") || relPath === "index.ts") {
    badges.push("re-export");
  }
  if (dynamicFiles.has(fileNode.id) || dynamicFiles.has(otherFileId)) {
    badges.push("dynamic");
  }
  if (
    fileNode.role === "model" ||
    relPath.endsWith("/types.ts") ||
    relPath === "types.ts" ||
    relPath.endsWith(".d.ts")
  ) {
    badges.push("type-only");
  }
  return badges;
}

/**
 * Shared depth-bounded BFS walk across file-to-file edges.
 * - `inbound`: who depends on `startFileId` (Blast Radius)
 * - `outbound`: what `startFileId` depends on (Dependency Chain)
 */
export function walkFileGraph({
  dataset,
  startFileId,
  direction,
  maxDepth = 2,
}: WalkFileGraphOptions): WalkFileGraphResult {
  const startNode = dataset.allNodesById[startFileId];
  if (!startNode || startNode.kind !== "file") {
    return { step1: [], step2: [], furtherOutCount: 0 };
  }

  const adj = new Map<string, Map<string, AggregatedFileEdge>>();
  for (const edge of dataset.graph.edges) {
    const fromFile = getFileIdForNode(dataset.allNodesById, edge.from);
    const toFile = getFileIdForNode(dataset.allNodesById, edge.to);
    if (!fromFile || !toFile || fromFile === toFile) continue;

    const source = direction === "outbound" ? fromFile : toFile;
    const target = direction === "outbound" ? toFile : fromFile;

    let neighbors = adj.get(source);
    if (!neighbors) {
      neighbors = new Map<string, AggregatedFileEdge>();
      adj.set(source, neighbors);
    }
    let agg = neighbors.get(target);
    if (!agg) {
      agg = { targetId: target, count: 0, kinds: new Set() };
      neighbors.set(target, agg);
    }
    agg.count += 1;
    agg.kinds.add(edge.kind);
  }

  const dynamicFiles = collectDynamicFileIds(dataset);
  const visited = new Set<string>([startFileId]);
  const queue: Array<{ fileId: string; depth: number }> = [
    { fileId: startFileId, depth: 0 },
  ];

  const step1: WalkFileEntry[] = [];
  const step2: WalkFileEntry[] = [];
  let furtherOutCount = 0;

  while (queue.length > 0) {
    const current = queue.shift()!;
    const neighbors = adj.get(current.fileId);
    if (!neighbors) continue;

    for (const agg of neighbors.values()) {
      if (visited.has(agg.targetId)) continue;
      visited.add(agg.targetId);

      const nextDepth = current.depth + 1;
      queue.push({ fileId: agg.targetId, depth: nextDepth });

      if (nextDepth > maxDepth) {
        furtherOutCount += 1;
        continue;
      }

      const targetNode = dataset.allNodesById[agg.targetId];
      if (!targetNode || targetNode.kind !== "file") continue;

      const entry: WalkFileEntry = {
        fileId: targetNode.id,
        relPath: targetNode.id.replace(/^file:/, ""),
        role: targetNode.role,
        depth: nextDepth,
        edgeCount: agg.count,
        edgeKinds: Array.from(agg.kinds),
        badges: deriveBadges(targetNode, current.fileId, dynamicFiles),
      };

      if (nextDepth === 1) {
        step1.push(entry);
      } else if (nextDepth === 2) {
        step2.push(entry);
      }
    }
  }

  const byOrder = (a: WalkFileEntry, b: WalkFileEntry) =>
    b.edgeCount - a.edgeCount || a.relPath.localeCompare(b.relPath);
  step1.sort(byOrder);
  step2.sort(byOrder);

  return { step1, step2, furtherOutCount };
}

/**
 * Compute external inbound and internal file-to-file import counts for a module.
 */
export function getModuleImportStats(
  dataset: PrototypeDataset,
  moduleId: string,
): { externalInboundCount: number; internalImportCount: number } {
  const modFiles = new Set(
    dataset.modules
      .find((m) => m.node.id === moduleId)
      ?.files.map((f) => f.id) ?? [],
  );

  let externalInboundCount = 0;
  let internalImportCount = 0;

  for (const edge of dataset.graph.edges) {
    const fromFile = getFileIdForNode(dataset.allNodesById, edge.from);
    const toFile = getFileIdForNode(dataset.allNodesById, edge.to);
    if (!fromFile || !toFile || fromFile === toFile) continue;

    const fromIn = modFiles.has(fromFile);
    const toIn = modFiles.has(toFile);
    if (fromIn && toIn) {
      internalImportCount += 1;
    } else if (!fromIn && toIn) {
      externalInboundCount += 1;
    }
  }

  return { externalInboundCount, internalImportCount };
}

/**
 * Compute LOC from function endLine metadata or a deterministic fallback estimate.
 */
export function getFileLocEstimate(
  dataset: PrototypeDataset,
  fileId: string,
): { loc: number; isEstimated: boolean } {
  let maxEndLine = 0;
  for (const node of dataset.graph.nodes) {
    if (
      node.kind === "function" &&
      (node as FunctionNode).parentId === fileId &&
      typeof node.endLine === "number"
    ) {
      if (node.endLine > maxEndLine) maxEndLine = node.endLine;
    }
  }
  if (maxEndLine > 0) {
    return { loc: maxEndLine + 4, isEstimated: true };
  }
  let hash = 0;
  for (let i = 0; i < fileId.length; i += 1) {
    hash = (hash * 31 + fileId.charCodeAt(i)) | 0;
  }
  return { loc: 28 + (Math.abs(hash) % 95), isEstimated: true };
}

export function getShortContentHash(input: string, explicitHash?: string): string {
  if (explicitHash) return explicitHash.slice(0, 8);
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function getFileExtensionLabel(relPath: string): string {
  const dot = relPath.lastIndexOf(".");
  if (dot === -1) return "unknown";
  const ext = relPath.slice(dot).toLowerCase();
  const labels: Record<string, string> = {
    ".ts": ".ts · TypeScript",
    ".tsx": ".tsx · TSX",
    ".js": ".js · JavaScript",
    ".jsx": ".jsx · JSX",
    ".mjs": ".mjs · ES Module",
    ".json": ".json · JSON",
  };
  return labels[ext] ?? ext;
}
