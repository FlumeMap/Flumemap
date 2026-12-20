import { describe, expect, it } from "vitest";
import type { Edge as RFEdge } from "@xyflow/react";
import {
  updateDynamicEdgeHandles,
  type ArchEdgeData,
  type NodeRect,
} from "./arch-layout-helpers.js";
import { layoutArchitectureMap } from "./flow-layout.js";
import { computeArchFocusContext, styleEdgesForFocus } from "./graph-highlight.js";
import { buildPrototypeDataset } from "./__fixtures__/mock-data.js";

function makeEdge(
  id: string,
  source: string,
  target: string,
  data: ArchEdgeData,
): RFEdge {
  return {
    id,
    source,
    target,
    sourceHandle: `${data.sourceHandleBase ?? source}:source:right`,
    targetHandle: `${data.targetHandleBase ?? target}:target:left`,
    data: data as unknown as Record<string, unknown>,
  };
}

describe("updateDynamicEdgeHandles", () => {
  it("routes via per-file left/right handles even when nodes overlap horizontally or are vertically separated", () => {
    const edge = makeEdge("e1", "module:a", "module:b", {
      sourceHandleBase: "file:a/1.ts",
      targetHandleBase: "file:b/1.ts",
    });

    // Horizontally overlapping (targetCenterX=184 >= sourceCenterX=144) and B is below A
    const rectById = new Map<string, NodeRect>([
      ["module:a", { x: 0, y: 0, width: 288, height: 150 }],
      ["module:b", { x: 40, y: 240, width: 288, height: 150 }],
    ]);

    const [routed] = updateDynamicEdgeHandles([edge], rectById);
    expect(routed?.sourceHandle).toBe("file:a/1.ts:source:right");
    expect(routed?.targetHandle).toBe("file:b/1.ts:target:left");

    // Target to the left of source (targetCenterX < sourceCenterX)
    const backwardRects = new Map<string, NodeRect>([
      ["module:a", { x: 318, y: 300, width: 288, height: 150 }],
      ["module:b", { x: 0, y: 0, width: 288, height: 150 }],
    ]);

    const [backward] = updateDynamicEdgeHandles([edge], backwardRects);
    expect(backward?.sourceHandle).toBe("file:a/1.ts:source:left");
    expect(backward?.targetHandle).toBe("file:b/1.ts:target:right");
  });

  it("keeps left/right routing when nodes are separated horizontally", () => {
    const edge = makeEdge("e1", "module:a", "module:b", {
      sourceHandleBase: "file:a/1.ts",
      targetHandleBase: "file:b/1.ts",
    });

    const rectById = new Map<string, NodeRect>([
      ["module:a", { x: 0, y: 0, width: 288, height: 150 }],
      ["module:b", { x: 360, y: 240, width: 288, height: 150 }],
    ]);

    const [routed] = updateDynamicEdgeHandles([edge], rectById);
    expect(routed?.sourceHandle).toBe("file:a/1.ts:source:right");
    expect(routed?.targetHandle).toBe("file:b/1.ts:target:left");
  });
});

describe("Phase 3 in-place expansion and scroll-windowed edge re-anchoring", () => {
  it("renders expanded module in-place without expandedFileNode and sets zIndex 20/10/0", async () => {
    const dataset = buildPrototypeDataset();
    const expandedId = dataset.modules[0]!.node.id;
    const result = await layoutArchitectureMap({
      dataset,
      expandedModuleId: expandedId,
    });

    expect(result.nodes.some((n) => n.type === "expandedFileNode")).toBe(false);
    const expandedNode = result.nodes.find((n) => n.id === expandedId);
    const otherNode = result.nodes.find((n) => n.id !== expandedId);
    expect(expandedNode?.zIndex).toBe(20);
    expect(otherNode?.zIndex).toBe(10);
    for (const edge of result.edges) {
      expect(edge.zIndex).toBe(0);
    }
  });

  it("re-anchors edges for above/below files without hiding them and restores handles when visible", () => {
    const dataset = buildPrototypeDataset();
    const modA = dataset.modules[0]!;
    const modB = dataset.modules[1]!;
    const fileAbove = modA.files[0]!.id;
    const fileVisible = modA.files[1]?.id ?? `${fileAbove}-vis`;
    const fileBelow = modA.files[2]?.id ?? `${fileAbove}-below`;
    const fileB1 = modB.files[0]!.id;

    const edges: RFEdge[] = [
      makeEdge("e-visible", modA.node.id, modB.node.id, {
        sourceHandleBase: fileVisible,
        targetHandleBase: fileB1,
        sourceFile: fileVisible,
        targetFile: fileB1,
      }),
      makeEdge("e-above-out-right", modA.node.id, modB.node.id, {
        sourceHandleBase: fileAbove,
        targetHandleBase: fileB1,
        sourceFile: fileAbove,
        targetFile: fileB1,
      }),
      {
        ...makeEdge("e-below-in-right", modB.node.id, modA.node.id, {
          sourceHandleBase: fileB1,
          targetHandleBase: fileBelow,
          sourceFile: fileB1,
          targetFile: fileBelow,
        }),
        sourceHandle: `${fileB1}:source:left`,
        targetHandle: `${fileBelow}:target:right`,
      },
    ];

    const archFocus = computeArchFocusContext(dataset, null, fileAbove, null);
    const styled = styleEdgesForFocus({
      edges,
      dataset,
      activeEntryPointId: null,
      archFocus,
      selectedNodeId: fileAbove,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
      expandedModuleId: modA.node.id,
      expandedScrollWindow: {
        moduleId: modA.node.id,
        aboveFileIds: new Set([fileAbove]),
        visibleFileIds: new Set([fileVisible]),
        belowFileIds: new Set([fileBelow]),
      },
    });

    const visEdge = styled.find((e) => e.id === "e-visible");
    const aboveEdge = styled.find((e) => e.id === "e-above-out-right");
    const belowEdge = styled.find((e) => e.id === "e-below-in-right");

    expect(visEdge?.hidden).toBe(false);
    expect(visEdge?.sourceHandle).toBe(`${fileVisible}:source:right`);

    expect(aboveEdge?.hidden).toBe(false);
    expect(aboveEdge?.sourceHandle).toBe(`${modA.node.id}:above:source:right`);
    expect(aboveEdge?.targetHandle).toBe(`${fileB1}:target:left`);
    expect(aboveEdge?.style?.stroke).toBe("#f59e0b");

    expect(belowEdge?.hidden).toBe(false);
    expect(belowEdge?.targetHandle).toBe(`${modA.node.id}:below:target:right`);
    expect(belowEdge?.sourceHandle).toBe(`${fileB1}:source:left`);

    // Scrolling back so fileAbove is now visible restores its per-file handle.
    const restyled = styleEdgesForFocus({
      edges: styled,
      dataset,
      activeEntryPointId: null,
      archFocus,
      selectedNodeId: fileAbove,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
      expandedModuleId: modA.node.id,
      expandedScrollWindow: {
        moduleId: modA.node.id,
        aboveFileIds: new Set(),
        visibleFileIds: new Set([fileAbove, fileVisible]),
        belowFileIds: new Set([fileBelow]),
      },
    });

    expect(restyled.find((e) => e.id === "e-above-out-right")?.sourceHandle).toBe(
      `${fileAbove}:source:right`,
    );

    // Repeating with identical focus inputs reuses the exact edge array and objects.
    const unchanged = styleEdgesForFocus({
      edges: restyled,
      dataset,
      activeEntryPointId: null,
      archFocus,
      selectedNodeId: fileAbove,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
      expandedModuleId: modA.node.id,
      expandedScrollWindow: {
        moduleId: modA.node.id,
        aboveFileIds: new Set(),
        visibleFileIds: new Set([fileAbove, fileVisible]),
        belowFileIds: new Set([fileBelow]),
      },
    });
    expect(unchanged).toBe(restyled);
  });
});
