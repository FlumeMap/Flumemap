import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useOnViewportChange, useReactFlow, type Viewport } from "@xyflow/react";

export type ZoomLodLevel = "full" | "low";

export const LOD_ZOOM_ENTER_LOW = 0.52;
export const LOD_ZOOM_EXIT_LOW = 0.58;

/** Compute the next LOD level using hysteresis so wheel jitter near the threshold never flickers. */
export function nextZoomLod(current: ZoomLodLevel, zoom: number): ZoomLodLevel {
  if (current === "low") {
    return zoom > LOD_ZOOM_EXIT_LOW ? "full" : "low";
  }
  return zoom < LOD_ZOOM_ENTER_LOW ? "low" : "full";
}

interface ZoomLodControllerProps {
  containerRef: RefObject<HTMLDivElement | null>;
  enabled?: boolean;
}

/** Updates `data-lod` on the canvas container directly from viewport events without React re-renders. */
export function ZoomLodController({ containerRef, enabled = true }: ZoomLodControllerProps) {
  const { getViewport } = useReactFlow();
  const lodRef = useRef<ZoomLodLevel>("full");

  const applyZoom = useCallback(
    (zoom: number) => {
      if (!enabled) return;
      const next = nextZoomLod(lodRef.current, zoom);
      if (next === lodRef.current) return;
      lodRef.current = next;
      const el = containerRef.current;
      if (!el) return;
      if (next === "low") {
        el.dataset.lod = "low";
      } else {
        delete el.dataset.lod;
      }
    },
    [containerRef, enabled],
  );

  const handleViewportChange = useCallback(
    (viewport: Viewport) => {
      if (!enabled) return;
      applyZoom(viewport.zoom);
    },
    [applyZoom, enabled],
  );

  useOnViewportChange({ onChange: handleViewportChange });

  useEffect(() => {
    const el = containerRef.current;
    if (!enabled) {
      lodRef.current = "full";
      if (el) delete el.dataset.lod;
      return;
    }
    applyZoom(getViewport().zoom);
    return () => {
      if (el) delete el.dataset.lod;
    };
  }, [containerRef, enabled, applyZoom, getViewport]);

  return null;
}
