import ELK from "elkjs/lib/elk.bundled.js";
import type { Edge as RFEdge, Node as RFNode } from "@xyflow/react";
import type { Edge, FileNode, FunctionNode } from "@flumemap/core/schema";
import {
  buildArchitectureEdges,
  computeFileInOut,
  sortModuleFilesByConnectedY,
} from "./arch-layout-helpers.js";
import { computeFoldedModuleHeight, foldModules } from "./folder-folding.js";
import { resolveNodeSummary } from "./summary-resolution.js";
import type { PrototypeDataset, ViewMode } from "./types.js";

const elk = new ELK();

export interface ArchitectureLayoutOptions {
  dataset: PrototypeDataset;
  expandedModuleId: string | null;
}

export async function layoutArchitectureMap(
  opts: ArchitectureLayoutOptions,
): Promise<{ nodes: RFNode[]; edges: RFEdge[] }> {
  const { dataset, expandedModuleId } = opts;

  const rfNodes: RFNode[] = [];

  // Fold small/deep directories bottom-up before laying out the architecture map.
  const folded = foldModules(dataset.modules, dataset.moduleEdges);

  // Compute per-file and per-module inbound/outbound edge counts
  const fileInOut = computeFileInOut(dataset.graph.edges, dataset.allNodesById);
  const modInOut: Record<string, { inCount: number; outCount: number }> = {};
  for (const mod of folded.modules) {
    modInOut[mod.node.id] = { inCount: 0, outCount: 0 };
  }
  for (const me of folded.moduleEdges) {
    if (modInOut[me.fromModule]) modInOut[me.fromModule].outCount += me.edgeCount;
    if (modInOut[me.toModule]) modInOut[me.toModule].inCount += me.edgeCount;
  }

  const elkChildren = folded.modules.map((mod) => {
    const isExpanded = expandedModuleId === mod.node.id;
    const io = modInOut[mod.node.id] ?? { inCount: 0, outCount: 0 };
    return {
      id: mod.node.id,
      width: 288,
      height: computeFoldedModuleHeight(mod.files.length, io.inCount, isExpanded),
    };
  });

  const elkEdges = folded.moduleEdges.map((me, idx) => ({
    id: `mod-edge-${idx}`,
    sources: [me.fromModule],
    targets: [me.toModule],
  }));

  const laidOut = await elk.layout({
    id: "arch-root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.spacing.nodeNode": "44",
      "elk.layered.spacing.nodeNodeBetweenLayers": "136",
      "elk.spacing.edgeNode": "24",
      "elk.spacing.edgeEdge": "16",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    },
    children: elkChildren,
    edges: elkEdges,
  });

  const moduleXById = new Map<string, number>();
  const moduleYById = new Map<string, number>();
  for (const child of laidOut.children ?? []) {
    moduleXById.set(child.id, child.x ?? 0);
    moduleYById.set(child.id, (child.y ?? 0) + (child.height ?? 160) / 2);
  }

  const displayedFileIds = new Set<string>();

  for (const child of laidOut.children ?? []) {
    const mod = folded.modules.find((m) => m.node.id === child.id);
    if (!mod) continue;

    const isExpanded = expandedModuleId === mod.node.id;
    const io = modInOut[mod.node.id] ?? { inCount: 0, outCount: 0 };
    const sortedFiles = sortModuleFilesByConnectedY(
      mod.files,
      mod.node.id,
      dataset.graph.edges,
      dataset.allNodesById,
      moduleYById,
      folded.moduleIdMap,
    );

    if (isExpanded) {
      for (const f of sortedFiles) {
        displayedFileIds.add(f.id);
      }
    } else {
      for (const f of sortedFiles.slice(0, 6)) {
        displayedFileIds.add(f.id);
      }
    }

    rfNodes.push({
      id: mod.node.id,
      type: "moduleNode",
      position: { x: child.x ?? 0, y: child.y ?? 0 },
      zIndex: isExpanded ? 20 : 10,
      style: {
        width: child.width ?? 288,
        height: child.height ?? computeFoldedModuleHeight(mod.files.length, io.inCount, isExpanded),
      },
      data: {
        module: { ...mod, files: sortedFiles },
        inCount: io.inCount,
        outCount: io.outCount,
        fileInOut,
        isSelected: false,
        isExpanded,
        activeRoleFilter: null,
      },
    });
  }

  const rfEdges = buildArchitectureEdges(
    dataset.graph.edges,
    dataset.allNodesById,
    displayedFileIds,
    moduleXById,
    folded.moduleIdMap,
    folded.moduleEdges,
  );

  return { nodes: rfNodes, edges: rfEdges };
}

export interface FlowLayoutOptions {
  dataset: PrototypeDataset;
  entryPointId: string;
  viewMode: ViewMode;
  depthCap: number;
  collapsedFiles?: Set<string>;
  fileCollapseOverrides?: Record<string, boolean>;
}

const AUTO_COLLAPSE_NODE_THRESHOLD = 150;

export async function layoutEntryPointFlow(
  opts: FlowLayoutOptions,
): Promise<{
  nodes: RFNode[];
  edges: RFEdge[];
  reachableCount: number;
  truncatedCount: number;
  autoCollapsed: boolean;
  cycleEdgeIds: Set<string>;
}> {
  const {
    dataset,
    entryPointId,
    viewMode,
    depthCap,
    collapsedFiles,
    fileCollapseOverrides = {},
  } = opts;

  const adj = new Map<string, Edge[]>();
  const inDegree: Record<string, number> = {};
  const outDegree: Record<string, number> = {};
  for (const edge of dataset.graph.edges) {
    const list = adj.get(edge.from) ?? [];
    list.push(edge);
    adj.set(edge.from, list);
    outDegree[edge.from] = (outDegree[edge.from] ?? 0) + 1;
    inDegree[edge.to] = (inDegree[edge.to] ?? 0) + 1;
  }

  const visitedDepth = new Map<string, number>();
  const queue: Array<{ id: string; depth: number }> = [{ id: entryPointId, depth: 0 }];
  visitedDepth.set(entryPointId, 0);

  const traversedEdges: Edge[] = [];
  const allReachable = new Set<string>([entryPointId]);
  const seenInBfs = new Set<string>([entryPointId]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    const outgoing = adj.get(current.id) ?? [];

    for (const edge of outgoing) {
      allReachable.add(edge.to);
      if (current.depth + 1 > depthCap) {
        continue;
      }
      traversedEdges.push(edge);
      if (!seenInBfs.has(edge.to)) {
        seenInBfs.add(edge.to);
        visitedDepth.set(edge.to, current.depth + 1);
        queue.push({ id: edge.to, depth: current.depth + 1 });
      }
    }
  }

  // Detect real back-edges via 3-color iterative DFS on the traversed subgraph so diamond DAG cross-edges are not flagged as cycles.
  const traversedAdj = new Map<string, Edge[]>();
  for (const edge of traversedEdges) {
    const list = traversedAdj.get(edge.from) ?? [];
    list.push(edge);
    traversedAdj.set(edge.from, list);
  }
  const cycleEdgeKeys = new Set<string>();
  const color = new Map<string, 1 | 2>();
  const stack: Array<{ nodeId: string; edgeIdx: number }> = [{ nodeId: entryPointId, edgeIdx: 0 }];
  color.set(entryPointId, 1);

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    const outgoing = traversedAdj.get(frame.nodeId) ?? [];
    if (frame.edgeIdx >= outgoing.length) {
      color.set(frame.nodeId, 2);
      stack.pop();
      continue;
    }
    const edge = outgoing[frame.edgeIdx++];
    const targetColor = color.get(edge.to);
    if (targetColor === 1) {
      cycleEdgeKeys.add(`${edge.from}->${edge.to}`);
    } else if (targetColor === undefined) {
      color.set(edge.to, 1);
      stack.push({ nodeId: edge.to, edgeIdx: 0 });
    }
  }

  const includedNodeIds = Array.from(visitedDepth.keys());
  const entryNode = dataset.allNodesById[entryPointId];

  const fileGroups = new Map<string, FunctionNode[]>();
  for (const id of includedNodeIds) {
    const node = dataset.allNodesById[id];
    if (node && node.kind === "function" && node.parentId) {
      const list = fileGroups.get(node.parentId) ?? [];
      list.push(node);
      fileGroups.set(node.parentId, list);
    }
  }

  const fileWidth = 316;
  const rowHeight = viewMode === "plain" ? 58 : 60;
  const rowGap = 6;

  const elkChildren: Array<{
    id: string;
    width: number;
    height: number;
  }> = [];

  if (entryNode) {
    elkChildren.push({
      id: entryNode.id,
      width: 244,
      height: 76,
    });
  }

  const autoCollapsed = includedNodeIds.length >= AUTO_COLLAPSE_NODE_THRESHOLD;
  const isFileCollapsed = (fileId: string): boolean => {
    const override = fileCollapseOverrides[fileId];
    if (override !== undefined) return override;
    if (collapsedFiles?.has(fileId)) return true;
    return autoCollapsed && (fileGroups.get(fileId)?.length ?? 0) > 1;
  };

  for (const [fileId, fns] of fileGroups.entries()) {
    const isCollapsed = isFileCollapsed(fileId);
    if (isCollapsed) {
      elkChildren.push({
        id: fileId,
        width: 268,
        height: 68,
      });
    } else {
      const listHeight =
        fns.length * rowHeight + Math.max(0, fns.length - 1) * rowGap;
      elkChildren.push({
        id: fileId,
        width: fileWidth,
        height: 54 + listHeight,
      });
    }
  }

  const resolveFileEndpoint = (nodeId: string): string => {
    const node = dataset.allNodesById[nodeId];
    if (node?.kind === "function" && node.parentId) {
      return node.parentId;
    }
    return nodeId;
  };

  const elkEdges: Array<{ id: string; sources: string[]; targets: string[] }> = [];
  const edgeRecords: Array<{
    id: string;
    source: string;
    target: string;
    sourceHandle?: string;
    targetHandle?: string;
    edge: Edge;
    isCycle: boolean;
  }> = [];

  const seenElkEdgePairs = new Set<string>();
  traversedEdges.forEach((edge, idx) => {
    const source = resolveFileEndpoint(edge.from);
    const target = resolveFileEndpoint(edge.to);
    if (source === target) return;
    const id = `flow-edge-${idx}`;
    const isCycle = cycleEdgeKeys.has(`${edge.from}->${edge.to}`);
    const sourceNode = dataset.allNodesById[edge.from];
    const targetNode = dataset.allNodesById[edge.to];
    const sourceHandle =
      sourceNode?.kind === "function" && !isFileCollapsed(source)
        ? edge.from
        : undefined;
    const targetHandle =
      targetNode?.kind === "function" && !isFileCollapsed(target)
        ? edge.to
        : undefined;

    // Deduplicate parallel container-level edges before elk.layout while keeping all React Flow edges.
    const pairKey = `${source}->${target}`;
    if (!seenElkEdgePairs.has(pairKey)) {
      seenElkEdgePairs.add(pairKey);
      elkEdges.push({ id, sources: [source], targets: [target] });
    }
    edgeRecords.push({
      id,
      source,
      target,
      sourceHandle,
      targetHandle,
      edge,
      isCycle,
    });
  });

  const laidOut = await elk.layout({
    id: "flow-root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.spacing.nodeNode": "36",
      "elk.layered.spacing.nodeNodeBetweenLayers": "76",
    },
    children: elkChildren,
    edges: elkEdges,
  });

  // Pre-index genuinely unresolvable counts by `from` (external/dynamic refs stay in the detail panel).
  const unresolvedCountByFrom = new Map<string, number>();
  for (const u of dataset.graph.unresolved ?? []) {
    if (u.reason !== "unresolvable") continue;
    unresolvedCountByFrom.set(u.from, (unresolvedCountByFrom.get(u.from) ?? 0) + 1);
  }
  const cycleNodeIds = new Set<string>();
  for (const issue of dataset.issues) {
    if (issue.kind === "cycle") {
      for (const id of issue.cyclePath) {
        cycleNodeIds.add(id);
      }
    }
  }

  const rfNodes: RFNode[] = [];

  for (const child of laidOut.children ?? []) {
    if (child.id === entryPointId && entryNode?.kind === "entry_point") {
      rfNodes.push({
        id: entryNode.id,
        type: "entryPointNode",
        position: { x: child.x ?? 0, y: child.y ?? 0 },
        style: { width: child.width ?? 244, height: child.height ?? 76 },
        data: {
          entryPoint: entryNode,
          isSelected: false,
        },
      });
      continue;
    }

    const fileNode = dataset.allNodesById[child.id] as FileNode | undefined;
    if (!fileNode || fileNode.kind !== "file") continue;

    const fns = fileGroups.get(fileNode.id) ?? [];
    const isCollapsed = isFileCollapsed(fileNode.id);

    const functionItems = fns.map((fnNode) => {
      const meta = dataset.functionMeta[fnNode.id];
      const resolvedSummary = resolveNodeSummary({
        node: fnNode,
        entries: dataset.summaries?.entries ?? {},
        freshnessOverride: dataset.summaryFreshness?.[fnNode.id],
        jsdoc: meta?.jsdoc ?? fnNode.jsdoc,
        fallback: meta?.deterministicFallback ?? `${fileNode.role} step`,
      });
      return {
        fn: fnNode,
        meta,
        resolvedSummary,
        unresolvedCount: unresolvedCountByFrom.get(fnNode.id) ?? 0,
        inDegree: inDegree[fnNode.id] ?? 0,
        outDegree: outDegree[fnNode.id] ?? 0,
        inCycle: cycleNodeIds.has(fnNode.id),
      };
    });

    rfNodes.push({
      id: fileNode.id,
      type: "fileContainerNode",
      position: { x: child.x ?? 0, y: child.y ?? 0 },
      style: {
        width: child.width ?? fileWidth,
        height: child.height ?? 140,
      },
      data: {
        file: fileNode,
        functions: functionItems,
        functionCount: fns.length,
        viewMode,
        isCollapsed,
        isSelected: false,
        selectedNodeId: null,
        highlightedNodeId: null,
      },
    });
  }

  const cycleEdgeIds = new Set<string>();
  const rfEdges: RFEdge[] = edgeRecords.map((rec) => {
    if (rec.isCycle) cycleEdgeIds.add(rec.id);
    const label = rec.isCycle ? "cycle" : rec.edge.kind;

    return {
      id: rec.id,
      source: rec.source,
      target: rec.target,
      sourceHandle: rec.sourceHandle,
      targetHandle: rec.targetHandle,
      type: "smoothstep",
      animated: rec.isCycle,
      className: rec.isCycle ? "tf-edge-animated" : undefined,
      label,
      data: { isCycle: rec.isCycle, isFlowEdge: true },
      style: {
        stroke: rec.isCycle ? "#f59e0b" : rec.edge.kind === "handles" ? "#fb7185" : "#52525b",
        strokeWidth: rec.isCycle ? 2 : 1.5,
      },
      labelStyle: {
        fill: rec.isCycle
          ? "#fcd34d"
          : rec.edge.kind === "handles"
            ? "#fda4af"
            : "#a1a1aa",
        fontSize: 10,
        fontFamily: "var(--font-mono)",
      },
      labelBgStyle: {
        fill: "#0f1219",
        fillOpacity: 0.92,
      },
    };
  });

  return {
    nodes: rfNodes,
    edges: rfEdges,
    reachableCount: includedNodeIds.length,
    truncatedCount: Math.max(0, allReachable.size - includedNodeIds.length),
    autoCollapsed,
    cycleEdgeIds,
  };
}
