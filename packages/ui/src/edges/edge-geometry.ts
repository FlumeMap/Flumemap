import {
  Position,
  type Edge,
  type HandleBounds,
  type InternalNode,
} from "@xyflow/react";
import type { FlumeMapEdgeData } from "./FlumeMapEdge.js";

export interface Point {
  x: number;
  y: number;
}

export interface CubicBezier {
  p0: Point;
  p1: Point;
  p2: Point;
  p3: Point;
}

export interface EdgeViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface CanvasSize {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  width: number;
  height: number;
}

export interface ArrowHeadPoints {
  tip: Point;
  left: Point;
  notch: Point;
  right: Point;
}

export interface ResolvedHandlePoint {
  x: number;
  y: number;
  position: Position;
}

export interface ResolvedEdgeGeometry {
  edge: Edge;
  bezier: CubicBezier;
  labelX: number;
  labelY: number;
}

export interface EdgeVisualStyle {
  color: string;
  glowColor: string | null;
  strokeWidth: number;
  opacity: number;
  isHighlighted: boolean;
  isAnimated: boolean;
  isDimmed: boolean;
  isReverseUnfocused: boolean;
  isHoveredOrSelected: boolean;
  isAmber: boolean;
}

export const IDENTITY_VIEWPORT: EdgeViewport = { x: 0, y: 0, zoom: 1 };
export const ZERO_POINT: Point = { x: 0, y: 0 };

const EDGE_COLORS = {
  handles: "#fb7185",
  amber: "#f59e0b",
  cyan: "#22d3ee",
  default: "rgba(255,255,255,0.16)",
} as const;

/**
 * Computes integer `<canvas>` backing-store dimensions scaled by `devicePixelRatio`
 * so lines and arrowheads stay sharp on HiDPI displays (`dpr >= 2`).
 */
export function computeCanvasSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
): CanvasSize {
  const safeCssWidth = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 0;
  const safeCssHeight = Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : 0;
  const dpr =
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  return {
    cssWidth: safeCssWidth,
    cssHeight: safeCssHeight,
    dpr,
    width: Math.round(safeCssWidth * dpr),
    height: Math.round(safeCssHeight * dpr),
  };
}

/** Transforms a world-space point to screen-space (optionally shifted by container `origin`). */
export function worldToScreen(
  pt: Point,
  viewport: EdgeViewport,
  origin: Point = ZERO_POINT,
): Point {
  return {
    x: origin.x + pt.x * viewport.zoom + viewport.x,
    y: origin.y + pt.y * viewport.zoom + viewport.y,
  };
}

/** Transforms a screen-space point back to world-space coordinates. */
export function screenToWorld(
  pt: Point,
  viewport: EdgeViewport,
  origin: Point = ZERO_POINT,
): Point {
  const zoom = viewport.zoom === 0 ? 1 : viewport.zoom;
  return {
    x: (pt.x - origin.x - viewport.x) / zoom,
    y: (pt.y - origin.y - viewport.y) / zoom,
  };
}

function isHorizontalPosition(
  position: Position,
): position is Position.Left | Position.Right {
  return position === Position.Left || position === Position.Right;
}

function horizontalDirection(position: Position.Left | Position.Right): number {
  return position === Position.Right ? 1 : -1;
}

function controlOffsetForDistance(distance: number, curvature: number): number {
  if (distance >= 0) {
    return 0.5 * distance;
  }
  return curvature * 25 * Math.sqrt(-distance);
}

function verticalOrMixedControlPoint(
  position: Position,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  curvature: number,
): Point {
  switch (position) {
    case Position.Left:
      return { x: x1 - controlOffsetForDistance(x1 - x2, curvature), y: y1 };
    case Position.Right:
      return { x: x1 + controlOffsetForDistance(x2 - x1, curvature), y: y1 };
    case Position.Top:
      return { x: x1, y: y1 - controlOffsetForDistance(y1 - y2, curvature) };
    case Position.Bottom:
      return { x: x1, y: y1 + controlOffsetForDistance(y2 - y1, curvature) };
  }
}

export interface OffsetCubicBezierParams {
  sourceX: number;
  sourceY: number;
  sourcePosition?: Position;
  targetX: number;
  targetY: number;
  targetPosition?: Position;
  curvature?: number;
  offset?: number;
}

/**
 * Computes world-space cubic Bezier control points and label midpoint matching
 * {@link getOffsetBezierPath}, keeping both endpoints anchored at the handles.
 */
export function computeOffsetCubicBezier({
  sourceX,
  sourceY,
  sourcePosition = Position.Bottom,
  targetX,
  targetY,
  targetPosition = Position.Top,
  curvature = 0.32,
  offset = 0,
}: OffsetCubicBezierParams): { bezier: CubicBezier; labelX: number; labelY: number } {
  const p0 = { x: sourceX, y: sourceY };
  const p3 = { x: targetX, y: targetY };

  let p1: Point;
  let p2: Point;
  if (isHorizontalPosition(sourcePosition) && isHorizontalPosition(targetPosition)) {
    const safeOffset = Number.isFinite(offset) ? offset : 0;
    const lead = Math.max(
      64,
      Math.abs(targetX - sourceX) * 0.5,
      Math.min(130, Math.abs(targetY - sourceY) * 0.35),
    );
    p1 = {
      x: sourceX + horizontalDirection(sourcePosition) * lead,
      y: sourceY + safeOffset,
    };
    p2 = {
      x: targetX + horizontalDirection(targetPosition) * lead,
      y: targetY + safeOffset,
    };
  } else {
    p1 = verticalOrMixedControlPoint(sourcePosition, sourceX, sourceY, targetX, targetY, curvature);
    p2 = verticalOrMixedControlPoint(targetPosition, targetX, targetY, sourceX, sourceY, curvature);
  }

  const labelX = 0.125 * p0.x + 0.375 * p1.x + 0.375 * p2.x + 0.125 * p3.x;
  const labelY = 0.125 * p0.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p3.y;

  return { bezier: { p0, p1, p2, p3 }, labelX, labelY };
}

/** Evaluates a cubic Bezier curve at parameter `t` in `[0, 1]`. */
export function evaluateCubicBezier(bezier: CubicBezier, t: number): Point {
  const u = 1 - t;
  const u2 = u * u;
  const u3 = u2 * u;
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x: u3 * bezier.p0.x + 3 * u2 * t * bezier.p1.x + 3 * u * t2 * bezier.p2.x + t3 * bezier.p3.x,
    y: u3 * bezier.p0.y + 3 * u2 * t * bezier.p1.y + 3 * u * t2 * bezier.p2.y + t3 * bezier.p3.y,
  };
}

/** Evaluates the first derivative (tangent vector) of a cubic Bezier at `t` in `[0, 1]`. */
export function evaluateCubicBezierTangent(bezier: CubicBezier, t: number): Point {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return {
    x:
      3 * u2 * (bezier.p1.x - bezier.p0.x) +
      6 * u * t * (bezier.p2.x - bezier.p1.x) +
      3 * t2 * (bezier.p3.x - bezier.p2.x),
    y:
      3 * u2 * (bezier.p1.y - bezier.p0.y) +
      6 * u * t * (bezier.p2.y - bezier.p1.y) +
      3 * t2 * (bezier.p3.y - bezier.p2.y),
  };
}

/**
 * Computes arrowhead polygon vertices oriented along the arrival tangent at `t = 1`.
 * Returns `null` for degenerate curves with zero arrival tangent.
 */
export function computeArrowHeadPoints(
  bezier: CubicBezier,
  size = 7,
): ArrowHeadPoints | null {
  let tangent = evaluateCubicBezierTangent(bezier, 1);
  let len = Math.hypot(tangent.x, tangent.y);
  if (len < 1e-6) {
    // Fallback to chord vector when control point coincides with endpoint.
    tangent = { x: bezier.p3.x - bezier.p0.x, y: bezier.p3.y - bezier.p0.y };
    len = Math.hypot(tangent.x, tangent.y);
    if (len < 1e-6) return null;
  }

  const ux = tangent.x / len;
  const uy = tangent.y / len;
  const px = -uy;
  const py = ux;

  const wingLen = size * (6 / 7);
  const notchLen = size * (4.75 / 7);
  const halfWidth = size * (2.5 / 7);
  const tip = { x: bezier.p3.x, y: bezier.p3.y };

  return {
    tip,
    left: {
      x: tip.x - ux * wingLen + px * halfWidth,
      y: tip.y - uy * wingLen + py * halfWidth,
    },
    notch: {
      x: tip.x - ux * notchLen,
      y: tip.y - uy * notchLen,
    },
    right: {
      x: tip.x - ux * wingLen - px * halfWidth,
      y: tip.y - uy * wingLen - py * halfWidth,
    },
  };
}

function distSq(a: Point, b: Point): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/**
 * Computes minimum Euclidean distance from `point` to a cubic Bezier curve
 * using coarse sampling followed by two local refinement passes (pure math, no SVG DOM).
 */
export function minDistanceToCubicBezier(bezier: CubicBezier, point: Point): number {
  const approxLength =
    Math.hypot(bezier.p1.x - bezier.p0.x, bezier.p1.y - bezier.p0.y) +
    Math.hypot(bezier.p2.x - bezier.p1.x, bezier.p2.y - bezier.p1.y) +
    Math.hypot(bezier.p3.x - bezier.p2.x, bezier.p3.y - bezier.p2.y);

  if (approxLength < 1e-6) {
    return Math.hypot(bezier.p0.x - point.x, bezier.p0.y - point.y);
  }

  const coarseSteps = Math.min(48, Math.max(12, Math.ceil(approxLength / 24)));
  let bestT = 0;
  let bestDistSq = Infinity;

  for (let i = 0; i <= coarseSteps; i += 1) {
    const t = i / coarseSteps;
    const dSq = distSq(evaluateCubicBezier(bezier, t), point);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestT = t;
    }
  }

  let halfWindow = 1 / coarseSteps;
  for (let pass = 0; pass < 2; pass += 1) {
    const start = Math.max(0, bestT - halfWindow);
    const end = Math.min(1, bestT + halfWindow);
    const fineSteps = 8;
    for (let i = 0; i <= fineSteps; i += 1) {
      const t = start + (i / fineSteps) * (end - start);
      const dSq = distSq(evaluateCubicBezier(bezier, t), point);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestT = t;
      }
    }
    halfWindow /= 4;
  }

  return Math.sqrt(bestDistSq);
}

/**
 * Resolves stroke color, glow, width, opacity, and animation flags for an edge
 * using the same role priority as the previous SVG edge renderer.
 */
export function resolveEdgeVisualStyle(edge: Edge): EdgeVisualStyle {
  const edgeData = edge.data as FlumeMapEdgeData | undefined;
  const visual = edgeData?.visual;
  const offset = edgeData?.offset ?? 0;

  const isHoveredOrSelected = Boolean(visual?.isHovered || visual?.isSelected);
  const isHighlighted = Boolean(visual?.isActive || isHoveredOrSelected || visual?.isCycle);
  // Default to false when visual is omitted so edges never animate before focus styling runs.
  const isAnimated = Boolean(visual?.isAnimated);
  const isReverseUnfocused =
    !visual?.isInbound &&
    !visual?.isOutbound &&
    !visual?.isCycle &&
    isHoveredOrSelected &&
    offset < 0;

  const isAmber = Boolean(visual?.isCycle || visual?.isOutbound || isReverseUnfocused);
  const color = visual?.isHandles
    ? EDGE_COLORS.handles
    : isAmber
      ? EDGE_COLORS.amber
      : visual?.isInbound || isHoveredOrSelected
        ? EDGE_COLORS.cyan
        : EDGE_COLORS.default;
  const isDimmed = Boolean(visual?.isDimmed && !visual?.isHovered);
  const opacity = isDimmed ? 0.18 : 1;

  return {
    color,
    glowColor: isHoveredOrSelected ? color : null,
    strokeWidth: isHighlighted ? 1.75 : 1,
    opacity,
    isHighlighted,
    isAnimated,
    isDimmed,
    isReverseUnfocused,
    isHoveredOrSelected,
    isAmber,
  };
}

function handleCenterPoint(node: InternalNode, handle: HandleBounds): ResolvedHandlePoint {
  const abs = node.internals.positionAbsolute;
  return {
    x: abs.x + handle.x + handle.width * 0.5,
    y: abs.y + handle.y + handle.height * 0.5,
    position: handle.position,
  };
}

/**
 * Resolves the world-space anchor point and handle orientation for an edge endpoint
 * from React Flow's `InternalNode` handle bounds, falling back to the node side center.
 */
export function resolveHandlePoint(
  node: InternalNode,
  handleId: string | null | undefined,
  kind: "source" | "target",
): ResolvedHandlePoint {
  const requestedPosition = handleId?.endsWith(":right")
    ? Position.Right
    : handleId?.endsWith(":left")
      ? Position.Left
      : null;

  const handles = node.internals.handleBounds?.[kind];
  if (handles && handles.length > 0) {
    const matched = handleId
      ? handles.find((h) => h.id === handleId)
      : handles[0];
    if (matched) {
      return handleCenterPoint(node, matched);
    }
    // Prefer a fallback handle on the requested side so missing file handles never cross the card.
    const sameSideFallback = requestedPosition
      ? handles.find((h) => h.position === requestedPosition)
      : handles[0];
    if (sameSideFallback) {
      return handleCenterPoint(node, sameSideFallback);
    }
  }

  const abs = node.internals.positionAbsolute;
  const width = node.measured.width ?? 0;
  const height = node.measured.height ?? 0;
  const fallbackPosition =
    requestedPosition ?? (kind === "source" ? Position.Right : Position.Left);
  if (fallbackPosition === Position.Right) {
    return { x: abs.x + width, y: abs.y + height * 0.5, position: Position.Right };
  }
  return { x: abs.x, y: abs.y + height * 0.5, position: Position.Left };
}

/**
 * Resolves world-space cubic Bezier geometries for all edges whose endpoints exist
 * in React Flow's `nodeLookup` map.
 */
export function resolveEdgeGeometries(
  edges: ReadonlyArray<Edge>,
  nodeLookup: ReadonlyMap<string, InternalNode>,
): ResolvedEdgeGeometry[] {
  const resolved: ResolvedEdgeGeometry[] = [];
  for (const edge of edges) {
    const sourceNode = nodeLookup.get(edge.source);
    const targetNode = nodeLookup.get(edge.target);
    if (!sourceNode || !targetNode) continue;

    const src = resolveHandlePoint(sourceNode, edge.sourceHandle, "source");
    const tgt = resolveHandlePoint(targetNode, edge.targetHandle, "target");
    const edgeData = edge.data as FlumeMapEdgeData | undefined;
    const { bezier, labelX, labelY } = computeOffsetCubicBezier({
      sourceX: src.x,
      sourceY: src.y,
      sourcePosition: src.position,
      targetX: tgt.x,
      targetY: tgt.y,
      targetPosition: tgt.position,
      curvature: 0.32,
      offset: edgeData?.offset ?? 0,
    });
    resolved.push({ edge, bezier, labelX, labelY });
  }
  return resolved;
}
