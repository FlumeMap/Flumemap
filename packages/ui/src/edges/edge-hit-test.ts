import type { Edge } from "@xyflow/react";
import {
  IDENTITY_VIEWPORT,
  minDistanceToCubicBezier,
  worldToScreen,
  ZERO_POINT,
  type CubicBezier,
  type EdgeViewport,
  type Point,
} from "./edge-geometry.js";
import type { EdgeFileMeta } from "./FlumeMapEdge.js";

const DEFAULT_RADIUS_PX = 48;
const DIRECT_HIT_MAX_PX = 4;
const DIRECT_HIT_SEPARATION_PX = 2;

export interface EdgeHitGeometry {
  edge: Edge;
  bezier: CubicBezier;
}

export interface EdgeHitTestResult {
  edges: Edge[];
  isAmbiguous: boolean;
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

function bezierToScreen(
  bezier: CubicBezier,
  viewport: EdgeViewport,
  origin: Point,
): CubicBezier {
  return {
    p0: worldToScreen(bezier.p0, viewport, origin),
    p1: worldToScreen(bezier.p1, viewport, origin),
    p2: worldToScreen(bezier.p2, viewport, origin),
    p3: worldToScreen(bezier.p3, viewport, origin),
  };
}

/**
 * Finds edges within `radiusPx` of `(clientX, clientY)` in screen pixels using
 * pure cubic Bezier coordinate math (no SVG `getScreenCTM()`/`getPointAtLength()` calls).
 *
 * Returns an unambiguous hit for 1 edge, or 2+ edges where the closest is a direct
 * click (`d1 <= 4` with `d2 - d1 >= 2`); otherwise returns all hits ordered with
 * anchor-first grouping for the overlapping-edge picker menu.
 */
export function findEdgesNearPoint(
  clientX: number,
  clientY: number,
  geometries: ReadonlyArray<EdgeHitGeometry>,
  radiusPx = DEFAULT_RADIUS_PX,
  viewport: EdgeViewport = IDENTITY_VIEWPORT,
  origin: Point = ZERO_POINT,
): EdgeHitTestResult {
  if (geometries.length === 0) {
    return { edges: [], isAmbiguous: false };
  }

  const pointer: Point = { x: clientX, y: clientY };
  const closestById = new Map<string, { edge: Edge; distance: number }>();

  for (const { edge, bezier } of geometries) {
    const screenBezier = bezierToScreen(bezier, viewport, origin);
    const distance = minDistanceToCubicBezier(screenBezier, pointer);
    if (distance > radiusPx) continue;

    const prev = closestById.get(edge.id);
    if (!prev || distance < prev.distance) {
      closestById.set(edge.id, { edge, distance });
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
