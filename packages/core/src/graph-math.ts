import {
  compareAscii,
  type Edge,
  type Graph,
  type Node,
  type NodeId,
  type UnresolvedReference,
} from "./schema.js";

export interface FlowResult {
  entryPointId: NodeId;
  nodes: Node[];
  edges: Edge[];
  unresolved: UnresolvedReference[];
}

export interface BlastRadiusResult {
  nodeId: NodeId;
  kind: Node["kind"] | "unknown";
  upstream: NodeId[];
  downstream: NodeId[];
  edges: Edge[];
}

function edgeKey(edge: Edge): string {
  return `${edge.kind}:${edge.from}->${edge.to}:${edge.order ?? ""}`;
}

function collectReachable(
  seeds: Iterable<NodeId>,
  adj: ReadonlyMap<NodeId, Edge[]>,
  nextNode: (edge: Edge) => NodeId,
  exclude: ReadonlySet<NodeId>,
  edgesOut: Edge[],
  seenEdgeKeys: Set<string>,
): NodeId[] {
  const visited = new Set<NodeId>(exclude);
  const result = new Set<NodeId>();
  const queue: NodeId[] = [...seeds];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of adj.get(current) ?? []) {
      const target = nextNode(edge);
      if (exclude.has(target)) {
        continue;
      }
      const key = edgeKey(edge);
      if (!seenEdgeKeys.has(key)) {
        seenEdgeKeys.add(key);
        edgesOut.push(edge);
      }
      if (!visited.has(target)) {
        visited.add(target);
        result.add(target);
        queue.push(target);
      }
    }
  }

  return [...result].sort(compareAscii);
}

function buildAdjacency(
  edges: readonly Edge[],
  kinds: ReadonlySet<Edge["kind"]>,
  direction: "forward" | "reverse",
): Map<NodeId, Edge[]> {
  const map = new Map<NodeId, Edge[]>();
  for (const edge of edges) {
    if (!kinds.has(edge.kind)) {
      continue;
    }
    const key = direction === "forward" ? edge.from : edge.to;
    const list = map.get(key) ?? [];
    list.push(edge);
    map.set(key, list);
  }
  return map;
}

/** Compute upstream and downstream blast radius scoped by Node kind (Function vs. File). */
export function getBlastRadius(
  graph: Graph,
  nodeId: NodeId,
): BlastRadiusResult {
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) {
    return { nodeId, kind: "unknown", upstream: [], downstream: [], edges: [] };
  }

  const edgesOut: Edge[] = [];
  const seenEdgeKeys = new Set<string>();
  const forwardCalls = buildAdjacency(graph.edges, new Set(["calls"]), "forward");
  const reverseCallsAndHandles = buildAdjacency(
    graph.edges,
    new Set(["calls", "handles"]),
    "reverse",
  );

  if (node.kind === "function") {
    const exclude = new Set<NodeId>([nodeId]);
    const upstream = collectReachable(
      [nodeId],
      reverseCallsAndHandles,
      (e) => e.from,
      exclude,
      edgesOut,
      seenEdgeKeys,
    );
    const downstream = collectReachable(
      [nodeId],
      forwardCalls,
      (e) => e.to,
      exclude,
      edgesOut,
      seenEdgeKeys,
    );
    return { nodeId, kind: node.kind, upstream, downstream, edges: edgesOut };
  }

  if (node.kind === "file") {
    const containedFns = graph.nodes
      .filter((n) => n.kind === "function" && n.parentId === nodeId)
      .map((n) => n.id);
    const exclude = new Set<NodeId>([nodeId, ...containedFns]);
    const forwardImports = buildAdjacency(
      graph.edges,
      new Set(["imports"]),
      "forward",
    );
    const reverseImports = buildAdjacency(
      graph.edges,
      new Set(["imports"]),
      "reverse",
    );

    const upstreamImports = collectReachable(
      [nodeId],
      reverseImports,
      (e) => e.from,
      exclude,
      edgesOut,
      seenEdgeKeys,
    );
    const upstreamFnImpact = collectReachable(
      containedFns,
      reverseCallsAndHandles,
      (e) => e.from,
      exclude,
      edgesOut,
      seenEdgeKeys,
    );
    const downstreamImports = collectReachable(
      [nodeId],
      forwardImports,
      (e) => e.to,
      exclude,
      edgesOut,
      seenEdgeKeys,
    );
    const downstreamFnImpact = collectReachable(
      containedFns,
      forwardCalls,
      (e) => e.to,
      exclude,
      edgesOut,
      seenEdgeKeys,
    );

    const upstream = [...new Set([...upstreamImports, ...upstreamFnImpact])].sort(
      compareAscii,
    );
    const downstream = [
      ...new Set([...downstreamImports, ...downstreamFnImpact]),
    ].sort(compareAscii);

    return { nodeId, kind: node.kind, upstream, downstream, edges: edgesOut };
  }

  if (node.kind === "entry_point") {
    const flow = getFlow(graph, nodeId);
    const downstream = flow.nodes
      .map((n) => n.id)
      .filter((id) => id !== nodeId)
      .sort(compareAscii);
    return {
      nodeId,
      kind: node.kind,
      upstream: [],
      downstream,
      edges: flow.edges,
    };
  }

  return { nodeId, kind: node.kind, upstream: [], downstream: [], edges: [] };
}

export interface CyclesResult {
  imports: NodeId[][];
  calls: NodeId[][];
}

function filterEdgesForNodeKind(
  graph: Graph,
  edgeKind: "imports" | "calls",
  nodeKind: "file" | "function",
): { allowedIds: Set<NodeId>; edges: Edge[] } {
  const allowedIds = new Set<NodeId>(
    graph.nodes.filter((n) => n.kind === nodeKind).map((n) => n.id),
  );
  const edges = graph.edges.filter(
    (e) => e.kind === edgeKind && allowedIds.has(e.from) && allowedIds.has(e.to),
  );
  return { allowedIds, edges };
}

function findSccsForKind(
  graph: Graph,
  edgeKind: "imports" | "calls",
  nodeKind: "file" | "function",
): NodeId[][] {
  const { allowedIds, edges } = filterEdgesForNodeKind(
    graph,
    edgeKind,
    nodeKind,
  );
  const adj = new Map<NodeId, NodeId[]>();
  const selfLoops = new Set<NodeId>();

  for (const edge of edges) {
    if (edge.from === edge.to) {
      selfLoops.add(edge.from);
    }
    const list = adj.get(edge.from) ?? [];
    list.push(edge.to);
    adj.set(edge.from, list);
  }

  for (const list of adj.values()) {
    list.sort(compareAscii);
  }

  let index = 0;
  const indices = new Map<NodeId, number>();
  const lowlink = new Map<NodeId, number>();
  const onStack = new Set<NodeId>();
  const stack: NodeId[] = [];
  const cycles: NodeId[][] = [];

  const strongConnect = (v: NodeId): void => {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: NodeId[] = [];
      let w: NodeId;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);

      if (scc.length > 1 || (scc.length === 1 && selfLoops.has(scc[0]!))) {
        scc.sort(compareAscii);
        cycles.push(scc);
      }
    }
  };

  for (const id of [...allowedIds].sort(compareAscii)) {
    if (!indices.has(id)) {
      strongConnect(id);
    }
  }

  return cycles.sort((a, b) => compareAscii(a[0]!, b[0]!));
}

/** Find strongly connected component cycles separately for `imports` (File) and `calls` (Function). */
export function findCycles(graph: Graph): CyclesResult {
  return {
    imports: findSccsForKind(graph, "imports", "file"),
    calls: findSccsForKind(graph, "calls", "function"),
  };
}

export interface HubEntry {
  nodeId: NodeId;
  inDegree: number;
  outDegree: number;
  totalDegree: number;
}

export interface HubsResult {
  imports: HubEntry[];
  calls: HubEntry[];
}

function rankHubsForKind(
  graph: Graph,
  edgeKind: "imports" | "calls",
  nodeKind: "file" | "function",
): HubEntry[] {
  const { edges } = filterEdgesForNodeKind(graph, edgeKind, nodeKind);
  const degrees = new Map<NodeId, { inDegree: number; outDegree: number }>();

  for (const edge of edges) {
    const fromDeg = degrees.get(edge.from) ?? { inDegree: 0, outDegree: 0 };
    fromDeg.outDegree++;
    degrees.set(edge.from, fromDeg);

    const toDeg = degrees.get(edge.to) ?? { inDegree: 0, outDegree: 0 };
    toDeg.inDegree++;
    degrees.set(edge.to, toDeg);
  }

  const entries: HubEntry[] = [];
  for (const [nodeId, deg] of degrees) {
    entries.push({
      nodeId,
      inDegree: deg.inDegree,
      outDegree: deg.outDegree,
      totalDegree: deg.inDegree + deg.outDegree,
    });
  }

  return entries.sort(
    (a, b) =>
      b.totalDegree - a.totalDegree ||
      b.inDegree - a.inDegree ||
      compareAscii(a.nodeId, b.nodeId),
  );
}

/** Rank File hubs by `imports` degree and Function hubs by `calls` degree separately. */
export function getHubs(graph: Graph): HubsResult {
  return {
    imports: rankHubsForKind(graph, "imports", "file"),
    calls: rankHubsForKind(graph, "calls", "function"),
  };
}

/** Traverse order-sorted `handles` then `calls` Edges from an Entry Point, excluding `imports`. */
export function getFlow(graph: Graph, entryPointId: NodeId): FlowResult {
  const nodeById = new Map<NodeId, Node>(graph.nodes.map((n) => [n.id, n]));
  const visitedNodeIds = new Set<NodeId>();
  const orderedNodes: Node[] = [];
  const edges: Edge[] = [];
  const seenEdgeKeys = new Set<string>();

  const visitNode = (id: NodeId): boolean => {
    if (visitedNodeIds.has(id)) {
      return false;
    }
    visitedNodeIds.add(id);
    const node = nodeById.get(id);
    if (node) {
      orderedNodes.push(node);
    }
    return true;
  };

  visitNode(entryPointId);

  const handlesEdges = graph.edges
    .filter((e) => e.kind === "handles" && e.from === entryPointId)
    .sort(
      (a, b) =>
        (a.order ?? Number.MAX_SAFE_INTEGER) -
          (b.order ?? Number.MAX_SAFE_INTEGER) || compareAscii(a.to, b.to),
    );

  const queue: NodeId[] = [];
  for (const edge of handlesEdges) {
    edges.push(edge);
    seenEdgeKeys.add(edgeKey(edge));
    if (visitNode(edge.to)) {
      queue.push(edge.to);
    }
  }

  const callsByFrom = buildAdjacency(graph.edges, new Set(["calls"]), "forward");
  for (const list of callsByFrom.values()) {
    list.sort((a, b) => compareAscii(a.to, b.to));
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of callsByFrom.get(current) ?? []) {
      const key = edgeKey(edge);
      if (!seenEdgeKeys.has(key)) {
        seenEdgeKeys.add(key);
        edges.push(edge);
      }
      if (visitNode(edge.to)) {
        queue.push(edge.to);
      }
    }
  }

  const unresolved = (graph.unresolved ?? []).filter(
    (ref) => ref.kind !== "import" && visitedNodeIds.has(ref.from),
  );

  return {
    entryPointId,
    nodes: orderedNodes,
    edges,
    unresolved,
  };
}
