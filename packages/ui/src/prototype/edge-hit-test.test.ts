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
    // Pointer at y=120: 1 is 20px away, 2 is 25px away, 3 is 35px away
    mockQuerySelectorAll([
      makeHorizontalPathEl("1", 100),
      makeHorizontalPathEl("2", 145),
      makeHorizontalPathEl("3", 155),
    ]);
    const res = findEdgesNearPoint(100, 120, [e1Meta, e2Meta, e3Meta]);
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
    mockQuerySelectorAll([
      makeHorizontalPathEl("1", 100),
      makeHorizontalPathEl("2", 145),
      makeHorizontalPathEl("3", 155),
    ]);
    const res = findEdgesNearPoint(100, 120, [e1Meta, e2Meta, e3Meta]);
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
    mockQuerySelectorAll([
      makeHorizontalPathEl("1", 100),
      makeHorizontalPathEl("2", 145),
      makeHorizontalPathEl("3", 155),
    ]);
    const res = findEdgesNearPoint(100, 120, [e1Meta, e2Meta, e3Meta]);
    expect(res.edges.map((e) => e.id)).toEqual(["1", "3", "2"]);
  });
});
