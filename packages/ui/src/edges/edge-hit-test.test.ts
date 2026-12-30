import type { Edge } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { findEdgesNearPoint, type EdgeHitGeometry } from "./edge-hit-test.js";

function makeHorizontalHit(
  edge: Edge,
  yWorld: number,
  xStart = 0,
  xEnd = 200,
): EdgeHitGeometry {
  const dx = xEnd - xStart;
  return {
    edge,
    bezier: {
      p0: { x: xStart, y: yWorld },
      p1: { x: xStart + dx / 3, y: yWorld },
      p2: { x: xStart + (dx * 2) / 3, y: yWorld },
      p3: { x: xEnd, y: yWorld },
    },
  };
}

describe("findEdgesNearPoint", () => {
  const e1: Edge = { id: "e1", source: "a", target: "b" };
  const e2: Edge = { id: "e2", source: "a", target: "c" };
  const e3: Edge = { id: "e3", source: "b", target: "c" };

  it("returns empty non-ambiguous result when no edge is within default 48px radius", () => {
    const res = findEdgesNearPoint(100, 150, [makeHorizontalHit(e1, 100)]);
    expect(res).toEqual({ edges: [], isAmbiguous: false });
  });

  it("catches a single nearby edge within default 48px radius when right-clicking in open space", () => {
    const res = findEdgesNearPoint(100, 140, [makeHorizontalHit(e1, 100)]);
    expect(res.isAmbiguous).toBe(false);
    expect(res.edges.map((e) => e.id)).toEqual(["e1"]);
  });

  it("selects directly when clicking on one line (d1 <= 4 and d2 - d1 >= 2)", () => {
    // Pointer at y=102: e1 is 2px away (d1 <= 4), e2 is 5px away (d2 - d1 = 3 >= 2)
    const res = findEdgesNearPoint(100, 102, [
      makeHorizontalHit(e1, 100),
      makeHorizontalHit(e2, 107),
    ]);
    expect(res.isAmbiguous).toBe(false);
    expect(res.edges.map((e) => e.id)).toEqual(["e1"]);
  });

  it("opens picker menu when right-clicking in open space (d1 > 4) between 2+ nearby edges within 48px", () => {
    // Pointer at y=120: e1 is 20px away, e2 is 35px away, e3 is 45px away
    const res = findEdgesNearPoint(100, 120, [
      makeHorizontalHit(e3, 165),
      makeHorizontalHit(e2, 155),
      makeHorizontalHit(e1, 100),
    ]);
    expect(res.isAmbiguous).toBe(true);
    expect(res.edges.map((e) => e.id)).toEqual(["e1", "e2", "e3"]);
  });

  it("opens picker menu when edges are truly stacked (d1 <= 4 and d2 - d1 < 2)", () => {
    // Pointer at y=102: e1 is 2px away, e2 is 3px away (d2 - d1 = 1 < 2)
    const res = findEdgesNearPoint(100, 102, [
      makeHorizontalHit(e2, 105),
      makeHorizontalHit(e1, 100),
    ]);
    expect(res.isAmbiguous).toBe(true);
    expect(res.edges.map((e) => e.id)).toEqual(["e1", "e2"]);
  });

  it("measures distance in screen pixels using viewport pan/zoom and container origin", () => {
    // At zoom 0.5, pan (10, 0), origin (100, 0): world y=200 maps to screen y=100;
    // pointer at client (160, 110) is 10px away vertically.
    const geom = [makeHorizontalHit(e1, 200, 0, 200)];
    const viewport = { x: 10, y: 0, zoom: 0.5 };
    const origin = { x: 100, y: 0 };

    const hit = findEdgesNearPoint(160, 110, geom, 18, viewport, origin);
    expect(hit.edges.map((e) => e.id)).toEqual(["e1"]);

    const miss = findEdgesNearPoint(160, 120, geom, 18, viewport, origin);
    expect(miss.edges).toEqual([]);
  });

  it("pulls a shared-file reciprocal edge in the same module pair immediately after its closest anchor", () => {
    const e1Meta: Edge = {
      id: "1",
      source: "module:src",
      target: "module:api-docs",
      data: {
        sourceFile: "src/healthCheckRouter.ts",
        targetFile: "api-docs/openAPIResponseBuilders.ts",
      },
    };
    const e2Meta: Edge = {
      id: "2",
      source: "module:src",
      target: "module:api-docs",
      data: {
        sourceFile: "src/server.ts",
        targetFile: "api-docs/openAPIRouter.ts",
      },
    };
    const e3Meta: Edge = {
      id: "3",
      source: "module:api-docs",
      target: "module:src",
      data: {
        sourceFile: "api-docs/openAPIDocumentGenerator.ts",
        targetFile: "src/healthCheckRouter.ts",
      },
    };
    const res = findEdgesNearPoint(100, 120, [
      makeHorizontalHit(e1Meta, 100),
      makeHorizontalHit(e2Meta, 145),
      makeHorizontalHit(e3Meta, 155),
    ]);
    expect(res.isAmbiguous).toBe(true);
    expect(res.edges.map((e) => e.id)).toEqual(["1", "3", "2"]);
  });

  it("does not pull shared-file edges across different module pairs", () => {
    const e1Meta: Edge = {
      id: "1",
      source: "module:src",
      target: "module:api-docs",
      data: { sourceFile: "src/shared.ts", targetFile: "api-docs/a.ts" },
    };
    const e2Meta: Edge = {
      id: "2",
      source: "module:src",
      target: "module:api-docs",
      data: { sourceFile: "src/other.ts", targetFile: "api-docs/b.ts" },
    };
    const e3Meta: Edge = {
      id: "3",
      source: "module:auth",
      target: "module:src",
      data: { sourceFile: "auth/login.ts", targetFile: "src/shared.ts" },
    };
    const res = findEdgesNearPoint(100, 120, [
      makeHorizontalHit(e1Meta, 100),
      makeHorizontalHit(e2Meta, 145),
      makeHorizontalHit(e3Meta, 155),
    ]);
    expect(res.edges.map((e) => e.id)).toEqual(["1", "2", "3"]);
  });

  it("groups related edges using sourceFiles and targetFiles arrays", () => {
    const e1Meta: Edge = {
      id: "1",
      source: "module:src",
      target: "module:api-docs",
      data: { sourceFiles: ["src/a.ts", "src/b.ts"], targetFiles: ["api-docs/x.ts"] },
    };
    const e2Meta: Edge = {
      id: "2",
      source: "module:src",
      target: "module:api-docs",
      data: { sourceFiles: ["src/c.ts"], targetFiles: ["api-docs/y.ts"] },
    };
    const e3Meta: Edge = {
      id: "3",
      source: "module:api-docs",
      target: "module:src",
      data: { sourceFiles: ["api-docs/z.ts"], targetFiles: ["src/b.ts"] },
    };
    const res = findEdgesNearPoint(100, 120, [
      makeHorizontalHit(e1Meta, 100),
      makeHorizontalHit(e2Meta, 145),
      makeHorizontalHit(e3Meta, 155),
    ]);
    expect(res.edges.map((e) => e.id)).toEqual(["1", "3", "2"]);
  });
});
