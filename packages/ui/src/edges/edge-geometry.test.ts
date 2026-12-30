import { Position, type Edge, type InternalNode } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import {
  computeArrowHeadPoints,
  computeCanvasSize,
  computeOffsetCubicBezier,
  evaluateCubicBezier,
  evaluateCubicBezierTangent,
  minDistanceToCubicBezier,
  resolveEdgeGeometries,
  resolveEdgeVisualStyle,
  resolveHandlePoint,
  screenToWorld,
  worldToScreen,
  type CubicBezier,
} from "./edge-geometry.js";

function makeInternalNode(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  handleBounds?: InternalNode["internals"]["handleBounds"],
): InternalNode {
  return {
    id,
    position: { x, y },
    data: {},
    measured: { width, height },
    internals: {
      positionAbsolute: { x, y },
      z: 1,
      userNode: { id, position: { x, y }, data: {} },
      handleBounds,
      isParent: false,
    },
  };
}

describe("computeCanvasSize", () => {
  it("scales backing dimensions by devicePixelRatio for HiDPI displays", () => {
    expect(computeCanvasSize(800, 600, 2)).toEqual({
      cssWidth: 800,
      cssHeight: 600,
      dpr: 2,
      width: 1600,
      height: 1200,
    });
    expect(computeCanvasSize(390, 844, 3)).toEqual({
      cssWidth: 390,
      cssHeight: 844,
      dpr: 3,
      width: 1170,
      height: 2532,
    });
  });

  it("rounds fractional DPR backing sizes and guards invalid inputs", () => {
    expect(computeCanvasSize(101, 203, 1.5)).toEqual({
      cssWidth: 101,
      cssHeight: 203,
      dpr: 1.5,
      width: 152,
      height: 305,
    });
    expect(computeCanvasSize(500, 400, 0)).toEqual({
      cssWidth: 500,
      cssHeight: 400,
      dpr: 1,
      width: 500,
      height: 400,
    });
    expect(computeCanvasSize(500, 400, Number.NaN)).toEqual({
      cssWidth: 500,
      cssHeight: 400,
      dpr: 1,
      width: 500,
      height: 400,
    });
    expect(computeCanvasSize(0, -10, 2)).toEqual({
      cssWidth: 0,
      cssHeight: 0,
      dpr: 2,
      width: 0,
      height: 0,
    });
  });
});

describe("viewport coordinate transforms", () => {
  it("transforms world coordinates to screen coordinates and back cleanly", () => {
    const viewport = { x: 120, y: -40, zoom: 0.5 };
    const world = { x: 200, y: 300 };

    const screen = worldToScreen(world, viewport);
    expect(screen).toEqual({ x: 220, y: 110 });
    expect(screenToWorld(screen, viewport)).toEqual(world);
  });

  it("applies container origin offset when converting client coordinates", () => {
    const viewport = { x: 10, y: 20, zoom: 2 };
    const origin = { x: 260, y: 48 };
    const world = { x: 50, y: 30 };

    const client = worldToScreen(world, viewport, origin);
    expect(client).toEqual({ x: 370, y: 128 });
    expect(screenToWorld(client, viewport, origin)).toEqual(world);
  });
});

describe("cubic Bezier math", () => {
  it("computes horizontal offset control points anchored at endpoints", () => {
    const { bezier, labelX, labelY } = computeOffsetCubicBezier({
      sourceX: 100,
      sourceY: 50,
      sourcePosition: Position.Right,
      targetX: 300,
      targetY: 50,
      targetPosition: Position.Left,
      offset: 36,
    });

    expect(bezier.p0).toEqual({ x: 100, y: 50 });
    expect(bezier.p3).toEqual({ x: 300, y: 50 });
    expect(bezier.p1.x).toBe(200);
    expect(bezier.p2.x).toBe(200);
    expect(bezier.p1.y).toBe(86);
    expect(bezier.p2.y).toBe(86);
    expect(labelX).toBe(200);
    expect(labelY).toBe(77);
  });

  it("guards non-finite offset to 0", () => {
    const { bezier } = computeOffsetCubicBezier({
      sourceX: 0,
      sourceY: 10,
      sourcePosition: Position.Right,
      targetX: 200,
      targetY: 10,
      targetPosition: Position.Left,
      offset: Number.POSITIVE_INFINITY,
    });
    expect(bezier.p1.y).toBe(10);
    expect(bezier.p2.y).toBe(10);
  });

  it("evaluates points and arrival tangent accurately", () => {
    const bezier: CubicBezier = {
      p0: { x: 0, y: 0 },
      p1: { x: 100, y: 0 },
      p2: { x: 200, y: 100 },
      p3: { x: 300, y: 100 },
    };

    expect(evaluateCubicBezier(bezier, 0)).toEqual({ x: 0, y: 0 });
    expect(evaluateCubicBezier(bezier, 1)).toEqual({ x: 300, y: 100 });
    expect(evaluateCubicBezier(bezier, 0.5)).toEqual({ x: 150, y: 50 });

    const tangentEnd = evaluateCubicBezierTangent(bezier, 1);
    expect(tangentEnd).toEqual({ x: 300, y: 0 });
  });

  it("computes arrowhead triangle pointing along arrival tangent at target", () => {
    const bezier: CubicBezier = {
      p0: { x: 0, y: 0 },
      p1: { x: 50, y: 0 },
      p2: { x: 150, y: 0 },
      p3: { x: 200, y: 0 },
    };

    const arrow = computeArrowHeadPoints(bezier, 7);
    expect(arrow).not.toBeNull();
    // Tip stays at target endpoint; wings trail behind along -x.
    expect(arrow!.tip.x).toBeCloseTo(200, 5);
    expect(arrow!.tip.y).toBeCloseTo(0, 5);
    expect(arrow!.left.x).toBeLessThan(arrow!.tip.x);
    expect(arrow!.right.x).toBeLessThan(arrow!.tip.x);
    expect(arrow!.left.y).toBeCloseTo(-arrow!.right.y, 5);
  });

  it("computes pure-math screen distance to a horizontal Bezier curve", () => {
    const bezier: CubicBezier = {
      p0: { x: 0, y: 100 },
      p1: { x: 66, y: 100 },
      p2: { x: 134, y: 100 },
      p3: { x: 200, y: 100 },
    };
    expect(minDistanceToCubicBezier(bezier, { x: 100, y: 112 })).toBeCloseTo(12, 2);
    expect(minDistanceToCubicBezier(bezier, { x: 100, y: 100 })).toBeCloseTo(0, 2);
  });

  it("handles degenerate zero-length Bezier curves", () => {
    const bezier: CubicBezier = {
      p0: { x: 10, y: 20 },
      p1: { x: 10, y: 20 },
      p2: { x: 10, y: 20 },
      p3: { x: 10, y: 20 },
    };
    expect(minDistanceToCubicBezier(bezier, { x: 13, y: 24 })).toBeCloseTo(5, 5);
    expect(computeArrowHeadPoints(bezier, 7)).toBeNull();
  });
});

describe("resolveEdgeVisualStyle", () => {
  it("prioritizes handles, cycle/outbound amber, inbound/selected cyan, and dimming", () => {
    const base: Edge = { id: "e1", source: "a", target: "b" };
    expect(resolveEdgeVisualStyle(base)).toMatchObject({
      color: "rgba(255,255,255,0.16)",
      strokeWidth: 1,
      opacity: 1,
      isAnimated: false,
      isDimmed: false,
      isHighlighted: false,
    });

    const handlesEdge: Edge = {
      ...base,
      data: {
        visual: {
          isHandles: true,
          isCycle: true,
          isOutbound: false,
          isInbound: false,
          isHovered: false,
          isSelected: false,
          isDimmed: false,
          isActive: true,
          isAnimated: true,
        },
      },
    };
    expect(resolveEdgeVisualStyle(handlesEdge)).toMatchObject({
      color: "#fb7185",
      strokeWidth: 1.75,
      isAnimated: true,
      isHighlighted: true,
    });

    const dimmedReverseHover: Edge = {
      ...base,
      data: {
        offset: -18,
        visual: {
          isHandles: false,
          isCycle: false,
          isOutbound: false,
          isInbound: false,
          isHovered: true,
          isSelected: false,
          isDimmed: true,
          isActive: false,
        },
      },
    };
    expect(resolveEdgeVisualStyle(dimmedReverseHover)).toMatchObject({
      color: "#f59e0b",
      strokeWidth: 1.75,
      opacity: 1,
      isDimmed: false,
      isHighlighted: true,
    });
  });
});

describe("resolveHandlePoint and resolveEdgeGeometries", () => {
  it("uses measured handleBounds when present and falls back to node edges otherwise", () => {
    const sourceNode = makeInternalNode("a", 10, 20, 200, 100, {
      source: [
        {
          id: "a:source:right",
          nodeId: "a",
          x: 196,
          y: 46,
          width: 8,
          height: 8,
          position: Position.Right,
          type: "source",
        },
      ],
      target: null,
    });
    const targetNode = makeInternalNode("b", 400, 60, 180, 80);

    expect(resolveHandlePoint(sourceNode, "a:source:right", "source")).toEqual({
      x: 210,
      y: 70,
      position: Position.Right,
    });
    expect(resolveHandlePoint(targetNode, undefined, "target")).toEqual({
      x: 400,
      y: 100,
      position: Position.Left,
    });

    const nodeLookup = new Map<string, InternalNode>([
      ["a", sourceNode],
      ["b", targetNode],
    ]);
    const edge: Edge = {
      id: "e1",
      source: "a",
      sourceHandle: "a:source:right",
      target: "b",
      data: { offset: 18 },
    };
    const missingEdge: Edge = {
      id: "e2",
      source: "a",
      target: "missing",
    };

    const resolved = resolveEdgeGeometries([edge, missingEdge], nodeLookup);
    expect(resolved).toHaveLength(1);
    expect(resolved[0]!.edge.id).toBe("e1");
    expect(resolved[0]!.bezier.p0).toEqual({ x: 210, y: 70 });
    expect(resolved[0]!.bezier.p3).toEqual({ x: 400, y: 100 });
    expect(resolved[0]!.bezier.p1.y).toBe(88);
  });

  it("uses internals.positionAbsolute for nested parentId nodes instead of relative position", () => {
    const nestedNode: InternalNode = {
      id: "module:src/app",
      parentId: "frame:src/app",
      position: { x: 12, y: 26 },
      data: {},
      measured: { width: 288, height: 120 },
      internals: {
        positionAbsolute: { x: 312, y: 186 },
        z: 10,
        userNode: { id: "module:src/app", parentId: "frame:src/app", position: { x: 12, y: 26 }, data: {} },
        handleBounds: {
          source: [
            {
              id: "module:src/app:source:right",
              nodeId: "module:src/app",
              x: 284,
              y: 56,
              width: 8,
              height: 8,
              position: Position.Right,
              type: "source",
            },
          ],
          target: null,
        },
        isParent: false,
      },
    };

    expect(resolveHandlePoint(nestedNode, "module:src/app:source:right", "source")).toEqual({
      x: 600,
      y: 246,
      position: Position.Right,
    });
  });

  it("prefers same-side fallback handle or geometric side center when requested handleId is missing", () => {
    const nodeWithLeftFirst = makeInternalNode("m", 100, 50, 200, 100, {
      source: [
        {
          id: "file:a:source:left",
          nodeId: "m",
          x: -4,
          y: 26,
          width: 8,
          height: 8,
          position: Position.Left,
          type: "source",
        },
        {
          id: "file:b:source:right",
          nodeId: "m",
          x: 196,
          y: 76,
          width: 8,
          height: 8,
          position: Position.Right,
          type: "source",
        },
      ],
      target: null,
    });

    expect(resolveHandlePoint(nodeWithLeftFirst, "file:missing:source:right", "source")).toEqual({
      x: 300,
      y: 130,
      position: Position.Right,
    });

    const nodeLeftOnly = makeInternalNode("m2", 100, 50, 200, 100, {
      source: [
        {
          id: "file:a:source:left",
          nodeId: "m2",
          x: -4,
          y: 26,
          width: 8,
          height: 8,
          position: Position.Left,
          type: "source",
        },
      ],
      target: null,
    });

    expect(resolveHandlePoint(nodeLeftOnly, "file:missing:source:right", "source")).toEqual({
      x: 300,
      y: 100,
      position: Position.Right,
    });
  });
});
