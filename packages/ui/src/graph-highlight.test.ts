import { describe, expect, it } from "vitest";
import type { Edge as RFEdge } from "@xyflow/react";
import type { FlumeMapEdgeVisualState } from "./edges/index.js";
import {
  computeFlowPathEdgeIds,
  styleEdgesForFocus,
  type ArchFocusContext,
  type BlastPathHover,
} from "./graph-highlight.js";
import type { PrototypeDataset } from "./types.js";

const emptyArchFocus: ArchFocusContext = {
  connectedModules: new Set<string>(),
  hasModuleDimming: false,
  hasSelection: false,
  archSelectId: null,
  selectedFileId: null,
};

function makeDataset(
  allNodesById: Record<string, { id: string; kind: "file" | "function" | "module"; parentId?: string }>,
): PrototypeDataset {
  return {
    allNodesById,
    modules: [],
    moduleEdges: [],
    graph: { nodes: [], edges: [] },
  } as unknown as PrototypeDataset;
}

function getVisual(edge: RFEdge): FlumeMapEdgeVisualState {
  const data = edge.data as { visual?: FlumeMapEdgeVisualState } | undefined;
  if (!data?.visual) {
    throw new Error(`Expected visual state on edge ${edge.id}`);
  }
  return data.visual;
}

describe("computeFlowPathEdgeIds", () => {
  it("finds all intermediate edges including parallel routes", () => {
    const edges: RFEdge[] = [
      { id: "e1", source: "fileA", sourceHandle: "trackSingularSaleEvent", target: "fileB", targetHandle: "_trackSale" },
      { id: "e2", source: "fileB", sourceHandle: "_trackSale", target: "fileC", targetHandle: "convertCurrency" },
      // Parallel alternate route from trackSingularSaleEvent to convertCurrency
      { id: "e3", source: "fileA", sourceHandle: "trackSingularSaleEvent", target: "fileD", targetHandle: "altHelper" },
      { id: "e4", source: "fileD", sourceHandle: "altHelper", target: "fileC", targetHandle: "convertCurrency" },
      // Dead-end branch and unrelated edge
      { id: "e5", source: "fileB", sourceHandle: "_trackSale", target: "fileE", targetHandle: "deadEnd" },
      { id: "e6", source: "fileX", sourceHandle: "otherA", target: "fileY", targetHandle: "otherB" },
    ];

    const blastPath: BlastPathHover = {
      fromId: "trackSingularSaleEvent",
      toId: "convertCurrency",
      direction: "downstream",
    };

    const ids = computeFlowPathEdgeIds(edges, blastPath, {});
    expect([...ids].sort()).toEqual(["e1", "e2", "e3", "e4"]);
  });

  it("falls back to parentId when an endpoint lives inside a collapsed container", () => {
    const edges: RFEdge[] = [
      { id: "e1", source: "fileA", target: "fileB" },
      { id: "e2", source: "fileB", target: "fileC" },
    ];
    const nodes = {
      fnStart: { kind: "function", parentId: "fileA" },
      fnEnd: { kind: "function", parentId: "fileC" },
    };

    const ids = computeFlowPathEdgeIds(
      edges,
      { fromId: "fnStart", toId: "fnEnd", direction: "downstream" },
      nodes,
    );
    expect([...ids].sort()).toEqual(["e1", "e2"]);
  });

  it("reverses direction for upstream and terminates cleanly on cycles", () => {
    const edges: RFEdge[] = [
      { id: "e1", source: "fileA", sourceHandle: "a", target: "fileB", targetHandle: "b" },
      { id: "e2", source: "fileB", sourceHandle: "b", target: "fileC", targetHandle: "c" },
      // Cycle back from c -> a
      { id: "e3", source: "fileC", sourceHandle: "c", target: "fileA", targetHandle: "a" },
    ];

    const ids = computeFlowPathEdgeIds(
      edges,
      { fromId: "c", toId: "a", direction: "upstream" },
      {},
    );
    expect([...ids].sort()).toEqual(["e1", "e2", "e3"]);
  });
});

describe("styleEdgesForFocus (flow mode)", () => {
  const edges: RFEdge[] = [
    { id: "e1", source: "fileA", sourceHandle: "trackSingularSaleEvent", target: "fileB", targetHandle: "_trackSale" },
    { id: "e2", source: "fileB", sourceHandle: "_trackSale", target: "fileC", targetHandle: "convertCurrency" },
    { id: "e3", source: "fileA", sourceHandle: "otherFn", target: "fileD", targetHandle: "logger" },
    { id: "e4", source: "fileZ", sourceHandle: "unrelatedA", target: "fileW", targetHandle: "unrelatedB" },
  ];

  const dataset = makeDataset({
    fileA: { id: "fileA", kind: "file" },
    fileB: { id: "fileB", kind: "file" },
    fileC: { id: "fileC", kind: "file" },
    fileD: { id: "fileD", kind: "file" },
    fileZ: { id: "fileZ", kind: "file" },
    fileW: { id: "fileW", kind: "file" },
  });

  it("hoveredFunctionId takes precedence over hoveredNodeId and matches only that function's edges", () => {
    const styled = styleEdgesForFocus({
      edges,
      dataset,
      activeEntryPointId: "ep1",
      archFocus: emptyArchFocus,
      selectedNodeId: null,
      hoveredNodeId: "fileA",
      hoveredFileId: null,
      hoveredFunctionId: "trackSingularSaleEvent",
      activeRoleFilter: null,
    });

    const byId = Object.fromEntries(styled.map((e) => [e.id, getVisual(e)]));
    expect(byId.e1.isOutbound).toBe(true);
    expect(byId.e1.isActive).toBe(true);
    expect(byId.e3.isOutbound).toBe(false);
    expect(byId.e3.isActive).toBe(false);
    expect(byId.e4.isActive).toBe(false);
  });

  it("hoveredNodeId without hoveredFunctionId highlights all edges touching the file container", () => {
    const styled = styleEdgesForFocus({
      edges,
      dataset,
      activeEntryPointId: "ep1",
      archFocus: emptyArchFocus,
      selectedNodeId: null,
      hoveredNodeId: "fileA",
      hoveredFileId: null,
      activeRoleFilter: null,
    });

    const byId = Object.fromEntries(styled.map((e) => [e.id, getVisual(e)]));
    expect(byId.e1.isOutbound).toBe(true);
    expect(byId.e1.isActive).toBe(true);
    expect(byId.e3.isOutbound).toBe(true);
    expect(byId.e3.isActive).toBe(true);
    expect(byId.e2.isActive).toBe(false);
    expect(byId.e4.isActive).toBe(false);
  });

  it("blastPath downstream highlights intermediate path edges in outbound color and dims unrelated edges", () => {
    const styled = styleEdgesForFocus({
      edges,
      dataset,
      activeEntryPointId: "ep1",
      archFocus: emptyArchFocus,
      selectedNodeId: null,
      hoveredNodeId: "fileA",
      hoveredFileId: null,
      hoveredFunctionId: "otherFn",
      blastPath: {
        fromId: "trackSingularSaleEvent",
        toId: "convertCurrency",
        direction: "downstream",
      },
      activeRoleFilter: null,
    });

    const byId = Object.fromEntries(styled.map((e) => [e.id, getVisual(e)]));
    for (const id of ["e1", "e2"]) {
      expect(byId[id].isActive).toBe(true);
      expect(byId[id].isDimmed).toBe(false);
      expect(byId[id].isOutbound).toBe(true);
      expect(byId[id].isInbound).toBe(false);
    }
    for (const id of ["e3", "e4"]) {
      expect(byId[id].isActive).toBe(false);
      expect(byId[id].isDimmed).toBe(true);
      expect(byId[id].isOutbound).toBe(false);
    }
  });

  it("blastPath upstream highlights intermediate path edges in inbound color and terminates on cycles", () => {
    const cyclicEdges: RFEdge[] = [
      { id: "c1", source: "fileA", sourceHandle: "a", target: "fileB", targetHandle: "b" },
      { id: "c2", source: "fileB", sourceHandle: "b", target: "fileC", targetHandle: "c" },
      { id: "c3", source: "fileC", sourceHandle: "c", target: "fileB", targetHandle: "b" },
      { id: "c4", source: "fileX", sourceHandle: "x", target: "fileY", targetHandle: "y" },
    ];

    const styled = styleEdgesForFocus({
      edges: cyclicEdges,
      dataset,
      activeEntryPointId: "ep1",
      archFocus: emptyArchFocus,
      selectedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      blastPath: {
        fromId: "c",
        toId: "a",
        direction: "upstream",
      },
      activeRoleFilter: null,
    });

    const byId = Object.fromEntries(styled.map((e) => [e.id, getVisual(e)]));
    for (const id of ["c1", "c2"]) {
      expect(byId[id].isActive).toBe(true);
      expect(byId[id].isDimmed).toBe(false);
      expect(byId[id].isInbound).toBe(true);
      expect(byId[id].isOutbound).toBe(false);
    }
    // c3 goes c -> b, and b can reach c backwards from c (c is reachable from b),
    // while c is reachable forward from a: so c3 is also on a directed walk a -> b -> c -> b -> c.
    expect(byId.c3.isActive).toBe(true);
    expect(byId.c3.isDimmed).toBe(false);
    expect(byId.c3.isInbound).toBe(true);

    expect(byId.c4.isActive).toBe(false);
    expect(byId.c4.isDimmed).toBe(true);
  });
});
