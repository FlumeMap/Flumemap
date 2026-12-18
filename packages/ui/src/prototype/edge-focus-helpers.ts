import type { Edge as RFEdge } from "@xyflow/react";
import { computeBidirectionalOffsets } from "./bidirectional-offset.js";

export interface EdgeContextMenuState {
  position: { x: number; y: number };
  edges: RFEdge[];
}

interface EdgeFileData {
  sourceFile?: string;
  targetFile?: string;
  sourceFiles?: string[];
  targetFiles?: string[];
  offset?: number;
}

/**
 * Applies or clears `edge.data.offset` using `computeBidirectionalOffsets`
 * so `A <-> B` and parallel edges separate cleanly when enabled.
 */
export function applyBidirectionalOffsets(
  edges: ReadonlyArray<RFEdge>,
  enabled: boolean,
): RFEdge[] {
  if (!enabled) {
    let changed = false;
    const next = edges.map((edge) => {
      const data = edge.data as EdgeFileData | undefined;
      if (!data || data.offset === undefined || data.offset === 0) {
        return edge;
      }
      changed = true;
      return {
        ...edge,
        data: {
          ...data,
          offset: 0,
        },
      };
    });
    return changed ? next : [...edges];
  }

  const offsets = computeBidirectionalOffsets(edges);
  return edges.map((edge) => {
    const nextOffset = offsets.get(edge.id) ?? 0;
    const data = (edge.data as EdgeFileData | undefined) ?? {};
    if (data.offset === nextOffset) {
      return edge;
    }
    return {
      ...edge,
      data: {
        ...data,
        offset: nextOffset,
      },
    };
  });
}

export interface EdgeFocusContext {
  edgeEndpoints: Set<string> | null;
  highlightFileIds: string[];
  contextMenuEdgeIds: Set<string> | null;
}

/**
 * Resolves connected node endpoints, highlighted file IDs, and candidate edge IDs
 * from the active edge hover/selection or open context menu.
 */
export function resolveEdgeFocusContext(
  edges: ReadonlyArray<RFEdge>,
  effectiveHoveredEdgeId: string | null,
  effectiveSelectedEdgeId: string | null,
  contextMenu: EdgeContextMenuState | null,
): EdgeFocusContext {
  const contextMenuEdgeIds =
    contextMenu && contextMenu.edges.length >= 2
      ? new Set(contextMenu.edges.map((e) => e.id))
      : null;

  const focusedEdgeId = contextMenuEdgeIds
    ? effectiveHoveredEdgeId
    : (effectiveHoveredEdgeId ?? effectiveSelectedEdgeId);

  if (focusedEdgeId) {
    const activeEdge = edges.find((e) => e.id === focusedEdgeId);
    const activeEdgeData = activeEdge?.data as EdgeFileData | undefined;
    return {
      edgeEndpoints: activeEdge ? new Set([activeEdge.source, activeEdge.target]) : null,
      highlightFileIds: activeEdgeData
        ? [activeEdgeData.sourceFile, activeEdgeData.targetFile].filter(
            (id): id is string => Boolean(id),
          )
        : [],
      contextMenuEdgeIds,
    };
  }

  if (contextMenuEdgeIds && contextMenu) {
    const endpoints = new Set<string>();
    for (const edge of contextMenu.edges) {
      endpoints.add(edge.source);
      endpoints.add(edge.target);
    }
    return {
      edgeEndpoints: endpoints,
      highlightFileIds: [],
      contextMenuEdgeIds,
    };
  }

  return {
    edgeEndpoints: null,
    highlightFileIds: [],
    contextMenuEdgeIds: null,
  };
}
