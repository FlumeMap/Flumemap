import {
  findStronglyConnectedComponents,
  getBlastRadius,
} from "@traceflow/core/graph-math";
import { extractFileIdFromNodeId, type Edge, type Node } from "@traceflow/core/schema";
import type { PrototypeDataset } from "./types.js";

export type NodeLookup = PrototypeDataset["allNodesById"];

function getAncestorIdOfKind(
  allNodesById: NodeLookup,
  nodeId: string | null | undefined,
  kind: Node["kind"],
): string | undefined {
  let cur: NodeLookup[string] | undefined = nodeId ? allNodesById[nodeId] : undefined;
  while (cur) {
    if (cur.kind === kind) return cur.id;
    if (!cur.parentId) return undefined;
    cur = allNodesById[cur.parentId];
  }
  return undefined;
}

/** Walk up parent containment links to find the owning File Node ID for any Node.
 * Falls back to parsing `fn:<relPath>#<symbol>` when a Flow is not loaded into `allNodesById` yet.
 */
export function getFileIdForNode(
  allNodesById: NodeLookup,
  nodeId: string | null | undefined,
): string | undefined {
  const fromLookup = getAncestorIdOfKind(allNodesById, nodeId, "file");
  if (fromLookup) return fromLookup;
  if (!nodeId) return undefined;
  const parsedFileId = extractFileIdFromNodeId(nodeId);
  return parsedFileId && allNodesById[parsedFileId]?.kind === "file"
    ? parsedFileId
    : undefined;
}

export interface ProjectedFileEdge {
  edge: Edge;
  fromFileId: string;
  toFileId: string;
}

/** Map Edges to their owning File Node IDs, dropping missing endpoints and (by default) self-loops. */
export function projectFileEdges(
  allNodesById: NodeLookup,
  edges: readonly Edge[],
  options?: { allowSelfLoops?: boolean; kind?: Edge["kind"] },
): ProjectedFileEdge[] {
  const allowSelfLoops = options?.allowSelfLoops ?? false;
  const kind = options?.kind;
  const projected: ProjectedFileEdge[] = [];
  for (const edge of edges) {
    if (kind !== undefined && edge.kind !== kind) continue;
    const fromFileId = getFileIdForNode(allNodesById, edge.from);
    const toFileId = getFileIdForNode(allNodesById, edge.to);
    if (!fromFileId || !toFileId) continue;
    if (!allowSelfLoops && fromFileId === toFileId) continue;
    projected.push({ edge, fromFileId, toFileId });
  }
  return projected;
}

/** Walk up parent containment links to find the owning Module Node ID for any Node. */
export function getModuleIdForNode(
  allNodesById: NodeLookup,
  nodeId: string | null | undefined,
): string | undefined {
  return getAncestorIdOfKind(allNodesById, nodeId, "module");
}

/** Compute upstream and downstream Blast Radius using core's kind-scoped graph rules. */
export function computeBlastRadius(
  dataset: PrototypeDataset,
  targetNodeId: string,
): { upstream: string[]; downstream: string[] } {
  const { upstream, downstream } = getBlastRadius(dataset.graph, targetNodeId);
  return { upstream, downstream };
}

/** Find File-level strongly connected component cycles iteratively via core graph-math. */
export function findFileCycles(
  fileIds: Iterable<string>,
  adj: ReadonlyMap<string, Iterable<string>>,
): string[][] {
  return findStronglyConnectedComponents(fileIds, adj);
}
