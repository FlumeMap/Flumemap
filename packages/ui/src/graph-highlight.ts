import type { Edge as RFEdge } from "@xyflow/react";
import type { FlumeMapEdgeVisualState } from "./edges/index.js";
import { bundleOverflowEdges, type StyledEdgeEntry } from "./edges/overflow-bundle.js";
import type { ArchEdgeData } from "./arch-layout-helpers.js";
import { getFileIdForNode, getModuleIdForNode, projectFileEdges } from "./graph-queries.js";
import { matchesRailFilter } from "./rail-taxonomy.js";
import type { EdgeAnimationMode, PrototypeDataset } from "./types.js";

export interface ArchFocusContext {
  connectedModules: Set<string>;
  hasModuleDimming: boolean;
  hasSelection: boolean;
  archSelectId: string | null;
  selectedFileId: string | null;
}

export function computeArchFocusContext(
  dataset: PrototypeDataset,
  activeModuleId: string | null,
  selectedNodeId: string | null,
  highlightedNodeId: string | null,
): ArchFocusContext {
  const getModuleId = (nodeId: string | null): string | null =>
    getModuleIdForNode(dataset.allNodesById, nodeId) ?? null;

  const connectedModules = new Set<string>();
  const selectedFileId = getFileIdForNode(dataset.allNodesById, selectedNodeId) ?? null;

  if (selectedFileId) {
    const ownerMod = getModuleId(selectedFileId);
    if (ownerMod) connectedModules.add(ownerMod);
    for (const { fromFileId: fromFile, toFileId: toFile } of projectFileEdges(
      dataset.allNodesById,
      dataset.graph.edges,
    )) {
      if (fromFile === selectedFileId) {
        const toMod = dataset.allNodesById[toFile]?.parentId;
        if (toMod) connectedModules.add(toMod);
      }
      if (toFile === selectedFileId) {
        const fromMod = dataset.allNodesById[fromFile]?.parentId;
        if (fromMod) connectedModules.add(fromMod);
      }
    }
    return {
      connectedModules,
      hasModuleDimming: true,
      hasSelection: true,
      archSelectId: null,
      selectedFileId,
    };
  }

  const archSelectId = activeModuleId ?? selectedNodeId ?? highlightedNodeId;
  const archSelectModuleId = getModuleId(archSelectId);
  if (archSelectModuleId) {
    connectedModules.add(archSelectModuleId);
    for (const me of dataset.moduleEdges) {
      if (me.fromModule === archSelectModuleId) connectedModules.add(me.toModule);
      if (me.toModule === archSelectModuleId) connectedModules.add(me.fromModule);
    }
  }

  return {
    connectedModules,
    hasModuleDimming: archSelectModuleId !== null,
    hasSelection: archSelectId !== null,
    archSelectId,
    selectedFileId: null,
  };
}

export interface ExpandedScrollWindow {
  moduleId: string;
  aboveFileIds: Set<string>;
  visibleFileIds: Set<string>;
  belowFileIds: Set<string>;
}

/**
 * Re-anchors edge handles for files outside the expanded module's visible scroll window
 * to the module's `:above:` or `:below:` handles, or restores per-file handles when visible.
 */
export function applyScrollWindowHandles(
  e: RFEdge,
  scrollWindow: ExpandedScrollWindow,
): RFEdge {
  const edgeData = e.data as ArchEdgeData | undefined;
  const { moduleId, aboveFileIds, visibleFileIds, belowFileIds } = scrollWindow;
  let sourceHandle = e.sourceHandle;
  let targetHandle = e.targetHandle;

  if (e.source === moduleId && edgeData?.sourceFile) {
    const side = e.sourceHandle?.endsWith(":left") ? "left" : "right";
    if (aboveFileIds.has(edgeData.sourceFile)) {
      sourceHandle = `${moduleId}:above:source:${side}`;
    } else if (belowFileIds.has(edgeData.sourceFile)) {
      sourceHandle = `${moduleId}:below:source:${side}`;
    } else if (visibleFileIds.has(edgeData.sourceFile) && edgeData.sourceHandleBase) {
      sourceHandle = `${edgeData.sourceHandleBase}:source:${side}`;
    }
  }

  if (e.target === moduleId && edgeData?.targetFile) {
    const side = e.targetHandle?.endsWith(":right") ? "right" : "left";
    if (aboveFileIds.has(edgeData.targetFile)) {
      targetHandle = `${moduleId}:above:target:${side}`;
    } else if (belowFileIds.has(edgeData.targetFile)) {
      targetHandle = `${moduleId}:below:target:${side}`;
    } else if (visibleFileIds.has(edgeData.targetFile) && edgeData.targetHandleBase) {
      targetHandle = `${edgeData.targetHandleBase}:target:${side}`;
    }
  }

  if (sourceHandle === e.sourceHandle && targetHandle === e.targetHandle) {
    return e;
  }
  return {
    ...e,
    sourceHandle,
    targetHandle,
  };
}

/** Above this count, suppress bulk dash animations to avoid 100+ simultaneous SVG repaints. */
export const MAX_ANIMATED_EDGES = 30;

function edgeVisualEqual(
  a: FlumeMapEdgeVisualState | undefined,
  b: FlumeMapEdgeVisualState,
): boolean {
  if (!a) return false;
  return (
    a.isInbound === b.isInbound &&
    a.isOutbound === b.isOutbound &&
    a.isCycle === b.isCycle &&
    a.isHandles === b.isHandles &&
    a.isHovered === b.isHovered &&
    a.isSelected === b.isSelected &&
    a.isDimmed === b.isDimmed &&
    a.isActive === b.isActive &&
    a.isAnimated === b.isAnimated
  );
}

function reuseEdgeIfUnchanged(
  original: RFEdge,
  base: RFEdge,
  opts: {
    hidden?: boolean;
    zIndex: number;
    animated: boolean;
    className: string | undefined;
    label: string | undefined;
    isFlowEdge: boolean;
    visual: FlumeMapEdgeVisualState;
    stroke: string;
    strokeWidth: number;
    opacity: number;
  },
): RFEdge {
  const prevData = original.data as
    | { label?: string; isFlowEdge?: boolean; visual?: FlumeMapEdgeVisualState }
    | undefined;
  const prevStyle = original.style;
  if (
    base === original &&
    original.type === "flumemapEdge" &&
    (opts.hidden === undefined || original.hidden === opts.hidden) &&
    original.zIndex === opts.zIndex &&
    original.animated === opts.animated &&
    original.className === opts.className &&
    prevData?.label === opts.label &&
    prevData?.isFlowEdge === opts.isFlowEdge &&
    edgeVisualEqual(prevData?.visual, opts.visual) &&
    prevStyle?.stroke === opts.stroke &&
    prevStyle?.strokeWidth === opts.strokeWidth &&
    prevStyle?.opacity === opts.opacity
  ) {
    return original;
  }

  return {
    ...base,
    type: "flumemapEdge",
    ...(opts.hidden !== undefined ? { hidden: opts.hidden } : {}),
    zIndex: opts.zIndex,
    animated: opts.animated,
    className: opts.className,
    data: {
      ...base.data,
      label: opts.label,
      isFlowEdge: opts.isFlowEdge,
      visual: opts.visual,
    },
    style: {
      ...original.style,
      stroke: opts.stroke,
      strokeWidth: opts.strokeWidth,
      opacity: opts.opacity,
    },
  };
}

export interface BlastPathHover {
  fromId: string;
  toId: string;
  direction: "upstream" | "downstream";
}

/**
 * Returns every edge lying on a directed path between `blastPath.fromId` and
 * `blastPath.toId` (respecting direction). Used to highlight intermediate
 * call-chain hops when hovering a Blast Radius row in Entry Point Flow view.
 */
export function computeFlowPathEdgeIds(
  edges: RFEdge[],
  blastPath: BlastPathHover,
  allNodesById: Record<string, { kind: string; parentId?: string }>,
): Set<string> {
  const endpoints = new Set<string>();
  const adjOut = new Map<string, string[]>();
  const adjIn = new Map<string, string[]>();

  for (const e of edges) {
    const u = e.sourceHandle ?? e.source;
    const v = e.targetHandle ?? e.target;
    endpoints.add(u).add(v);
    adjOut.set(u, [...(adjOut.get(u) ?? []), v]);
    adjIn.set(v, [...(adjIn.get(v) ?? []), u]);
  }

  // Fall back to parentId when the target function lives inside a collapsed container.
  const resolveEndpoint = (id: string): string =>
    endpoints.has(id) ? id : (allNodesById[id]?.parentId ?? id);
  const start = resolveEndpoint(blastPath.direction === "downstream" ? blastPath.fromId : blastPath.toId);
  const end = resolveEndpoint(blastPath.direction === "downstream" ? blastPath.toId : blastPath.fromId);

  const reachable = (origin: string, adj: Map<string, string[]>): Set<string> => {
    const visited = new Set<string>([origin]);
    const queue = [origin];
    for (let i = 0; i < queue.length; i++) {
      for (const nxt of adj.get(queue[i]) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    return visited;
  };

  const forward = reachable(start, adjOut);
  const backward = reachable(end, adjIn);
  const result = new Set<string>();
  for (const e of edges) {
    if (forward.has(e.sourceHandle ?? e.source) && backward.has(e.targetHandle ?? e.target)) {
      result.add(e.id);
    }
  }
  return result;
}

export function styleEdgesForFocus(params: {
  edges: RFEdge[];
  dataset: PrototypeDataset;
  activeEntryPointId: string | null;
  archFocus: ArchFocusContext;
  selectedNodeId: string | null;
  hoveredNodeId: string | null;
  hoveredFileId: string | null;
  hoveredFunctionId?: string | null;
  blastPath?: BlastPathHover | null;
  hoveredEdgeId?: string | null;
  selectedEdgeId?: string | null;
  contextMenuEdgeIds?: Set<string> | null;
  activeRoleFilter: string | null;
  expandedModuleId?: string | null;
  expandedScrollWindow?: ExpandedScrollWindow | null;
  edgeAnimationMode?: EdgeAnimationMode;
  bundleOverflowEdges?: boolean;
}): RFEdge[] {
  const {
    edges,
    dataset,
    activeEntryPointId,
    archFocus,
    selectedNodeId,
    hoveredNodeId,
    hoveredFileId,
    hoveredFunctionId = null,
    blastPath = null,
    hoveredEdgeId = null,
    selectedEdgeId = null,
    contextMenuEdgeIds = null,
    activeRoleFilter,
    expandedModuleId = null,
    expandedScrollWindow = null,
    edgeAnimationMode = "auto",
    bundleOverflowEdges: enableOverflowBundling = true,
  } = params;

  const moduleMatchesRole = new Set<string>();
  if (activeRoleFilter !== null) {
    for (const mod of dataset.modules) {
      if (mod.files.some((f) => matchesRailFilter(f, activeRoleFilter))) {
        moduleMatchesRole.add(mod.node.id);
      }
    }
  }

  const endpointMatchesRole = (id: string | undefined): boolean => {
    if (!id || activeRoleFilter === null) return true;
    const node = dataset.allNodesById[id];
    if (!node) return false;
    if (node.kind === "file") return matchesRailFilter(node, activeRoleFilter);
    if (node.kind === "module") return moduleMatchesRole.has(node.id);
    return false;
  };

  const archNodeDirs = (
    nodeId: string | null,
    e: RFEdge,
    edgeData?: ArchEdgeData,
  ) => {
    if (!nodeId) return { inbound: false, outbound: false };
    const isFile = dataset.allNodesById[nodeId]?.kind === "file";
    return {
      outbound: isFile ? edgeData?.sourceHandleBase === nodeId : e.source === nodeId,
      inbound: isFile ? edgeData?.targetHandleBase === nodeId : e.target === nodeId,
    };
  };

  const hasContextMenu = contextMenuEdgeIds !== null && contextMenuEdgeIds.size >= 2;
  const anyEdgeFocus = hoveredEdgeId !== null || selectedEdgeId !== null || hasContextMenu;
  const pathEdgeIds =
    activeEntryPointId && blastPath
      ? computeFlowPathEdgeIds(edges, blastPath, dataset.allNodesById)
      : null;

  const computed: StyledEdgeEntry[] = edges.map((e) => {
    const edgeData = e.data as ArchEdgeData | undefined;
    const isCycle = Boolean(edgeData?.isCycle);
    const isHandles = e.label === "handles";
    const isHovered = hoveredEdgeId === e.id;
    const isSelected = selectedEdgeId === e.id;
    const labelText = typeof e.label === "string" ? e.label : undefined;
    const dimmedByEdge = hasContextMenu
      ? hoveredEdgeId !== null
        ? !isHovered
        : !contextMenuEdgeIds.has(e.id)
      : anyEdgeFocus && !isHovered && !isSelected;

    if (!activeEntryPointId) {
      const sel = archFocus.selectedFileId
        ? {
            outbound:
              edgeData?.sourceFile === archFocus.selectedFileId ||
              (edgeData?.sourceFiles?.includes(archFocus.selectedFileId) ?? false),
            inbound:
              edgeData?.targetFile === archFocus.selectedFileId ||
              (edgeData?.targetFiles?.includes(archFocus.selectedFileId) ?? false),
          }
        : archNodeDirs(archFocus.archSelectId, e, edgeData);

      const hov = hoveredFileId
        ? {
            outbound:
              edgeData?.sourceFile === hoveredFileId ||
              (edgeData?.sourceFiles?.includes(hoveredFileId) ?? false),
            inbound:
              edgeData?.targetFile === hoveredFileId ||
              (edgeData?.targetFiles?.includes(hoveredFileId) ?? false),
          }
        : archNodeDirs(hoveredNodeId, e, edgeData);

      const isInbound = sel.inbound || hov.inbound;
      const isOutbound = sel.outbound || hov.outbound;
      const touchesFocus = isInbound || isOutbound;
      const touchesSelection = sel.inbound || sel.outbound;
      const matchesRole =
        activeRoleFilter === null ||
        endpointMatchesRole(edgeData?.sourceHandleBase ?? e.source) ||
        endpointMatchesRole(edgeData?.targetHandleBase ?? e.target);

      const dimmedByFocus = !anyEdgeFocus && archFocus.hasSelection && !touchesSelection && !isCycle;
      const dimmedByRole =
        !anyEdgeFocus && !archFocus.hasSelection && activeRoleFilter !== null && !matchesRole && !isCycle;
      const isDimmed = dimmedByEdge || dimmedByFocus || dimmedByRole;
      const isActive = isCycle || touchesFocus || isHovered || isSelected;

      const anchored =
        expandedModuleId &&
        expandedScrollWindow &&
        expandedScrollWindow.moduleId === expandedModuleId
          ? applyScrollWindowHandles(e, expandedScrollWindow)
          : e;

      return {
        original: e,
        base: anchored,
        hidden: false as boolean | undefined,
        labelText,
        isFlowEdge: false,
        visual: {
          isInbound,
          isOutbound,
          isCycle,
          isHandles,
          isHovered,
          isSelected,
          isDimmed,
          isActive,
        },
        stroke:
          isInbound || isSelected || isHovered
            ? "#34d399"
            : isOutbound || isCycle
              ? "#f59e0b"
              : "#3f3f46",
        strokeWidth: isActive ? 2 : 1.5,
        opacity: isDimmed ? 0.25 : 1,
      };
    }

    if (pathEdgeIds && blastPath) {
      const onPath = pathEdgeIds.has(e.id);
      const isInbound = onPath && blastPath.direction === "upstream";
      const isOutbound = onPath && blastPath.direction === "downstream";
      const isDimmed = anyEdgeFocus ? dimmedByEdge : !onPath;
      const isActive = onPath || isHovered || isSelected;
      return {
        original: e,
        base: e,
        hidden: undefined as boolean | undefined,
        labelText,
        isFlowEdge: true,
        visual: { isInbound, isOutbound, isCycle, isHandles, isHovered, isSelected, isDimmed, isActive },
        stroke: isCycle || isOutbound ? "#f59e0b" : isInbound || isSelected || isHovered ? "#34d399" : "#3f3f46",
        strokeWidth: isActive ? 2 : 1.5,
        opacity: isDimmed ? 0.25 : 1,
      };
    }

    const flowOut = (id: string | null) =>
      id !== null && (e.source === id || e.sourceHandle === id);
    const flowIn = (id: string | null) =>
      id !== null && (e.target === id || e.targetHandle === id);
    const touchesSelected = flowOut(selectedNodeId) || flowIn(selectedNodeId);
    const isFlowHoverIn =
      hoveredFunctionId !== null
        ? e.targetHandle === hoveredFunctionId || e.target === hoveredFunctionId
        : flowIn(hoveredNodeId);
    const isFlowHoverOut =
      hoveredFunctionId !== null
        ? e.sourceHandle === hoveredFunctionId || e.source === hoveredFunctionId
        : flowOut(hoveredNodeId);
    const isInbound = isFlowHoverIn || flowIn(selectedNodeId);
    const isOutbound = isFlowHoverOut || flowOut(selectedNodeId);
    const touchesFlowFocus = touchesSelected || isFlowHoverIn || isFlowHoverOut;
    const flowMatchesRole =
      activeRoleFilter === null ||
      endpointMatchesRole(e.source) ||
      endpointMatchesRole(e.target);

    const isDimmed =
      dimmedByEdge ||
      (!anyEdgeFocus && activeRoleFilter !== null && !flowMatchesRole && !touchesSelected && !isCycle);
    const isActive = isCycle || touchesFlowFocus || isHovered || isSelected;

    return {
      original: e,
      base: e,
      hidden: undefined as boolean | undefined,
      labelText,
      isFlowEdge: true,
      visual: {
        isInbound,
        isOutbound,
        isCycle,
        isHandles,
        isHovered,
        isSelected,
        isDimmed,
        isActive,
      },
      stroke: isCycle
        ? "#f59e0b"
        : isFlowHoverIn || touchesSelected || isSelected || isHovered
          ? "#34d399"
          : isFlowHoverOut
            ? "#f59e0b"
            : "#3f3f46",
      strokeWidth: isActive ? 2 : 1.5,
      opacity: isDimmed ? 0.25 : 1,
    };
  });

  const { entries: finalEntries, bundled } =
    !activeEntryPointId && enableOverflowBundling
      ? bundleOverflowEdges(computed, hoveredEdgeId, selectedEdgeId)
      : { entries: computed, bundled: false };

  let activeCount = 0;
  for (const item of finalEntries) {
    if (item.visual.isActive) activeCount++;
  }

  const bulkAnimate = activeCount <= MAX_ANIMATED_EDGES;
  let changed = bundled;
  const next = finalEntries.map((item) => {
    const { isActive, isHovered, isSelected } = item.visual;
    const isAnimated =
      edgeAnimationMode === "off"
        ? false
        : edgeAnimationMode === "always"
          ? isActive
          : isActive && (bulkAnimate || isHovered || isSelected);
    const nextEdge = reuseEdgeIfUnchanged(item.original, item.base, {
      hidden: item.hidden,
      zIndex: isHovered || isSelected ? 40 : isActive ? 25 : 0,
      animated: isAnimated,
      className: isAnimated ? "tf-edge-animated" : undefined,
      label: item.labelText,
      isFlowEdge: item.isFlowEdge,
      visual: { ...item.visual, isAnimated },
      stroke: item.stroke,
      strokeWidth: item.strokeWidth,
      opacity: item.opacity,
    });
    if (nextEdge !== item.original) changed = true;
    return nextEdge;
  });
  return changed ? next : edges;
}
