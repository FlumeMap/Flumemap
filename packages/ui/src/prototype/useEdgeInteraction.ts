import { useCallback, useState, type MouseEvent } from "react";
import type { Edge as RFEdge } from "@xyflow/react";
import { findEdgesNearPoint } from "./edge-hit-test.js";
import type { EdgeContextMenuState } from "./edge-focus-helpers.js";

interface UseEdgeInteractionParams {
  edgesRef: React.RefObject<RFEdge[]>;
}

/**
 * Encapsulates right-click edge hit-testing (48px radius), selection state,
 * and overlapping-edge context menu state for `GraphCanvas`.
 */
export function useEdgeInteraction({ edgesRef }: UseEdgeInteractionParams) {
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
      if (
        target instanceof Element &&
        target.closest(".react-flow__node, .react-flow__controls")
      ) {
        return;
      }
      event.preventDefault();
      const { edges, isAmbiguous } = findEdgesNearPoint(
        event.clientX,
        event.clientY,
        edgesRef.current,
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
    [edgesRef],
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
