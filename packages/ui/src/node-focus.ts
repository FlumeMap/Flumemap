import type { FocusTone } from "@flumemap/core";
import type { Node as RFNode } from "@xyflow/react";
import {
  computeFocusNodeTargets,
  shallowToneRecordEqual,
} from "./focus-highlights.js";
import type { ArchFocusContext, ExpandedScrollWindow } from "./graph-highlight.js";
import { matchesRailFilter } from "./rail-taxonomy.js";
import {
  computeCoverageMatchTargets,
  type SummaryCoverageFilter,
} from "./summary-resolution.js";
import type { PrototypeDataset } from "./types.js";

export interface NodeFocusCallbacks {
  onSelectFile: (fileId: string) => void;
  onHoverFile: (fileId: string | null) => void;
  onHoverFunction?: (fnId: string | null) => void;
  onContextMenuFile?: (fileId: string, clientX: number, clientY: number) => void;
  onContextMenuFunction?: (fnId: string, clientX: number, clientY: number) => void;
  onCollapse: () => void;
  onScrollWindowChange: (window: ExpandedScrollWindow) => void;
}

const EMPTY_FOCUS_TONES: ReadonlyMap<string, FocusTone> = new Map();

/**
 * Returns whether a top-level node should dim under active Focus or a temporary
 * hover/click lens. Temporary lenses dim everything else, including active Focus targets.
 */
export function isNodeDimmedByFocus(params: {
  nodeId: string;
  hasActiveFocus: boolean;
  hasTemporaryLens: boolean;
  hoveredNodeId: string | null;
  hoveredFileId: string | null;
  hoveredFunctionId: string | null;
  selectedNodeId: string | null;
  isUndimmedByFocus: boolean;
  ownsLensChild?: boolean;
}): boolean {
  const {
    nodeId,
    hasActiveFocus,
    hasTemporaryLens,
    hoveredNodeId,
    hoveredFileId,
    hoveredFunctionId,
    selectedNodeId,
    isUndimmedByFocus,
    ownsLensChild = false,
  } = params;
  if (!hasActiveFocus) return false;
  if (!hasTemporaryLens) return !isUndimmedByFocus;
  if (hoveredFunctionId !== null) return hoveredFunctionId !== nodeId && !ownsLensChild;
  if (hoveredFileId !== null) return hoveredFileId !== nodeId && !ownsLensChild;
  if (hoveredNodeId !== null) return hoveredNodeId !== nodeId;
  return selectedNodeId !== nodeId && !ownsLensChild;
}

/**
 * Returns whether a File row inside a Module or Function row inside a File should
 * dim because Focus or a temporary row hover lens targets a sibling row.
 */
export function isRowDimmedByFocus(params: {
  rowId: string;
  hasRowFocusTone: boolean;
  containerHasFocusTone: boolean;
  hasContainerRowFocusTones: boolean;
  hasActiveFocus: boolean;
  hoveredRowId: string | null;
  hasHoveredRowInContainer: boolean;
}): boolean {
  const {
    rowId,
    hasRowFocusTone,
    containerHasFocusTone,
    hasContainerRowFocusTones,
    hasActiveFocus,
    hoveredRowId,
    hasHoveredRowInContainer,
  } = params;
  if (hasHoveredRowInContainer) return hoveredRowId !== rowId;
  if (hasContainerRowFocusTones || (hasActiveFocus && !containerHasFocusTone)) {
    return !hasRowFocusTone;
  }
  return false;
}

function stringSetsEqual(
  a: ReadonlySet<string> | undefined,
  b: ReadonlySet<string> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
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
  hoveredFunctionId?: string | null;
  activeRoleFilter: string | null;
  summaryCoverageFilter?: SummaryCoverageFilter;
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
    hoveredFunctionId = null,
    activeRoleFilter,
    summaryCoverageFilter = "all",
    archFocus,
    edgeEndpoints,
    edgeHighlightFileIds,
    focusTones = EMPTY_FOCUS_TONES,
    callbacks,
  } = params;

  const getParentId = (id: string | null): string | null =>
    id !== null ? (dataset.allNodesById[id]?.parentId ?? null) : null;

  const focusTargets = computeFocusNodeTargets(focusTones, dataset);
  const hasCoverageFilter = summaryCoverageFilter !== "all";
  const coverageTargets = computeCoverageMatchTargets({
    nodes: dataset.graph.nodes,
    entries: dataset.summaries?.entries ?? {},
    freshnessOverrides: dataset.summaryFreshness,
    summaryCoverageFilter,
    activeRoleFilter,
  });
  const lensNodeId = hoveredFunctionId ?? hoveredFileId ?? hoveredNodeId ?? selectedNodeId;
  const hasTemporaryLens = focusTargets.hasActiveFocus && lensNodeId !== null;
  const hoveredFileParentModuleId =
    hoveredFileId !== null && dataset.allNodesById[hoveredFileId]?.kind === "file"
      ? getParentId(hoveredFileId)
      : null;
  const hoveredFunctionParentFileId =
    hoveredFunctionId !== null && dataset.allNodesById[hoveredFunctionId]?.kind === "function"
      ? getParentId(hoveredFunctionId)
      : null;
  const selectedParentId = getParentId(selectedNodeId);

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
      const ownsLensChild =
        hoveredFunctionId !== null
          ? false
          : hoveredFileId !== null
            ? hoveredFileParentModuleId === n.id
            : hoveredNodeId === null &&
              (selectedParentId === n.id ||
                (archFocus.selectedFileId !== null &&
                  getParentId(archFocus.selectedFileId) === n.id));
      const dimmedByFocus = isNodeDimmedByFocus({
        nodeId: n.id,
        hasActiveFocus: focusTargets.hasActiveFocus,
        hasTemporaryLens,
        hoveredNodeId,
        hoveredFileId,
        hoveredFunctionId,
        selectedNodeId,
        isUndimmedByFocus: focusTargets.undimmedModuleIds.has(n.id),
        ownsLensChild,
      });
      const nextDimmedByCoverage =
        hasCoverageFilter &&
        (hoveredFileId !== null
          ? hoveredFileParentModuleId !== n.id
          : !coverageTargets.matchedModuleIds.has(n.id));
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
      const prevCoverageMatched = n.data.coverageMatchedFileIds as ReadonlySet<string> | undefined;
      const coverageMatchedUnchanged = stringSetsEqual(
        prevCoverageMatched,
        coverageTargets.matchedFileIds,
      );

      if (
        n.zIndex === nextZIndex &&
        n.data.isSelected === nextIsSelected &&
        n.data.isHovered === nextIsHovered &&
        n.data.isDimmed === nextIsDimmed &&
        n.data.dimmedByCoverage === nextDimmedByCoverage &&
        n.data.summaryCoverageFilter === summaryCoverageFilter &&
        coverageMatchedUnchanged &&
        n.data.selectedNodeId === nextSelectedNodeId &&
        n.data.hoveredFileId === hoveredFileId &&
        n.data.hasActiveFocus === focusTargets.hasActiveFocus &&
        n.data.focusTone === nextFocusTone &&
        focusFileTonesUnchanged &&
        edgeIdsUnchanged &&
        n.data.activeRoleFilter === activeRoleFilter &&
        n.data.onSelectFile === callbacks.onSelectFile &&
        n.data.onHoverFile === callbacks.onHoverFile &&
        n.data.onContextMenuFile === callbacks.onContextMenuFile &&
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
          dimmedByCoverage: nextDimmedByCoverage,
          summaryCoverageFilter,
          coverageMatchedFileIds: coverageMatchedUnchanged
            ? prevCoverageMatched
            : coverageTargets.matchedFileIds,
          selectedNodeId: nextSelectedNodeId,
          hoveredFileId,
          hasActiveFocus: focusTargets.hasActiveFocus,
          focusTone: nextFocusTone,
          focusFileTones: focusFileTonesUnchanged ? prevFocusFileTones : nextFocusFileTones,
          edgeHighlightFileIds: edgeIdsUnchanged ? prevEdgeIds : edgeHighlightFileIds,
          activeRoleFilter,
          onSelectFile: callbacks.onSelectFile,
          onHoverFile: callbacks.onHoverFile,
          onContextMenuFile: callbacks.onContextMenuFile,
          onCollapse: callbacks.onCollapse,
          onScrollWindowChange: callbacks.onScrollWindowChange,
        },
      };
    }
    if (n.type === "entryPointNode") {
      const nextIsSelected = selectedNodeId === n.id;
      const nextFocusTone: FocusTone | null = focusTones.get(n.id) ?? null;
      const nextIsDimmed = isNodeDimmedByFocus({
        nodeId: n.id,
        hasActiveFocus: focusTargets.hasActiveFocus,
        hasTemporaryLens,
        hoveredNodeId,
        hoveredFileId,
        hoveredFunctionId,
        selectedNodeId,
        isUndimmedByFocus: nextFocusTone !== null,
      });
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
      const ownsLensChild =
        hoveredFunctionId !== null
          ? hoveredFunctionParentFileId === n.id
          : hoveredFileId === null && hoveredNodeId === null && selectedParentId === n.id;
      const dimmedByFocus = isNodeDimmedByFocus({
        nodeId: n.id,
        hasActiveFocus: focusTargets.hasActiveFocus,
        hasTemporaryLens,
        hoveredNodeId,
        hoveredFileId,
        hoveredFunctionId,
        selectedNodeId,
        isUndimmedByFocus: focusTargets.undimmedFileIds.has(n.id),
        ownsLensChild,
      });
      const nextDimmedByCoverage =
        hasCoverageFilter &&
        (hoveredFileId !== null
          ? hoveredFileId !== n.id
          : !coverageTargets.matchedFileIds.has(n.id));
      const nextIsDimmed =
        isRoleDimmed ||
        dimmedByFocus ||
        (edgeEndpoints !== null && !edgeEndpoints.has(n.id));
      if (
        n.data.isSelected === nextIsSelected &&
        n.data.isDimmed === nextIsDimmed &&
        n.data.dimmedByCoverage === nextDimmedByCoverage &&
        n.data.focusTone === nextFocusTone &&
        n.data.hasActiveFocus === focusTargets.hasActiveFocus &&
        n.data.hoveredFunctionId === hoveredFunctionId &&
        fnTonesUnchanged &&
        n.data.selectedNodeId === selectedNodeId &&
        n.data.highlightedNodeId === highlightedNodeId &&
        n.data.onHoverFunction === callbacks.onHoverFunction &&
        n.data.onContextMenuFunction === callbacks.onContextMenuFunction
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
          dimmedByCoverage: nextDimmedByCoverage,
          focusTone: nextFocusTone,
          hasActiveFocus: focusTargets.hasActiveFocus,
          hoveredFunctionId,
          focusFunctionTones: fnTonesUnchanged
            ? prevFocusFunctionTones
            : nextFocusFunctionTones,
          selectedNodeId,
          highlightedNodeId,
          onHoverFunction: callbacks.onHoverFunction,
          onContextMenuFunction: callbacks.onContextMenuFunction,
        },
      };
    }
    if (n.type === "functionNode") {
      const nextIsSelected = selectedNodeId === n.id;
      const nextIsHighlighted = highlightedNodeId === n.id;
      const nextFocusTone: FocusTone | null = focusTones.get(n.id) ?? null;
      const nextIsDimmed = isNodeDimmedByFocus({
        nodeId: n.id,
        hasActiveFocus: focusTargets.hasActiveFocus,
        hasTemporaryLens,
        hoveredNodeId,
        hoveredFileId,
        hoveredFunctionId,
        selectedNodeId,
        isUndimmedByFocus: nextFocusTone !== null,
      });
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
