import type { Node as RFNode } from "@xyflow/react";
import type { ArchFocusContext, ExpandedScrollWindow } from "./graph-highlight.js";
import { matchesRailFilter } from "./rail-taxonomy.js";
import type { PrototypeDataset } from "./types.js";

export interface NodeFocusCallbacks {
  onSelectFile: (fileId: string) => void;
  onHoverFile: (fileId: string | null) => void;
  onHoverFunction?: (fnId: string | null) => void;
  onCollapse: () => void;
  onScrollWindowChange: (window: ExpandedScrollWindow) => void;
}

/** Updates node focus/hover/role fields in-place, returning `nodes` unchanged when nothing differs. */
export function updateNodesForFocus(params: {
  nodes: RFNode[];
  dataset: PrototypeDataset;
  activeModuleId: string | null;
  expandedModuleId: string | null;
  selectedNodeId: string | null;
  highlightedNodeId: string | null;
  hoveredNodeId: string | null;
  hoveredFileId: string | null;
  activeRoleFilter: string | null;
  archFocus: ArchFocusContext;
  edgeEndpoints: Set<string> | null;
  edgeHighlightFileIds: string[];
  callbacks: NodeFocusCallbacks;
}): RFNode[] {
  const {
    nodes,
    dataset,
    activeModuleId,
    expandedModuleId,
    selectedNodeId,
    highlightedNodeId,
    hoveredNodeId,
    hoveredFileId,
    activeRoleFilter,
    archFocus,
    edgeEndpoints,
    edgeHighlightFileIds,
    callbacks,
  } = params;

  let changed = false;
  const next = nodes.map((n) => {
    if (n.type === "moduleNode") {
      const dimmedByEdge = edgeEndpoints !== null && !edgeEndpoints.has(n.id);
      const nextZIndex = n.id === expandedModuleId ? 20 : 10;
      const nextIsSelected = activeModuleId === n.id || selectedNodeId === n.id;
      const nextIsHovered = hoveredNodeId === n.id && hoveredFileId === null;
      const nextIsDimmed =
        dimmedByEdge ||
        (archFocus.hasModuleDimming && !archFocus.connectedModules.has(n.id));
      // Pass the resolved file id so fn: selections still highlight and scroll their file row.
      const nextSelectedNodeId = archFocus.selectedFileId ?? selectedNodeId;
      const prevEdgeIds = n.data.edgeHighlightFileIds as string[] | undefined;
      const edgeIdsUnchanged =
        prevEdgeIds === edgeHighlightFileIds ||
        (prevEdgeIds !== undefined &&
          prevEdgeIds.length === edgeHighlightFileIds.length &&
          prevEdgeIds.every((id, idx) => id === edgeHighlightFileIds[idx]));

      if (
        n.zIndex === nextZIndex &&
        n.data.isSelected === nextIsSelected &&
        n.data.isHovered === nextIsHovered &&
        n.data.isDimmed === nextIsDimmed &&
        n.data.selectedNodeId === nextSelectedNodeId &&
        n.data.hoveredFileId === hoveredFileId &&
        edgeIdsUnchanged &&
        n.data.activeRoleFilter === activeRoleFilter &&
        n.data.onSelectFile === callbacks.onSelectFile &&
        n.data.onHoverFile === callbacks.onHoverFile &&
        n.data.onCollapse === callbacks.onCollapse &&
        n.data.onScrollWindowChange === callbacks.onScrollWindowChange
      ) {
        return n;
      }
      changed = true;
      return {
        ...n,
        zIndex: nextZIndex,
        data: {
          ...n.data,
          isSelected: nextIsSelected,
          isHovered: nextIsHovered,
          isDimmed: nextIsDimmed,
          selectedNodeId: nextSelectedNodeId,
          hoveredFileId,
          edgeHighlightFileIds: edgeIdsUnchanged ? prevEdgeIds : edgeHighlightFileIds,
          activeRoleFilter,
          onSelectFile: callbacks.onSelectFile,
          onHoverFile: callbacks.onHoverFile,
          onCollapse: callbacks.onCollapse,
          onScrollWindowChange: callbacks.onScrollWindowChange,
        },
      };
    }
    if (n.type === "entryPointNode") {
      const nextIsSelected = selectedNodeId === n.id;
      if (n.data.isSelected === nextIsSelected) return n;
      changed = true;
      return { ...n, data: { ...n.data, isSelected: nextIsSelected } };
    }
    if (n.type === "fileContainerNode") {
      const fileNode = dataset.allNodesById[n.id];
      const isRoleDimmed =
        activeRoleFilter !== null &&
        fileNode?.kind === "file" &&
        !matchesRailFilter(fileNode, activeRoleFilter);
      const nextIsSelected = selectedNodeId === n.id;
      const nextIsDimmed = isRoleDimmed || (edgeEndpoints !== null && !edgeEndpoints.has(n.id));
      if (
        n.data.isSelected === nextIsSelected &&
        n.data.isDimmed === nextIsDimmed &&
        n.data.selectedNodeId === selectedNodeId &&
        n.data.highlightedNodeId === highlightedNodeId &&
        n.data.onHoverFunction === callbacks.onHoverFunction
      ) {
        return n;
      }
      changed = true;
      return {
        ...n,
        data: {
          ...n.data,
          isSelected: nextIsSelected,
          isDimmed: nextIsDimmed,
          selectedNodeId,
          highlightedNodeId,
          onHoverFunction: callbacks.onHoverFunction,
        },
      };
    }
    if (n.type === "functionNode") {
      const nextIsSelected = selectedNodeId === n.id;
      const nextIsHighlighted = highlightedNodeId === n.id;
      if (
        n.data.isSelected === nextIsSelected &&
        n.data.isHighlighted === nextIsHighlighted
      ) {
        return n;
      }
      changed = true;
      return {
        ...n,
        data: {
          ...n.data,
          isSelected: nextIsSelected,
          isHighlighted: nextIsHighlighted,
        },
      };
    }
    return n;
  });
  return changed ? next : nodes;
}
