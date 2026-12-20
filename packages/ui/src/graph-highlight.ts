import type { Edge as RFEdge } from "@xyflow/react";
import type { TraceFlowEdgeVisualState } from "./edges/index.js";
import type { ArchEdgeData } from "./arch-layout-helpers.js";
import { getFileIdForNode, getModuleIdForNode, projectFileEdges } from "./graph-queries.js";
import { matchesRailFilter } from "./rail-taxonomy.js";
import type { PrototypeDataset } from "./types.js";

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

function edgeVisualEqual(
  a: TraceFlowEdgeVisualState | undefined,
  b: TraceFlowEdgeVisualState,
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
    a.isActive === b.isActive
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
    visual: TraceFlowEdgeVisualState;
    stroke: string;
    strokeWidth: number;
    opacity: number;
  },
): RFEdge {
  const prevData = original.data as
    | { label?: string; isFlowEdge?: boolean; visual?: TraceFlowEdgeVisualState }
    | undefined;
  const prevStyle = original.style;
  if (
    base === original &&
    original.type === "traceflowEdge" &&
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
    type: "traceflowEdge",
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

export function styleEdgesForFocus(params: {
  edges: RFEdge[];
  dataset: PrototypeDataset;
  activeEntryPointId: string | null;
  archFocus: ArchFocusContext;
  selectedNodeId: string | null;
  hoveredNodeId: string | null;
  hoveredFileId: string | null;
  hoveredEdgeId?: string | null;
  selectedEdgeId?: string | null;
  contextMenuEdgeIds?: Set<string> | null;
  activeRoleFilter: string | null;
  expandedModuleId?: string | null;
  expandedScrollWindow?: ExpandedScrollWindow | null;
}): RFEdge[] {
  const {
    edges,
    dataset,
    activeEntryPointId,
    archFocus,
    selectedNodeId,
    hoveredNodeId,
    hoveredFileId,
    hoveredEdgeId = null,
    selectedEdgeId = null,
    contextMenuEdgeIds = null,
    activeRoleFilter,
    expandedModuleId = null,
    expandedScrollWindow = null,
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

  let changed = false;
  const next = edges.map((e) => {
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

      const visual: TraceFlowEdgeVisualState = {
        isInbound,
        isOutbound,
        isCycle,
        isHandles,
        isHovered,
        isSelected,
        isDimmed,
        isActive,
      };

      const nextEdge = reuseEdgeIfUnchanged(e, anchored, {
        hidden: false,
        zIndex: isHovered || isSelected ? 40 : isActive ? 25 : 0,
        animated: isActive,
        className: isActive ? "tf-edge-animated" : undefined,
        label: labelText,
        isFlowEdge: false,
        visual,
        stroke:
          isInbound || isSelected || isHovered
            ? "#34d399"
            : isOutbound || isCycle
              ? "#f59e0b"
              : "#3f3f46",
        strokeWidth: isActive ? 2 : 1.5,
        opacity: isDimmed ? 0.25 : 1,
      });
      if (nextEdge !== e) changed = true;
      return nextEdge;
    }

    const flowOut = (id: string | null) =>
      id !== null && (e.source === id || e.sourceHandle === id);
    const flowIn = (id: string | null) =>
      id !== null && (e.target === id || e.targetHandle === id);
    const touchesSelected = flowOut(selectedNodeId) || flowIn(selectedNodeId);
    const isFlowHoverIn = flowIn(hoveredNodeId);
    const isFlowHoverOut = flowOut(hoveredNodeId);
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

    const visual: TraceFlowEdgeVisualState = {
      isInbound,
      isOutbound,
      isCycle,
      isHandles,
      isHovered,
      isSelected,
      isDimmed,
      isActive,
    };

    const nextEdge = reuseEdgeIfUnchanged(e, e, {
      zIndex: isHovered || isSelected ? 40 : isActive ? 25 : 0,
      animated: isActive,
      className: isActive ? "tf-edge-animated" : undefined,
      label: labelText,
      isFlowEdge: true,
      visual,
      stroke: isCycle
        ? "#f59e0b"
        : isFlowHoverIn || touchesSelected || isSelected || isHovered
          ? "#34d399"
          : isFlowHoverOut
            ? "#f59e0b"
            : "#3f3f46",
      strokeWidth: isActive ? 2 : 1.5,
      opacity: isDimmed ? 0.25 : 1,
    });
    if (nextEdge !== e) changed = true;
    return nextEdge;
  });
  return changed ? next : edges;
}
