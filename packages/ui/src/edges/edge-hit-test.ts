import type { Edge } from "@xyflow/react";
import type { EdgeFileMeta } from "./TraceFlowEdge.js";

const DEFAULT_RADIUS_PX = 48;
const DIRECT_HIT_MAX_PX = 4;
const DIRECT_HIT_SEPARATION_PX = 2;
const EDGE_PATH_SELECTOR = ".react-flow__edges [data-edge-id]";

export interface EdgeHitTestResult {
  edges: Edge[];
  isAmbiguous: boolean;
}

interface ScreenMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  inverse(): ScreenMatrix;
}

function screenDistanceSq(
  pt: { x: number; y: number },
  ctm: ScreenMatrix,
  clientX: number,
  clientY: number,
): number {
  const sx = ctm.a * pt.x + ctm.c * pt.y + ctm.e;
  const sy = ctm.b * pt.x + ctm.d * pt.y + ctm.f;
  const dx = sx - clientX;
  const dy = sy - clientY;
  return dx * dx + dy * dy;
}

/**
 * Computes minimum screen-pixel distance from `(clientX, clientY)` to an SVG path
 * using coarse sampling followed by two local refinement passes.
 */
function minScreenDistanceToPath(
  pathEl: SVGPathElement,
  ctm: ScreenMatrix,
  clientX: number,
  clientY: number,
): number {
  // Verify the CTM is invertible and map pointer into SVG local space.
  let inv: ScreenMatrix;
  try {
    inv = ctm.inverse();
  } catch {
    return Infinity;
  }
  // Keep local coordinates available for numerical sanity (NaN/Infinity guard).
  const localX = inv.a * clientX + inv.c * clientY + inv.e;
  const localY = inv.b * clientX + inv.d * clientY + inv.f;
  if (!Number.isFinite(localX) || !Number.isFinite(localY)) {
    return Infinity;
  }

  const totalLength = pathEl.getTotalLength();
  if (!Number.isFinite(totalLength) || totalLength < 0) {
    return Infinity;
  }
  if (totalLength === 0) {
    return Math.sqrt(screenDistanceSq(pathEl.getPointAtLength(0), ctm, clientX, clientY));
  }

  const coarseSteps = Math.min(48, Math.max(12, Math.ceil(totalLength / 24)));
  let bestLen = 0;
  let bestDistSq = Infinity;

  for (let i = 0; i <= coarseSteps; i++) {
    const len = (i / coarseSteps) * totalLength;
    const distSq = screenDistanceSq(pathEl.getPointAtLength(len), ctm, clientX, clientY);
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestLen = len;
    }
  }

  // Refine around best coarse sample in two narrowing passes.
  let halfWindow = totalLength / coarseSteps;
  for (let pass = 0; pass < 2; pass++) {
    const start = Math.max(0, bestLen - halfWindow);
    const end = Math.min(totalLength, bestLen + halfWindow);
    const fineSteps = 8;
    for (let i = 0; i <= fineSteps; i++) {
      const len = start + (i / fineSteps) * (end - start);
      const distSq = screenDistanceSq(pathEl.getPointAtLength(len), ctm, clientX, clientY);
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestLen = len;
      }
    }
    halfWindow /= 4;
  }

  return Math.sqrt(bestDistSq);
}

function addNonEmptyStrings(target: Set<string>, value: string | string[] | undefined): void {
  if (typeof value === "string") {
    if (value.length > 0) target.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item.length > 0) {
        target.add(item);
      }
    }
  }
}

function getEdgeFileSet(edge: Edge): Set<string> {
  const files = new Set<string>();
  const data = edge.data as EdgeFileMeta | undefined;
  if (!data || typeof data !== "object") return files;

  for (const field of [data.sourceFile, data.targetFile, data.sourceFiles, data.targetFiles]) {
    addNonEmptyStrings(files, field);
  }
  return files;
}

function sameUnorderedModulePair(a: Edge, b: Edge): boolean {
  return (
    (a.source === b.source && a.target === b.target) ||
    (a.source === b.target && a.target === b.source)
  );
}

function hasSharedFile(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  for (const file of a) {
    if (b.has(file)) return true;
  }
  return false;
}

/**
 * Reorders distance-sorted ambiguous hits using anchor-first grouping:
 * keeps the closest edge first as an anchor, pulls any later hits in the
 * same unordered `{source, target}` module pair that share a file with it,
 * then continues with the next unused closest edge.
 */
function groupRelatedEdges(edges: Edge[]): Edge[] {
  if (edges.length <= 2) return edges;

  const fileSets = edges.map(getEdgeFileSet);
  const used = new Set<number>();
  const ordered: Edge[] = [];

  for (let i = 0; i < edges.length; i++) {
    if (used.has(i)) continue;
    const anchor = edges[i]!;
    const anchorFiles = fileSets[i]!;
    ordered.push(anchor);
    used.add(i);

    if (anchorFiles.size === 0) continue;

    for (let j = i + 1; j < edges.length; j++) {
      if (used.has(j)) continue;
      const candidate = edges[j]!;
      if (
        sameUnorderedModulePair(anchor, candidate) &&
        hasSharedFile(anchorFiles, fileSets[j]!)
      ) {
        ordered.push(candidate);
        used.add(j);
      }
    }
  }

  return ordered;
}

/** Adapter that supplies rendered React Flow SVG edge paths for hit-testing. */
export function queryReactFlowEdgePaths(): ArrayLike<SVGPathElement> {
  if (typeof document === "undefined") return [];
  return document.querySelectorAll<SVGPathElement>(EDGE_PATH_SELECTOR);
}

/**
 * Finds visible React Flow edges within `radiusPx` of `(clientX, clientY)` in screen pixels,
 * and determines whether the hit is unambiguous (1 edge, or 2+ edges where the closest is a
 * direct click `d1 <= 4` with `d2 - d1 >= 2`) or ambiguous (open-space click `d1 > 4` or
 * stacked edges `d2 - d1 < 2`, returning all hits within `radiusPx`).
 */
export function findEdgesNearPoint(
  clientX: number,
  clientY: number,
  edges: Edge[],
  radiusPx = DEFAULT_RADIUS_PX,
  getEdgePaths: () => ArrayLike<SVGPathElement> = queryReactFlowEdgePaths,
): EdgeHitTestResult {
  if (edges.length === 0) {
    return { edges: [], isAmbiguous: false };
  }

  const edgeById = new Map<string, Edge>();
  for (const edge of edges) {
    edgeById.set(edge.id, edge);
  }

  const closestById = new Map<string, { edge: Edge; distance: number }>();
  const pathElements = getEdgePaths();

  for (let i = 0; i < pathElements.length; i += 1) {
    const pathEl = pathElements[i]!;
    const edgeId = pathEl.getAttribute("data-edge-id");
    if (!edgeId) continue;
    const edge = edgeById.get(edgeId);
    if (!edge) continue;
    if (
      typeof pathEl.getScreenCTM !== "function" ||
      typeof pathEl.getTotalLength !== "function" ||
      typeof pathEl.getPointAtLength !== "function"
    ) {
      continue;
    }

    const ctm = pathEl.getScreenCTM();
    if (!ctm) continue;

    const distance = minScreenDistanceToPath(pathEl, ctm, clientX, clientY);
    if (distance > radiusPx) continue;

    const prev = closestById.get(edgeId);
    if (!prev || distance < prev.distance) {
      closestById.set(edgeId, { edge, distance });
    }
  }

  const hits = Array.from(closestById.values()).sort((a, b) => a.distance - b.distance);
  if (hits.length === 0) {
    return { edges: [], isAmbiguous: false };
  }
  if (hits.length === 1) {
    return { edges: [hits[0]!.edge], isAmbiguous: false };
  }

  const d1 = hits[0]!.distance;
  const d2 = hits[1]!.distance;
  if (d1 <= DIRECT_HIT_MAX_PX && d2 - d1 >= DIRECT_HIT_SEPARATION_PX) {
    return { edges: [hits[0]!.edge], isAmbiguous: false };
  }

  return { edges: groupRelatedEdges(hits.map((hit) => hit.edge)), isAmbiguous: true };
}
