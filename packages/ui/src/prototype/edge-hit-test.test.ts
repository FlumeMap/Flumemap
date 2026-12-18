import type { Edge } from "@xyflow/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findEdgesNearPoint } from "./edge-hit-test.js";

interface MockMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  inverse(): MockMatrix;
}

function makeScaleMatrix(scale: number, tx = 0, ty = 0): MockMatrix {
  return {
    a: scale,
    b: 0,
    c: 0,
    d: scale,
    e: tx,
    f: ty,
    inverse() {
      return {
        a: 1 / scale,
        b: 0,
        c: 0,
        d: 1 / scale,
        e: -tx / scale,
        f: -ty / scale,
        inverse: () => this,
      };
    },
  };
}

function makeHorizontalPathEl(
  edgeId: string,
  yLocal: number,
  xStart = 0,
  xEnd = 200,
  scale = 1,
): SVGPathElement {
  const length = Math.abs(xEnd - xStart);
  const ctm = makeScaleMatrix(scale);
  return {
    getAttribute: (name: string) => (name === "data-edge-id" ? edgeId : null),
    getScreenCTM: () => ctm as unknown as DOMMatrix,
    getTotalLength: () => length,
    getPointAtLength: (len: number) =>
      ({ x: xStart + len, y: yLocal }) as DOMPoint,
  } as unknown as SVGPathElement;
}

function mockQuerySelectorAll(elements: SVGPathElement[]) {
  vi.stubGlobal("document", {
    querySelectorAll: () => elements,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("findEdgesNearPoint", () => {
  const e1: Edge = { id: "e1", source: "a", target: "b" };
  const e2: Edge = { id: "e2", source: "a", target: "c" };
  const e3: Edge = { id: "e3", source: "b", target: "c" };

  it("returns empty non-ambiguous result when no edge is within default 48px radius", () => {
    mockQuerySelectorAll([makeHorizontalPathEl("e1", 100)]);
    const res = findEdgesNearPoint(100, 150, [e1]);
    expect(res).toEqual({ edges: [], isAmbiguous: false });
  });

  it("catches a single nearby edge within default 48px radius when right-clicking in open space", () => {
    mockQuerySelectorAll([makeHorizontalPathEl("e1", 100)]);
    const res = findEdgesNearPoint(100, 140, [e1]);
    expect(res.isAmbiguous).toBe(false);
    expect(res.edges.map((e) => e.id)).toEqual(["e1"]);
  });

  it("selects directly when clicking on one line (d1 <= 4 and d2 - d1 >= 2)", () => {
    // Pointer at y=102: e1 is 2px away (d1 <= 4), e2 is 5px away (d2 - d1 = 3 >= 2)
    mockQuerySelectorAll([
      makeHorizontalPathEl("e1", 100),
      makeHorizontalPathEl("e2", 107),
    ]);
    const res = findEdgesNearPoint(100, 102, [e1, e2]);
    expect(res.isAmbiguous).toBe(false);
    expect(res.edges.map((e) => e.id)).toEqual(["e1"]);
  });

  it("opens picker menu when right-clicking in open space (d1 > 4) between 2+ nearby edges within 48px", () => {
    // Pointer at y=120: e1 is 20px away, e2 is 35px away, e3 is 45px away (all within 48px, d1 > 4)
    mockQuerySelectorAll([
      makeHorizontalPathEl("e3", 165),
      makeHorizontalPathEl("e2", 155),
      makeHorizontalPathEl("e1", 100),
    ]);
    const res = findEdgesNearPoint(100, 120, [e1, e2, e3]);
    expect(res.isAmbiguous).toBe(true);
    expect(res.edges.map((e) => e.id)).toEqual(["e1", "e2", "e3"]);
  });

  it("opens picker menu when edges are truly stacked (d1 <= 4 and d2 - d1 < 2)", () => {
    // Pointer at y=102: e1 is 2px away, e2 is 3px away (d2 - d1 = 1 < 2)
    mockQuerySelectorAll([
      makeHorizontalPathEl("e2", 105),
      makeHorizontalPathEl("e1", 100),
    ]);
    const res = findEdgesNearPoint(100, 102, [e1, e2]);
    expect(res.isAmbiguous).toBe(true);
    expect(res.edges.map((e) => e.id)).toEqual(["e1", "e2"]);
  });

  it("measures distance in screen pixels using getScreenCTM zoom scale", () => {
    // At scale 0.5, local y=200 is screen y=100; pointer at screen y=110 is 10px away
    mockQuerySelectorAll([makeHorizontalPathEl("e1", 200, 0, 200, 0.5)]);
    const hit = findEdgesNearPoint(50, 110, [e1], 18);
    expect(hit.edges.map((e) => e.id)).toEqual(["e1"]);

    const miss = findEdgesNearPoint(50, 120, [e1], 18);
    expect(miss.edges).toEqual([]);
  });
});
