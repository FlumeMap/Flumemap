import type { Edge as RFEdge } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { buildPrototypeDataset } from "../__fixtures__/mock-data.js";
import {
  computeArchFocusContext,
  styleEdgesForFocus,
} from "../graph-highlight.js";
import type { ArchEdgeData } from "../arch-layout-helpers.js";

function makeOverflowEdges(modAId: string, modBId: string): RFEdge[] {
  const fileA1 = `${modAId}/below-1.ts`;
  const fileA2 = `${modAId}/below-2.ts`;
  const fileB1 = `${modBId}/target-1.ts`;

  return [
    {
      id: "e-below-1",
      source: modAId,
      target: modBId,
      sourceHandle: `${modAId}:below:source:right`,
      targetHandle: `${modBId}:target:left`,
      data: {
        sourceHandleBase: fileA1,
        targetHandleBase: fileB1,
        sourceFile: fileA1,
        targetFile: fileB1,
        sourceFiles: [fileA1],
        targetFiles: [fileB1],
      } satisfies Partial<ArchEdgeData>,
    },
    {
      id: "e-below-2",
      source: modAId,
      target: modBId,
      sourceHandle: `${modAId}:below:source:right`,
      targetHandle: `${modBId}:target:left`,
      data: {
        sourceHandleBase: fileA2,
        targetHandleBase: fileB1,
        sourceFile: fileA2,
        targetFile: fileB1,
        sourceFiles: [fileA2],
        targetFiles: [fileB1],
      } satisfies Partial<ArchEdgeData>,
    },
  ];
}

describe("styleEdgesForFocus bundleOverflowEdges option", () => {
  it("bundles overflow edges by default when option is omitted", () => {
    const dataset = buildPrototypeDataset();
    const modA = dataset.modules[0]!;
    const modB = dataset.modules[1]!;
    const edges = makeOverflowEdges(modA.node.id, modB.node.id);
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
    expect(styled[0]!.id).toMatch(/^bundle:/);
    expect((styled[0]!.data as ArchEdgeData & { label?: string }).label).toBe("2");
  });

  it("bundles overflow edges when bundleOverflowEdges is true", () => {
    const dataset = buildPrototypeDataset();
    const modA = dataset.modules[0]!;
    const modB = dataset.modules[1]!;
    const edges = makeOverflowEdges(modA.node.id, modB.node.id);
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
      bundleOverflowEdges: true,
    });

    expect(styled).toHaveLength(1);
    expect(styled[0]!.id).toMatch(/^bundle:/);
  });

  it("keeps individual overflow edges unbundled when bundleOverflowEdges is false", () => {
    const dataset = buildPrototypeDataset();
    const modA = dataset.modules[0]!;
    const modB = dataset.modules[1]!;
    const edges = makeOverflowEdges(modA.node.id, modB.node.id);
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
      bundleOverflowEdges: false,
    });

    expect(styled).toHaveLength(2);
    expect(styled.map((e) => e.id)).toEqual(["e-below-1", "e-below-2"]);
  });
});
