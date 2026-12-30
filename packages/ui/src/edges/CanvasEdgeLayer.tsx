import { useCallback, useEffect, useRef, type RefObject } from "react";
import {
  useReactFlowStoreApi,
  type Edge as RFEdge,
  type InternalNode,
} from "@xyflow/react";
import {
  computeArrowHeadPoints,
  computeCanvasSize,
  resolveEdgeGeometries,
  resolveEdgeVisualStyle,
  type CanvasSize,
  type EdgeViewport,
  type ResolvedEdgeGeometry,
} from "./edge-geometry.js";
import type { FlumeMapEdgeData } from "./FlumeMapEdge.js";

const DASH_PATTERN: readonly [number, number] = [4, 6];
const DASH_CYCLE_PX = 20;
const DASH_PERIOD_MS = 1100;
const LABEL_FONT = '500 11px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace';
const ARROW_SIZE = 7;

export interface CanvasEdgeLayerProps {
  edges: ReadonlyArray<RFEdge>;
  containerRef: RefObject<HTMLDivElement | null>;
  edgeGeometriesRef: RefObject<ResolvedEdgeGeometry[]>;
  isMovingRef?: RefObject<boolean>;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawEdgeItem(
  ctx: CanvasRenderingContext2D,
  item: ResolvedEdgeGeometry,
  dashOffset: number,
  showLabels: boolean,
): void {
  const style = resolveEdgeVisualStyle(item.edge);
  const { p0, p1, p2, p3 } = item.bezier;

  ctx.save();
  ctx.globalAlpha = style.opacity;
  ctx.strokeStyle = style.color;
  ctx.lineWidth = style.strokeWidth;
  ctx.lineCap = style.isAnimated ? "round" : "butt";

  if (style.glowColor) {
    ctx.shadowColor = style.glowColor;
    ctx.shadowBlur = 8;
  }

  if (style.isAnimated) {
    ctx.setLineDash([DASH_PATTERN[0], DASH_PATTERN[1]]);
    ctx.lineDashOffset = -dashOffset;
  }

  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
  ctx.stroke();

  if (style.isAnimated) {
    ctx.setLineDash([]);
  }

  const arrow = computeArrowHeadPoints(item.bezier, ARROW_SIZE);
  if (arrow) {
    ctx.fillStyle = style.color;
    ctx.beginPath();
    ctx.moveTo(arrow.tip.x, arrow.tip.y);
    ctx.lineTo(arrow.left.x, arrow.left.y);
    ctx.lineTo(arrow.notch.x, arrow.notch.y);
    ctx.lineTo(arrow.right.x, arrow.right.y);
    ctx.closePath();
    ctx.fill();
  }

  if (showLabels) {
    const edgeData = item.edge.data as FlumeMapEdgeData | undefined;
    const label = edgeData?.label;
    if (label) {
      ctx.shadowBlur = 0;
      ctx.font = LABEL_FONT;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const textWidth = ctx.measureText(label).width;
      const pillW = textWidth + 12;
      const pillH = 18;
      const pillX = item.labelX - pillW * 0.5;
      const pillY = item.labelY - pillH * 0.5;

      drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
      if (style.isHoveredOrSelected) {
        ctx.fillStyle = style.isAmber ? "#14110b" : "#0b1114";
        ctx.strokeStyle = style.isAmber
          ? "rgba(251, 191, 36, 0.5)"
          : "rgba(34, 211, 238, 0.5)";
      } else {
        ctx.fillStyle = "#0b0d11";
        ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
      }
      ctx.lineWidth = 1;
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = style.isHoveredOrSelected
        ? style.isAmber
          ? "#fcd34d"
          : "#67e8f9"
        : "#a1a1aa";
      ctx.fillText(label, item.labelX, item.labelY + 0.5);
    }
  }

  ctx.restore();
}

/**
 * Single always-on DPR-scaled `<canvas>` edge layer aligned to React Flow's
 * viewport transform. Draws paths, arrowheads, hover/selection glow, dimming,
 * animated dashes, and edge labels without creating per-edge SVG `<path>` nodes.
 */
export function CanvasEdgeLayer({
  edges,
  containerRef,
  edgeGeometriesRef,
  isMovingRef,
}: CanvasEdgeLayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const storeApi = useReactFlowStoreApi();
  const edgesRef = useRef(edges);
  edgesRef.current = edges;
  const sizeRef = useRef<CanvasSize>({
    cssWidth: 0,
    cssHeight: 0,
    dpr: 1,
    width: 0,
    height: 0,
  });
  const viewportRef = useRef<EdgeViewport>({ x: 0, y: 0, zoom: 1 });
  const dashPhaseRef = useRef(0);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const { cssWidth, cssHeight, dpr, width, height } = sizeRef.current;
    if (width === 0 || height === 0) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const geometries = edgeGeometriesRef.current;
    const vp = viewportRef.current;
    const showLabels = containerRef.current?.dataset.lod !== "low";

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    if (geometries.length === 0) return;

    ctx.save();
    ctx.translate(vp.x, vp.y);
    ctx.scale(vp.zoom, vp.zoom);

    const highlighted: ResolvedEdgeGeometry[] = [];
    for (const item of geometries) {
      const style = resolveEdgeVisualStyle(item.edge);
      if (style.isHighlighted) {
        highlighted.push(item);
      } else {
        drawEdgeItem(ctx, item, dashPhaseRef.current, showLabels);
      }
    }
    for (const item of highlighted) {
      drawEdgeItem(ctx, item, dashPhaseRef.current, showLabels);
    }

    ctx.restore();
  }, [containerRef, edgeGeometriesRef]);

  const syncCanvasSize = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const rect = container.getBoundingClientRect();
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio : 1;
    const next = computeCanvasSize(rect.width, rect.height, dpr);
    const prev = sizeRef.current;
    if (
      next.width === prev.width &&
      next.height === prev.height &&
      next.dpr === prev.dpr
    ) {
      return;
    }

    sizeRef.current = next;
    canvas.width = next.width;
    canvas.height = next.height;
    paint();
  }, [containerRef, paint]);

  // Seed and subscribe directly to viewportStore so pan/zoom stay synced even when
  // another component (e.g. ZoomLodController) registers useOnViewportChange, which
  // occupies a single callback slot in @xyflow/react v13 optionsStore.
  useEffect(() => {
    const syncViewport = (transform: readonly [number, number, number]) => {
      viewportRef.current = { x: transform[0], y: transform[1], zoom: transform[2] };
      paint();
    };
    syncViewport(storeApi.viewportStore.getState().transform);
    return storeApi.viewportStore.subscribe((state, prevState) => {
      if (state.transform !== prevState.transform) {
        syncViewport(state.transform);
      }
    });
  }, [storeApi, paint]);

  // Track container resize and HiDPI monitor switches (DPR changes).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    syncCanvasSize();

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => syncCanvasSize())
        : null;
    observer?.observe(container);

    let mq: MediaQueryList | null = null;
    const onDprChange = () => {
      syncCanvasSize();
      listenDpr();
    };
    const listenDpr = () => {
      mq?.removeEventListener("change", onDprChange);
      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        mq.addEventListener("change", onDprChange);
      }
    };
    listenDpr();

    return () => {
      observer?.disconnect();
      mq?.removeEventListener("change", onDprChange);
    };
  }, [containerRef, syncCanvasSize]);

  // Recompute edge geometries imperatively when nodes drag, resize, or re-measure.
  useEffect(() => {
    const recompute = (lookup: ReadonlyMap<string, InternalNode>) => {
      edgeGeometriesRef.current = resolveEdgeGeometries(edgesRef.current, lookup);
      paint();
    };
    recompute(storeApi.nodesStore.getState().nodeLookup);
    return storeApi.nodesStore.subscribe((state, prevState) => {
      if (
        state.nodes !== prevState.nodes ||
        state.nodeLookup !== prevState.nodeLookup
      ) {
        recompute(state.nodeLookup);
      }
    });
  }, [storeApi, edgeGeometriesRef, paint]);

  // Recompute edge geometries when the edges prop itself updates.
  useEffect(() => {
    edgeGeometriesRef.current = resolveEdgeGeometries(
      edges,
      storeApi.nodesStore.getState().nodeLookup,
    );
    paint();
  }, [edges, storeApi, edgeGeometriesRef, paint]);

  // Single shared RAF loop for animated dashes; pauses while panning/dragging.
  useEffect(() => {
    const hasAnimated = edges.some((e) => resolveEdgeVisualStyle(e).isAnimated);
    if (!hasAnimated) {
      dashPhaseRef.current = 0;
      paint();
      return;
    }

    if (sizeRef.current.width > 0 && sizeRef.current.height > 0 && !canvasRef.current?.getContext("2d")) {
      return;
    }

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReducedMotion) {
      return;
    }

    let rafId = 0;
    let lastTime = performance.now();
    const tick = (now: number) => {
      const dt = now - lastTime;
      lastTime = now;
      if (!isMovingRef?.current) {
        dashPhaseRef.current =
          (dashPhaseRef.current + (dt / DASH_PERIOD_MS) * DASH_CYCLE_PX) %
          DASH_CYCLE_PX;
        paint();
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(rafId);
  }, [edges, isMovingRef, paint]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="flumemap-edge-canvas"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[1] h-full w-full"
    />
  );
}
