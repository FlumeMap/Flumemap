import { Position } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import {
  MAX_EDGE_OFFSET,
  computeBidirectionalOffsets,
  getOffsetBezierPath,
} from "./bidirectional-offset.js";

describe("computeBidirectionalOffsets", () => {
  it("returns an empty map for empty input", () => {
    expect(computeBidirectionalOffsets([])).toEqual(new Map());
  });

  it("assigns 0 offset to singleton edges", () => {
    const offsets = computeBidirectionalOffsets([
      { id: "e1", source: "a", target: "b" },
      { id: "e2", source: "b", target: "c" },
    ]);
    expect(offsets.get("e1")).toBe(0);
    expect(offsets.get("e2")).toBe(0);
  });

  it("assigns symmetric ±18 px offsets to parallel same-direction edges", () => {
    const offsets = computeBidirectionalOffsets([
      { id: "e1", source: "a", target: "b" },
      { id: "e2", source: "a", target: "b" },
    ]);
    expect(offsets.get("e1")).toBe(-18);
    expect(offsets.get("e2")).toBe(18);
  });

  it("separates opposite-direction A <-> B pairs by 27 px mid-curve while keeping endpoints anchored", () => {
    const offsets = computeBidirectionalOffsets([
      { id: "ab", source: "a", target: "b" },
      { id: "ba", source: "b", target: "a" },
    ]);

    const [abPath, abLabelX, abLabelY] = getOffsetBezierPath({
      sourceX: 0,
      sourceY: 0,
      sourcePosition: Position.Right,
      targetX: 200,
      targetY: 0,
      targetPosition: Position.Left,
      offset: offsets.get("ab"),
    });
    const [baPath, baLabelX, baLabelY] = getOffsetBezierPath({
      sourceX: 200,
      sourceY: 0,
      sourcePosition: Position.Left,
      targetX: 0,
      targetY: 0,
      targetPosition: Position.Right,
      offset: offsets.get("ba"),
    });

    expect(abPath).toMatch(/^M0,0 C.* 200,0$/);
    expect(baPath).toMatch(/^M200,0 C.* 0,0$/);
    expect(abLabelX).toBeCloseTo(100, 5);
    expect(baLabelX).toBeCloseTo(100, 5);
    expect(Math.abs(abLabelY - baLabelY)).toBeCloseTo(27, 5);
    expect(abLabelY).toBeCloseTo(-13.5, 5);
    expect(baLabelY).toBeCloseTo(13.5, 5);
  });

  it("separates mixed parallel and opposite edges into distinct lanes", () => {
    const offsets = computeBidirectionalOffsets([
      { id: "ab-2", source: "a", target: "b" },
      { id: "ba-1", source: "b", target: "a" },
      { id: "ab-1", source: "a", target: "b" },
    ]);

    const ys = [
      getOffsetBezierPath({
        sourceX: 0,
        sourceY: 0,
        sourcePosition: Position.Right,
        targetX: 200,
        targetY: 0,
        targetPosition: Position.Left,
        offset: offsets.get("ab-1"),
      })[2],
      getOffsetBezierPath({
        sourceX: 0,
        sourceY: 0,
        sourcePosition: Position.Right,
        targetX: 200,
        targetY: 0,
        targetPosition: Position.Left,
        offset: offsets.get("ab-2"),
      })[2],
      getOffsetBezierPath({
        sourceX: 200,
        sourceY: 0,
        sourcePosition: Position.Left,
        targetX: 0,
        targetY: 0,
        targetPosition: Position.Right,
        offset: offsets.get("ba-1"),
      })[2],
    ].sort((a, b) => a - b);

    expect(ys[0]).toBeCloseTo(-27, 5);
    expect(ys[1]).toBeCloseTo(0, 5);
    expect(ys[2]).toBeCloseTo(27, 5);
  });

  it("caps parallel edge offsets within ±MAX_EDGE_OFFSET so high-degree hubs never form wild loops", () => {
    const edges = Array.from({ length: 20 }, (_, i) => ({
      id: `e-${String(i).padStart(2, "0")}`,
      source: "src/app",
      target: "src/components",
    }));
    const offsets = computeBidirectionalOffsets(edges);
    const values = edges.map((e) => offsets.get(e.id)!);

    expect(Math.min(...values)).toBeCloseTo(-MAX_EDGE_OFFSET, 5);
    expect(Math.max(...values)).toBeCloseTo(MAX_EDGE_OFFSET, 5);
    expect(new Set(values.map((v) => v.toFixed(4))).size).toBe(20);
  });
});

describe("getOffsetBezierPath", () => {
  it("delegates cleanly when offset is 0 or edge is degenerate", () => {
    const [pathZero, lxZero, lyZero] = getOffsetBezierPath({
      sourceX: 10,
      sourceY: 20,
      targetX: 110,
      targetY: 20,
      offset: 0,
    });
    expect(pathZero).toMatch(/^M10,20 C/);
    expect(lxZero).toBeCloseTo(60, 5);
    expect(lyZero).toBeCloseTo(20, 5);

    const [pathDegenerate, lxDeg, lyDeg] = getOffsetBezierPath({
      sourceX: 50,
      sourceY: 50,
      targetX: 50,
      targetY: 50,
      offset: 14,
    });
    expect(pathDegenerate).toMatch(/^M50,50 C/);
    expect(Number.isFinite(lxDeg)).toBe(true);
    expect(Number.isFinite(lyDeg)).toBe(true);
  });

  it("enforces at least 64 px horizontal lead-in/lead-out and scales with vertical drop for stacked Left/Right boxes", () => {
    const [path, labelX, labelY] = getOffsetBezierPath({
      sourceX: 100,
      sourceY: 20,
      sourcePosition: Position.Right,
      targetX: 112,
      targetY: 220,
      targetPosition: Position.Left,
      offset: 0,
    });

    // lead = max(64, |112 - 100| * 0.5, min(130, |220 - 20| * 0.35)) = max(64, 6, 70) = 70
    // c1 = (170, 20), c2 = (42, 220)
    expect(path).toBe("M100,20 C170,20 42,220 112,220");
    // t = 0.5: 0.125*100 + 0.375*170 + 0.375*42 + 0.125*112 = 106
    expect(labelX).toBeCloseTo(106, 5);
    expect(labelY).toBeCloseTo(120, 5);

    const [tallPath] = getOffsetBezierPath({
      sourceX: 100,
      sourceY: 0,
      sourcePosition: Position.Right,
      targetX: 110,
      targetY: 500,
      targetPosition: Position.Left,
      offset: 0,
    });
    // lead = max(64, 5, min(130, 500 * 0.35)) = 130
    expect(tallPath).toBe("M100,0 C230,0 -20,500 110,500");
  });

  it("respects Right->Right and Left->Left directions and scales lead for wide gaps", () => {
    const [sameSidePath, sameSideLabelX, sameSideLabelY] = getOffsetBezierPath({
      sourceX: 100,
      sourceY: 0,
      sourcePosition: Position.Right,
      targetX: 110,
      targetY: 160,
      targetPosition: Position.Right,
    });
    // lead = max(64, 5, min(130, 160 * 0.35)) = 64, c1 = (164, 0), c2 = (174, 160)
    expect(sameSidePath).toBe("M100,0 C164,0 174,160 110,160");
    expect(sameSideLabelX).toBeCloseTo(153, 5);
    expect(sameSideLabelY).toBeCloseTo(80, 5);

    const [widePath] = getOffsetBezierPath({
      sourceX: 0,
      sourceY: 0,
      sourcePosition: Position.Left,
      targetX: -200,
      targetY: 40,
      targetPosition: Position.Right,
    });
    // lead = max(64, 200 * 0.5, min(130, 40 * 0.35)) = 100
    expect(widePath).toBe("M0,0 C-100,0 -100,40 -200,40");
  });

  it("applies offset only to control-point Y coordinates while keeping endpoints anchored", () => {
    const [path, labelX, labelY] = getOffsetBezierPath({
      sourceX: 100,
      sourceY: 0,
      sourcePosition: Position.Right,
      targetX: 100,
      targetY: 100,
      targetPosition: Position.Left,
      offset: 18,
    });

    // Endpoints stay anchored at (100, 0) and (100, 100); lead = max(64, 0, 35) = 64
    // c1 = (164, 18), c2 = (36, 118)
    expect(path).toBe("M100,0 C164,18 36,118 100,100");
    expect(labelX).toBeCloseTo(100, 5);
    expect(labelY).toBeCloseTo(63.5, 5);
  });

  it("keeps non-horizontal edge endpoints anchored even when offset is non-zero", () => {
    const [path] = getOffsetBezierPath({
      sourceX: 20,
      sourceY: 40,
      sourcePosition: Position.Bottom,
      targetX: 120,
      targetY: 240,
      targetPosition: Position.Top,
      offset: 18,
    });

    expect(path).toMatch(/^M20,40 C.* 120,240$/);
  });
});
