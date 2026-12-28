import type { FocusTone } from "@flumemap/core";
import type { Node as RFNode } from "@xyflow/react";
import {
  computeFocusNodeTargets,
  shallowToneRecordEqual,
} from "./focus-highlights.js";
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

const EMPTY_FOCUS_TONES: ReadonlyMap<string, FocusTone> = new Map();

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
  focusTones?: ReadonlyMap<string, FocusTone>;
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
    focusTones = EMPTY_FOCUS_TONES,
    callbacks,
  } = params;

  const focusTargets = computeFocusNodeTargets(focusTones, dataset);
  const lensNodeId = hoveredNodeId ?? hoveredFileId ?? selectedNodeId;
  const hasTemporaryLens = focusTargets.hasActiveFocus && lensNodeId !== null;
  const hoveredFileParentModuleId =
    hoveredFileId !== null
      ? dataset.allNodesById[hoveredFileId]?.kind === "file"
        ? dataset.allNodesById[hoveredFileId]?.parentId ?? null
        : null
      : null;

  let changed = false;
  const next = nodes.map((n) => {
    if (n.type === "moduleNode") {
      const dimmedByEdge = edgeEndpoints !== null && !edgeEndpoints.has(n.id);
      const nextZIndex = n.id === expandedModuleId ? 20 : 10;
      const nextIsSelected = activeModuleId === n.id || selectedNodeId === n.id;
      const nextIsHovered = hoveredNodeId === n.id && hoveredFileId === null;
      const nextFocusTone: FocusTone | null = focusTargets.focusedModuleIds.has(n.id)
        ? (focusTones.get(n.id) ?? null)
        : null;
      const nextFocusFileTones = focusTargets.fileTonesByModule.get(n.id);
      const dimmedByFocus =
        focusTargets.hasActiveFocus &&
        (hasTemporaryLens
          ? hoveredFileId !== null
            ? hoveredFileParentModuleId !== n.id
            : hoveredNodeId !== null
              ? hoveredNodeId !== n.id
              : !archFocus.connectedModules.has(n.id) && selectedNodeId !== n.id
          : !focusTargets.undimmedModuleIds.has(n.id));
      const nextIsDimmed =
        dimmedByEdge ||
        dimmedByFocus ||
        (!hasTemporaryLens &&
          archFocus.hasModuleDimming &&
          !archFocus.connectedModules.has(n.id));
      // Pass the resolved file id so fn: selections still highlight and scroll their file row.
      const nextSelectedNodeId = archFocus.selectedFileId ?? selectedNodeId;
      const prevEdgeIds = n.data.edgeHighlightFileIds as string[] | undefined;
      const edgeIdsUnchanged =
        prevEdgeIds === edgeHighlightFileIds ||
        (prevEdgeIds !== undefined &&
          prevEdgeIds.length === edgeHighlightFileIds.length &&
          prevEdgeIds.every((id, idx) => id === edgeHighlightFileIds[idx]));
      const prevFocusFileTones = n.data.focusFileTones as Record<string, FocusTone> | undefined;
      const focusFileTonesUnchanged = shallowToneRecordEqual(prevFocusFileTones, nextFocusFileTones);

      if (
        n.zIndex === nextZIndex &&
        n.data.isSelected === nextIsSelected &&
        n.data.isHovered === nextIsHovered &&
        n.data.isDimmed === nextIsDimmed &&
        n.data.selectedNodeId === nextSelectedNodeId &&
        n.data.hoveredFileId === hoveredFileId &&
        n.data.focusTone === nextFocusTone &&
        focusFileTonesUnchanged &&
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
          focusTone: nextFocusTone,
          focusFileTones: focusFileTonesUnchanged ? prevFocusFileTones : nextFocusFileTones,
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
      const nextFocusTone: FocusTone | null = focusTones.get(n.id) ?? null;
      const nextIsDimmed =
        focusTargets.hasActiveFocus &&
        (hasTemporaryLens
          ? hoveredNodeId !== null
            ? hoveredNodeId !== n.id
            : selectedNodeId !== n.id
          : nextFocusTone === null);
      if (
        n.data.isSelected === nextIsSelected &&
        n.data.focusTone === nextFocusTone &&
        n.data.isDimmed === nextIsDimmed
      ) {
        return n;
      }
      changed = true;
      return {
        ...n,
        data: {
          ...n.data,
          isSelected: nextIsSelected,
          focusTone: nextFocusTone,
          isDimmed: nextIsDimmed,
        },
      };
    }
    if (n.type === "fileContainerNode") {
      const fileNode = dataset.allNodesById[n.id];
      const isRoleDimmed =
        activeRoleFilter !== null &&
        fileNode?.kind === "file" &&
        !matchesRailFilter(fileNode, activeRoleFilter);
      const nextIsSelected = selectedNodeId === n.id;
      const nextFocusTone: FocusTone | null = focusTones.get(n.id) ?? null;
      const nextFocusFunctionTones = focusTargets.functionTonesByFile.get(n.id);
      const prevFocusFunctionTones = n.data.focusFunctionTones as
        | Record<string, FocusTone>
        | undefined;
      const fnTonesUnchanged = shallowToneRecordEqual(
        prevFocusFunctionTones,
        nextFocusFunctionTones,
      );
      const dimmedByFocus =
        focusTargets.hasActiveFocus &&
        (hasTemporaryLens
          ? hoveredNodeId !== null
            ? hoveredNodeId !== n.id
            : selectedNodeId !== n.id
          : !focusTargets.undimmedFileIds.has(n.id));
      const nextIsDimmed =
        isRoleDimmed ||
        dimmedByFocus ||
        (edgeEndpoints !== null && !edgeEndpoints.has(n.id));
      if (
        n.data.isSelected === nextIsSelected &&
        n.data.isDimmed === nextIsDimmed &&
        n.data.focusTone === nextFocusTone &&
        fnTonesUnchanged &&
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
          focusTone: nextFocusTone,
          focusFunctionTones: fnTonesUnchanged
            ? prevFocusFunctionTones
            : nextFocusFunctionTones,
          selectedNodeId,
          highlightedNodeId,
          onHoverFunction: callbacks.onHoverFunction,
        },
      };
    }
    if (n.type === "functionNode") {
      const nextIsSelected = selectedNodeId === n.id;
      const nextIsHighlighted = highlightedNodeId === n.id;
      const nextFocusTone: FocusTone | null = focusTones.get(n.id) ?? null;
      const nextIsDimmed =
        focusTargets.hasActiveFocus &&
        (hasTemporaryLens
          ? hoveredNodeId !== null
            ? hoveredNodeId !== n.id
            : selectedNodeId !== n.id
          : nextFocusTone === null);
      if (
        n.data.isSelected === nextIsSelected &&
        n.data.isHighlighted === nextIsHighlighted &&
        n.data.focusTone === nextFocusTone &&
        n.data.isDimmed === nextIsDimmed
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
          focusTone: nextFocusTone,
          isDimmed: nextIsDimmed,
        },
      };
    }
    return n;
  });
  return changed ? next : nodes;
}
