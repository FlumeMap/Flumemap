import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type Graph } from "@traceflow/core/schema";
import { walkFileGraph } from "./graph-walk.js";
import type { PrototypeDataset } from "./types.js";

function buildChainDataset(): PrototypeDataset {
  const graph: Graph = {
    metadata: {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: "2026-12-15T13:00:00.000Z",
      frameworks: ["express"],
      resolutionStats: { totalImports: 5, resolvedImports: 5 },
    },
    nodes: [
      { id: "module:src", kind: "module" },
      { id: "file:src/a.ts", kind: "file", role: "api_endpoint", parentId: "module:src" },
      { id: "file:src/b.ts", kind: "file", role: "service", parentId: "module:src" },
      { id: "file:src/c.ts", kind: "file", role: "repository", parentId: "module:src" },
      { id: "file:src/d.ts", kind: "file", role: "utility", parentId: "module:src" },
      { id: "file:src/e.ts", kind: "file", role: "model", parentId: "module:src" },
      { id: "fn:src/a.ts#runA", kind: "function", parentId: "file:src/a.ts" },
      { id: "fn:src/b.ts#runB", kind: "function", parentId: "file:src/b.ts" },
    ],
    edges: [
      // a -> b -> c -> d -> e (plus a cycle e -> b to test visited guard)
      { kind: "calls", from: "fn:src/a.ts#runA", to: "fn:src/b.ts#runB" },
      { kind: "imports", from: "file:src/b.ts", to: "file:src/c.ts" },
      { kind: "imports", from: "file:src/c.ts", to: "file:src/d.ts" },
      { kind: "imports", from: "file:src/d.ts", to: "file:src/e.ts" },
      { kind: "imports", from: "file:src/e.ts", to: "file:src/b.ts" },
    ],
  };

  const allNodesById: PrototypeDataset["allNodesById"] = {};
  for (const node of graph.nodes) {
    allNodesById[node.id] = node;
  }

  return {
    repoName: "test-repo",
    graph,
    modules: [],
    moduleEdges: [],
    functionMeta: {},
    issues: [],
    entryPoints: [],
    allNodesById,
  };
}

describe("walkFileGraph", () => {
  it("walks outbound dependency chain with step1, step2, and +N further out", () => {
    const dataset = buildChainDataset();
    const res = walkFileGraph({
      dataset,
      startFileId: "file:src/a.ts",
      direction: "outbound",
    });

    expect(res.step1.map((e) => e.fileId)).toEqual(["file:src/b.ts"]);
    expect(res.step2.map((e) => e.fileId)).toEqual(["file:src/c.ts"]);
    // d.ts (depth 3) and e.ts (depth 4) are beyond maxDepth=2
    expect(res.furtherOutCount).toBe(2);
  });

  it("walks inbound blast radius with step1, step2, and +N further out", () => {
    const dataset = buildChainDataset();
    const res = walkFileGraph({
      dataset,
      startFileId: "file:src/e.ts",
      direction: "inbound",
    });

    expect(res.step1.map((e) => e.fileId)).toEqual(["file:src/d.ts"]);
    expect(res.step2.map((e) => e.fileId)).toEqual(["file:src/c.ts"]);
    // b.ts (depth 3) and a.ts (depth 4) are beyond maxDepth=2
    expect(res.furtherOutCount).toBe(2);
  });

  it("respects custom maxDepth and does not loop on cycles", () => {
    const dataset = buildChainDataset();
    const res = walkFileGraph({
      dataset,
      startFileId: "file:src/b.ts",
      direction: "outbound",
      maxDepth: 1,
    });

    expect(res.step1.map((e) => e.fileId)).toEqual(["file:src/c.ts"]);
    expect(res.step2).toEqual([]);
    // d.ts and e.ts are beyond maxDepth=1; b.ts is startFileId so excluded
    expect(res.furtherOutCount).toBe(2);
  });

  it("returns empty result for unknown or non-file node ids", () => {
    const dataset = buildChainDataset();
    expect(
      walkFileGraph({
        dataset,
        startFileId: "module:src",
        direction: "outbound",
      }),
    ).toEqual({ step1: [], step2: [], furtherOutCount: 0 });

    expect(
      walkFileGraph({
        dataset,
        startFileId: "file:missing.ts",
        direction: "inbound",
      }),
    ).toEqual({ step1: [], step2: [], furtherOutCount: 0 });
  });
});
