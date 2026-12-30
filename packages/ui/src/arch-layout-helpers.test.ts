import { describe, expect, it } from "vitest";
import type { Edge as RFEdge } from "@xyflow/react";
import {
  updateDynamicEdgeHandles,
  type ArchEdgeData,
  type NodeRect,
} from "./arch-layout-helpers.js";
import { layoutArchitectureMap } from "./flow-layout.js";
import {
  MAX_ANIMATED_EDGES,
  computeArchFocusContext,
  styleEdgesForFocus,
} from "./graph-highlight.js";
import type { FlumeMapEdgeVisualState } from "./edges/index.js";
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
    const otherNode = result.nodes.find((n) => n.type === "moduleNode" && n.id !== expandedId);
    expect(expandedNode?.zIndex).toBe(20);
    expect(otherNode?.zIndex).toBe(10);
    for (const frame of result.nodes.filter((n) => n.type === "folderFrameNode")) {
      expect(frame.zIndex ?? 0).toBeLessThan(10);
    }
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

describe("styleEdgesForFocus animation cap", () => {
  it("animates all active edges when count is <= MAX_ANIMATED_EDGES", () => {
    const dataset = buildPrototypeDataset();
    const modA = dataset.modules[0]!;
    const modB = dataset.modules[1]!;
    const edges = Array.from({ length: MAX_ANIMATED_EDGES }, (_, i) =>
      makeEdge(`e-${i}`, modA.node.id, modB.node.id, {
        sourceHandleBase: modA.node.id,
        targetHandleBase: modB.node.id,
      }),
    );

    const archFocus = computeArchFocusContext(dataset, modA.node.id, null, null);
    const styled = styleEdgesForFocus({
      edges,
      dataset,
      activeEntryPointId: null,
      archFocus,
      selectedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
    });

    expect(styled).toHaveLength(MAX_ANIMATED_EDGES);
    for (const edge of styled) {
      const visual = (edge.data as { visual?: FlumeMapEdgeVisualState } | undefined)?.visual;
      expect(edge.animated).toBe(true);
      expect(edge.className).toBe("tf-edge-animated");
      expect(visual?.isActive).toBe(true);
      expect(visual?.isAnimated).toBe(true);
    }
  });

  it("suppresses bulk animation above MAX_ANIMATED_EDGES except hovered or selected edges", () => {
    const dataset = buildPrototypeDataset();
    const modA = dataset.modules[0]!;
    const modB = dataset.modules[1]!;
    const total = MAX_ANIMATED_EDGES + 5;
    const edges = Array.from({ length: total }, (_, i) =>
      makeEdge(`e-${i}`, modA.node.id, modB.node.id, {
        sourceHandleBase: modA.node.id,
        targetHandleBase: modB.node.id,
      }),
    );

    const archFocus = computeArchFocusContext(dataset, modA.node.id, null, null);
    const styled = styleEdgesForFocus({
      edges,
      dataset,
      activeEntryPointId: null,
      archFocus,
      selectedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      hoveredEdgeId: "e-2",
      selectedEdgeId: "e-7",
      activeRoleFilter: null,
    });

    for (const edge of styled) {
      const visual = (edge.data as { visual?: FlumeMapEdgeVisualState } | undefined)?.visual;
      const shouldAnimate = edge.id === "e-2" || edge.id === "e-7";
      expect(visual?.isActive).toBe(true);
      expect(edge.animated).toBe(shouldAnimate);
      expect(edge.className).toBe(shouldAnimate ? "tf-edge-animated" : undefined);
      expect(visual?.isAnimated).toBe(shouldAnimate);
    }
  });

  it("respects explicit edgeAnimationMode 'auto', 'always', and 'off'", () => {
    const dataset = buildPrototypeDataset();
    const modA = dataset.modules[0]!;
    const modB = dataset.modules[1]!;
    const archFocus = computeArchFocusContext(dataset, modA.node.id, null, null);

    // Above cap: "auto" caps bulk animation, "always" animates all active edges.
    const manyEdges = Array.from({ length: MAX_ANIMATED_EDGES + 5 }, (_, i) =>
      makeEdge(`e-${i}`, modA.node.id, modB.node.id, {
        sourceHandleBase: modA.node.id,
        targetHandleBase: modB.node.id,
      }),
    );

    const autoStyled = styleEdgesForFocus({
      edges: manyEdges,
      dataset,
      activeEntryPointId: null,
      archFocus,
      selectedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      hoveredEdgeId: "e-1",
      activeRoleFilter: null,
      edgeAnimationMode: "auto",
    });
    for (const edge of autoStyled) {
      const visual = (edge.data as { visual?: FlumeMapEdgeVisualState } | undefined)?.visual;
      expect(edge.animated).toBe(edge.id === "e-1");
      expect(visual?.isAnimated).toBe(edge.id === "e-1");
    }

    const alwaysStyled = styleEdgesForFocus({
      edges: manyEdges,
      dataset,
      activeEntryPointId: null,
      archFocus,
      selectedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
      edgeAnimationMode: "always",
    });
    for (const edge of alwaysStyled) {
      const visual = (edge.data as { visual?: FlumeMapEdgeVisualState } | undefined)?.visual;
      expect(visual?.isActive).toBe(true);
      expect(edge.animated).toBe(true);
      expect(edge.className).toBe("tf-edge-animated");
      expect(visual?.isAnimated).toBe(true);
    }

    // Below cap with hovered/selected edge: "off" disables all edge animations.
    const fewEdges = manyEdges.slice(0, 3);
    const offStyled = styleEdgesForFocus({
      edges: fewEdges,
      dataset,
      activeEntryPointId: null,
      archFocus,
      selectedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      hoveredEdgeId: "e-0",
      selectedEdgeId: "e-1",
      activeRoleFilter: null,
      edgeAnimationMode: "off",
    });
    for (const edge of offStyled) {
      const visual = (edge.data as { visual?: FlumeMapEdgeVisualState } | undefined)?.visual;
      expect(visual?.isActive).toBe(true);
      expect(edge.animated).toBe(false);
      expect(edge.className).toBeUndefined();
      expect(visual?.isAnimated).toBe(false);
    }
  });
});

describe("overflow edge bundling in styleEdgesForFocus", () => {
  it("bundles multiple edges sharing a :below:source: anchor pair with count label and merged files", () => {
    const dataset = buildPrototypeDataset();
    const modA = dataset.modules[0]!;
    const modB = dataset.modules[1]!;
    const fileA1 = `${modA.node.id}/below-1.ts`;
    const fileA2 = `${modA.node.id}/below-2.ts`;
    const fileA3 = `${modA.node.id}/below-3.ts`;
    const fileB1 = `${modB.node.id}/target-1.ts`;
    const fileB2 = `${modB.node.id}/target-2.ts`;

    const edges: RFEdge[] = [
      {
        ...makeEdge("e-below-1", modA.node.id, modB.node.id, {
          sourceHandleBase: fileA1,
          targetHandleBase: fileB1,
          sourceFile: fileA1,
          targetFile: fileB1,
          sourceFiles: [fileA1],
          targetFiles: [fileB1],
        }),
        sourceHandle: `${modA.node.id}:below:source:right`,
        targetHandle: `${modB.node.id}:target:left`,
      },
      {
        ...makeEdge("e-below-2", modA.node.id, modB.node.id, {
          sourceHandleBase: fileA2,
          targetHandleBase: fileB1,
          sourceFile: fileA2,
          targetFile: fileB1,
          sourceFiles: [fileA2, fileA3],
          targetFiles: [fileB1, fileB2],
        }),
        sourceHandle: `${modA.node.id}:below:source:right`,
        targetHandle: `${modB.node.id}:target:left`,
      },
    ];

    const archFocus = computeArchFocusContext(dataset, null, null, null);
    const styled = styleEdgesForFocus({
      edges,
      dataset,
      activeEntryPointId: null,
      archFocus,
      selectedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
    });

    expect(styled).toHaveLength(1);
    const bundled = styled[0]!;
    const expectedKey = `${modA.node.id}::${modA.node.id}:below:source:right::${modB.node.id}::${modB.node.id}:target:left`;
    expect(bundled.id).toBe(`bundle:${expectedKey}`);
    const data = bundled.data as ArchEdgeData & { label?: string; offset?: number };
    expect(data.label).toBe("2");
    expect(data.offset).toBe(0);
    expect(data.sourceFiles).toEqual([fileA1, fileA2, fileA3]);
    expect(data.targetFiles).toEqual([fileB1, fileB2]);
  });

  it("leaves a single overflow edge and normal visible file-to-file edges unbundled", () => {
    const dataset = buildPrototypeDataset();
    const modA = dataset.modules[0]!;
    const modB = dataset.modules[1]!;
    const fileAbove = modA.files[0]!.id;
    const fileVis1 = modA.files[1]?.id ?? `${modA.node.id}/vis-1.ts`;
    const fileVis2 = modA.files[2]?.id ?? `${modA.node.id}/vis-2.ts`;
    const fileB1 = modB.files[0]!.id;

    const edges: RFEdge[] = [
      {
        ...makeEdge("e-single-above", modA.node.id, modB.node.id, {
          sourceHandleBase: fileAbove,
          targetHandleBase: fileB1,
          sourceFile: fileAbove,
          targetFile: fileB1,
        }),
        sourceHandle: `${modA.node.id}:above:source:right`,
        targetHandle: `${fileB1}:target:left`,
        label: "custom",
      },
      // Two identical normal file-to-file handles: must NOT be bundled.
      makeEdge("e-normal-1", modA.node.id, modB.node.id, {
        sourceHandleBase: fileVis1,
        targetHandleBase: fileB1,
        sourceFile: fileVis1,
        targetFile: fileB1,
      }),
      {
        ...makeEdge("e-normal-2", modA.node.id, modB.node.id, {
          sourceHandleBase: fileVis2,
          targetHandleBase: fileB1,
          sourceFile: fileVis2,
          targetFile: fileB1,
        }),
        sourceHandle: `${fileVis1}:source:right`,
        targetHandle: `${fileB1}:target:left`,
      },
    ];

    const archFocus = computeArchFocusContext(dataset, null, null, null);
    const styled = styleEdgesForFocus({
      edges,
      dataset,
      activeEntryPointId: null,
      archFocus,
      selectedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
    });

    expect(styled.map((e) => e.id)).toEqual(["e-single-above", "e-normal-1", "e-normal-2"]);
    expect((styled[0]?.data as { label?: string } | undefined)?.label).toBe("custom");
  });

  it("combines active/cycle/dimmed flags and applies MAX_ANIMATED_EDGES after bundling", () => {
    const dataset = buildPrototypeDataset();
    const modA = dataset.modules[0]!;
    const modB = dataset.modules[1]!;
    const fileB1 = modB.files[0]!.id;
    const fileSelected = modA.files[0]!.id;
    const fileOther = `${modA.node.id}/other.ts`;

    // Two overflow edges sharing handles: one is cycle + matches selection, one would be dimmed.
    const count = MAX_ANIMATED_EDGES + 10;
    const edges: RFEdge[] = Array.from({ length: count }, (_, i) => ({
      ...makeEdge(`e-ov-${i}`, modA.node.id, modB.node.id, {
        sourceHandleBase: i === 0 ? fileSelected : fileOther,
        targetHandleBase: fileB1,
        sourceFile: i === 0 ? fileSelected : `${fileOther}-${i}`,
        targetFile: fileB1,
        isCycle: i === 1,
      }),
      sourceHandle: `${modA.node.id}:below:source:right`,
      targetHandle: `${modB.node.id}:below:target:left`,
    }));

    const archFocus = computeArchFocusContext(dataset, null, fileSelected, null);
    const styled = styleEdgesForFocus({
      edges,
      dataset,
      activeEntryPointId: null,
      archFocus,
      selectedNodeId: fileSelected,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
      edgeAnimationMode: "auto",
    });

    expect(styled).toHaveLength(1);
    const bundled = styled[0]!;
    const data = bundled.data as ArchEdgeData & {
      label?: string;
      visual?: FlumeMapEdgeVisualState;
    };
    expect(data.label).toBe(String(count));
    expect(data.visual?.isCycle).toBe(true);
    expect(data.visual?.isOutbound).toBe(true);
    expect(data.visual?.isActive).toBe(true);
    expect(data.visual?.isDimmed).toBe(false);
    // Bundled count is 1 (<= MAX_ANIMATED_EDGES), so auto mode animates it.
    expect(bundled.animated).toBe(true);
    expect(data.visual?.isAnimated).toBe(true);

    // Direct hover on the bundle ID keeps it highlighted and un-dimmed.
    const hoveredStyled = styleEdgesForFocus({
      edges,
      dataset,
      activeEntryPointId: null,
      archFocus: computeArchFocusContext(dataset, null, null, null),
      selectedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      hoveredEdgeId: bundled.id,
      activeRoleFilter: null,
    });
    const hoveredVisual = (
      hoveredStyled[0]?.data as { visual?: FlumeMapEdgeVisualState } | undefined
    )?.visual;
    expect(hoveredVisual?.isHovered).toBe(true);
    expect(hoveredVisual?.isActive).toBe(true);
    expect(hoveredVisual?.isDimmed).toBe(false);
  });
});
