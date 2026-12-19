import type { Edge as RFEdge } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import {
  applyBidirectionalOffsets,
  resolveEdgeFocusContext,
} from "./edge-focus-helpers.js";

describe("applyBidirectionalOffsets", () => {
  const baseEdges: RFEdge[] = [
    { id: "ab", source: "module:a", target: "module:b", data: { label: "2" } },
    { id: "ba", source: "module:b", target: "module:a", data: { label: "1" } },
    { id: "ac", source: "module:a", target: "module:c", data: { label: "1" } },
  ];

  it("populates non-zero offsets on opposite-direction pairs when enabled", () => {
    const withOffsets = applyBidirectionalOffsets(baseEdges, true);
    expect((withOffsets[0]?.data as { offset?: number }).offset).toBe(-18);
    expect((withOffsets[1]?.data as { offset?: number }).offset).toBe(18);
    expect((withOffsets[2]?.data as { offset?: number }).offset).toBe(0);
  });

  it("resets offsets to 0 when disabled", () => {
    const withOffsets = applyBidirectionalOffsets(baseEdges, true);
    const cleared = applyBidirectionalOffsets(withOffsets, false);
    for (const edge of cleared) {
      expect((edge.data as { offset?: number }).offset).toBe(0);
    }
  });
});

describe("resolveEdgeFocusContext", () => {
  const edges: RFEdge[] = [
    { id: "e1", source: "module:a", target: "module:b" },
    { id: "e2", source: "module:b", target: "module:c" },
    { id: "e3", source: "module:d", target: "module:e" },
  ];

  it("returns union of candidate endpoints when context menu is open without hover", () => {
    const ctx = resolveEdgeFocusContext(edges, null, "e3", {
      position: { x: 10, y: 10 },
      edges: [edges[0]!, edges[1]!],
    });
    expect(ctx.contextMenuEdgeIds).toEqual(new Set(["e1", "e2"]));
    expect(ctx.edgeEndpoints).toEqual(new Set(["module:a", "module:b", "module:c"]));
  });

  it("narrows endpoints to the hovered candidate while keeping contextMenuEdgeIds", () => {
    const ctx = resolveEdgeFocusContext(edges, "e2", null, {
      position: { x: 10, y: 10 },
      edges: [edges[0]!, edges[1]!],
    });
    expect(ctx.contextMenuEdgeIds).toEqual(new Set(["e1", "e2"]));
    expect(ctx.edgeEndpoints).toEqual(new Set(["module:b", "module:c"]));
  });
});
