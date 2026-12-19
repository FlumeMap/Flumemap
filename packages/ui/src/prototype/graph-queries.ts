import {
  findStronglyConnectedComponents,
  getBlastRadius,
} from "@traceflow/core/graph-math";
import type { Node } from "@traceflow/core/schema";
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

/** Walk up parent containment links to find the owning File Node ID for any Node. */
export function getFileIdForNode(
  allNodesById: NodeLookup,
  nodeId: string | null | undefined,
): string | undefined {
  return getAncestorIdOfKind(allNodesById, nodeId, "file");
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
