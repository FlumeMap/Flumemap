import { useCallback, useState, type MouseEvent, type RefObject } from "react";
import type { Viewport } from "@xyflow/react";
import type { ResolvedEdgeGeometry } from "./edge-geometry.js";
import { findEdgesNearPoint } from "./edge-hit-test.js";
import type { EdgeContextMenuState } from "./edge-focus-helpers.js";

interface UseEdgeInteractionParams {
  edgeGeometriesRef: RefObject<ResolvedEdgeGeometry[]>;
  containerRef: RefObject<HTMLDivElement | null>;
  getViewport: () => Viewport;
}

/**
 * Encapsulates right-click edge hit-testing (48px radius, pure coordinate math),
 * selection state, and overlapping-edge context menu state for `GraphCanvas`.
 */
export function useEdgeInteraction({
  edgeGeometriesRef,
  containerRef,
  getViewport,
}: UseEdgeInteractionParams) {
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<EdgeContextMenuState | null>(null);

  const resetEdgeInteraction = useCallback(() => {
    setHoveredEdgeId(null);
    setSelectedEdgeId(null);
    setContextMenu(null);
  }, []);

  const clearSelectedEdge = useCallback(() => {
    setSelectedEdgeId(null);
    setContextMenu(null);
  }, []);

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
    setHoveredEdgeId(null);
  }, []);

  const handleCanvasContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target;
      if (target instanceof Element) {
        const closestNode = target.closest(".react-flow__node");
        if (
          target.closest(".react-flow__controls") ||
          (closestNode && !closestNode.classList.contains("react-flow__node-folderFrameNode"))
        ) {
          return;
        }
      }
      event.preventDefault();
      const rect = containerRef.current?.getBoundingClientRect();
      const origin = rect ? { x: rect.left, y: rect.top } : { x: 0, y: 0 };
      const { edges, isAmbiguous } = findEdgesNearPoint(
        event.clientX,
        event.clientY,
        edgeGeometriesRef.current,
        undefined,
        getViewport(),
        origin,
      );
      if (edges.length === 0) {
        setContextMenu(null);
        return;
      }
      if (!isAmbiguous) {
        setSelectedEdgeId(edges[0]!.id);
        setContextMenu(null);
        setHoveredEdgeId(null);
      } else {
        setHoveredEdgeId(null);
        setContextMenu({
          position: { x: event.clientX, y: event.clientY },
          edges,
        });
      }
    },
    [edgeGeometriesRef, containerRef, getViewport],
  );

  return {
    hoveredEdgeId,
    setHoveredEdgeId,
    selectedEdgeId,
    setSelectedEdgeId,
    contextMenu,
    resetEdgeInteraction,
    clearSelectedEdge,
    closeContextMenu,
    handleCanvasContextMenu,
  };
}
