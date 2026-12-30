import { compareAscii } from "@flumemap/core/schema";
import { getBezierPath, Position } from "@xyflow/react";

/**
 * Minimal edge shape required to compute bidirectional and parallel lane offsets.
 */
export interface BidirectionalEdgeInput {
  id: string;
  source: string;
  target: string;
}

/**
 * Parameters for {@link getOffsetBezierPath}.
 */
export interface GetOffsetBezierPathParams {
  sourceX: number;
  sourceY: number;
  sourcePosition?: Position;
  targetX: number;
  targetY: number;
  targetPosition?: Position;
  curvature?: number;
  /**
   * Vertical control-point offset in pixels (`c1y = sourceY + offset`,
   * `c2y = targetY + offset`) for horizontal edges so parallel and
   * bidirectional curves bow apart in the middle while endpoints stay anchored.
   */
  offset?: number;
}

/**
 * `[path, labelX, labelY]` tuple returned by {@link getOffsetBezierPath}.
 */
export type OffsetBezierPathResult = [path: string, labelX: number, labelY: number];

/** Default control-point lane separation in pixels (yields ±18 px -> ~27 px mid-curve separation). */
export const DEFAULT_EDGE_SEPARATION = 36;

/** Maximum absolute control-point Y offset so large parallel edge bundles never form wild loops. */
export const MAX_EDGE_OFFSET = 54;

interface GroupedPair {
  canonicalSource: string;
  forward: BidirectionalEdgeInput[];
  backward: BidirectionalEdgeInput[];
}

/**
 * Computes symmetric control-point offsets (in pixels) for edges that share an
 * unordered node pair `{A, B}` — handling both opposite-direction pairs
 * (`A -> B` and `B -> A`) and parallel same-direction edges (`A -> B`, `A -> B`).
 *
 * Each returned value is a world-space Y control-point offset so that every
 * edge in the `{A, B}` group bows into a distinct lane while its endpoints stay
 * anchored to the node borders.
 *
 * Single edges with no opposite or parallel sibling receive `0`.
 */
export function computeBidirectionalOffsets(
  edges: ReadonlyArray<BidirectionalEdgeInput>,
  separation: number = DEFAULT_EDGE_SEPARATION,
): Map<string, number> {
  const offsets = new Map<string, number>();
  if (edges.length === 0) {
    return offsets;
  }

  // Group by unordered pair using a nested Map so arbitrary node IDs cannot collide.
  const pairs = new Map<string, Map<string, GroupedPair>>();

  for (const edge of edges) {
    const isForward = compareAscii(edge.source, edge.target) <= 0;
    const u = isForward ? edge.source : edge.target;
    const v = isForward ? edge.target : edge.source;

    let inner = pairs.get(u);
    if (!inner) {
      inner = new Map<string, GroupedPair>();
      pairs.set(u, inner);
    }

    let group = inner.get(v);
    if (!group) {
      group = { canonicalSource: u, forward: [], backward: [] };
      inner.set(v, group);
    }

    if (isForward) {
      group.forward.push(edge);
    } else {
      group.backward.push(edge);
    }
  }

  for (const inner of pairs.values()) {
    for (const group of inner.values()) {
      const total = group.forward.length + group.backward.length;
      if (total <= 1) {
        const only = group.forward[0] ?? group.backward[0];
        if (only) {
          offsets.set(only.id, 0);
        }
        continue;
      }

      // Deterministic ordering within each direction so outputs do not depend on input order.
      const forwardSorted = [...group.forward].sort((a, b) => compareAscii(a.id, b.id));
      const backwardSorted = [...group.backward].sort((a, b) => compareAscii(a.id, b.id));
      const ordered: Array<{ edge: BidirectionalEdgeInput; isForward: boolean }> = [
        ...forwardSorted.map((edge) => ({ edge, isForward: true })),
        ...backwardSorted.map((edge) => ({ edge, isForward: false })),
      ];

      const halfSpan = (total - 1) / 2;
      // Cap total spread to ±MAX_EDGE_OFFSET so high-degree hubs never bow hundreds of pixels outward.
      const rawHalfSpanPx = halfSpan * separation;
      const step =
        rawHalfSpanPx > MAX_EDGE_OFFSET
          ? (2 * MAX_EDGE_OFFSET) / (total - 1)
          : separation;
      for (let i = 0; i < ordered.length; i += 1) {
        const entry = ordered[i];
        if (!entry) continue;
        // World-space lane offset so all parallel and bidirectional edges bow into distinct lanes.
        const laneOffset = (i - halfSpan) * step;
        offsets.set(entry.edge.id, laneOffset === 0 ? 0 : laneOffset);
      }
    }
  }

  return offsets;
}

function isHorizontalPosition(position: Position): position is Position.Left | Position.Right {
  return position === Position.Left || position === Position.Right;
}

function horizontalDirection(position: Position.Left | Position.Right): number {
  return position === Position.Right ? 1 : -1;
}

/**
 * Computes a cubic Bezier SVG path and label coordinates `[path, labelX, labelY]`
 * while keeping both endpoints anchored at `(sourceX, sourceY)` and `(targetX, targetY)`.
 *
 * For horizontal (`Left`/`Right`) edges, enforces a minimum 64 px horizontal
 * lead-in/lead-out (scaling with horizontal gap and capped vertical drop) and
 * applies `offset` only to the control-point Y coordinates (`c1y = sy + offset`,
 * `c2y = ty + offset`) so curves bow apart cleanly in the middle while staying
 * flush on the node borders. Other handle orientations delegate to React Flow's
 * `getBezierPath` with the anchored endpoints.
 */
export function getOffsetBezierPath({
  sourceX,
  sourceY,
  sourcePosition = Position.Bottom,
  targetX,
  targetY,
  targetPosition = Position.Top,
  curvature = 0.25,
  offset = 0,
}: GetOffsetBezierPathParams): OffsetBezierPathResult {
  const sx = sourceX;
  const sy = sourceY;
  const tx = targetX;
  const ty = targetY;

  if (isHorizontalPosition(sourcePosition) && isHorizontalPosition(targetPosition)) {
    const safeOffset = Number.isFinite(offset) ? offset : 0;
    const lead = Math.max(64, Math.abs(tx - sx) * 0.5, Math.min(130, Math.abs(ty - sy) * 0.35));
    const c1x = sx + horizontalDirection(sourcePosition) * lead;
    const c1y = sy + safeOffset;
    const c2x = tx + horizontalDirection(targetPosition) * lead;
    const c2y = ty + safeOffset;

    const labelX = 0.125 * sx + 0.375 * c1x + 0.375 * c2x + 0.125 * tx;
    const labelY = 0.125 * sy + 0.375 * c1y + 0.375 * c2y + 0.125 * ty;
    const path = `M${sx},${sy} C${c1x},${c1y} ${c2x},${c2y} ${tx},${ty}`;
    return [path, labelX, labelY];
  }

  const [path, labelX, labelY] = getBezierPath({
    sourceX: sx,
    sourceY: sy,
    sourcePosition,
    targetX: tx,
    targetY: ty,
    targetPosition,
    curvature,
  });

  return [path, labelX, labelY];
}
