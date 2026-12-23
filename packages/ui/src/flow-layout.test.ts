import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type Edge, type Graph, type UnresolvedReference } from "@flumemap/core/schema";
import { layoutEntryPointFlow } from "./flow-layout.js";
import type { PrototypeDataset } from "./types.js";

function buildDataset(
  nodes: Graph["nodes"],
  edges: Edge[],
  unresolved: UnresolvedReference[] = [],
): PrototypeDataset {
  const graph: Graph = {
    metadata: {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: "2026-12-23T14:00:00.000Z",
      frameworks: ["express"],
      resolutionStats: { totalImports: edges.length, resolvedImports: edges.length },
    },
    nodes,
    edges,
    unresolved,
  };

  const allNodesById: PrototypeDataset["allNodesById"] = {};
  for (const node of nodes) {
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

describe("layoutEntryPointFlow", () => {
  it("sets isFlowEdge: true on returned flow edges", async () => {
    const dataset = buildDataset(
      [
        { id: "ep:get-users", kind: "entry_point", label: "GET /users" },
        { id: "file:src/a.ts", kind: "file", role: "api_endpoint" },
        { id: "fn:src/a.ts#handle", kind: "function", parentId: "file:src/a.ts" },
      ],
      [{ kind: "handles", from: "ep:get-users", to: "fn:src/a.ts#handle" }],
    );

    const res = await layoutEntryPointFlow({
      dataset,
      entryPointId: "ep:get-users",
      viewMode: "code",
      depthCap: 5,
    });

    expect(res.edges).toHaveLength(1);
    expect((res.edges[0].data as { isFlowEdge?: boolean; isCycle?: boolean }).isFlowEdge).toBe(true);
    expect((res.edges[0].data as { isFlowEdge?: boolean; isCycle?: boolean }).isCycle).toBe(false);
  });

  it("produces zero cycle edges for a diamond DAG", async () => {
    const dataset = buildDataset(
      [
        { id: "ep:root", kind: "entry_point", label: "GET /diamond" },
        { id: "file:src/a.ts", kind: "file", role: "service" },
        { id: "file:src/b.ts", kind: "file", role: "service" },
        { id: "file:src/c.ts", kind: "file", role: "utility" },
        { id: "fn:src/a.ts#a", kind: "function", parentId: "file:src/a.ts" },
        { id: "fn:src/b.ts#b", kind: "function", parentId: "file:src/b.ts" },
        { id: "fn:src/c.ts#c", kind: "function", parentId: "file:src/c.ts" },
      ],
      [
        { kind: "handles", from: "ep:root", to: "fn:src/a.ts#a" },
        { kind: "handles", from: "ep:root", to: "fn:src/b.ts#b" },
        { kind: "calls", from: "fn:src/a.ts#a", to: "fn:src/c.ts#c" },
        { kind: "calls", from: "fn:src/b.ts#b", to: "fn:src/c.ts#c" },
      ],
    );

    const res = await layoutEntryPointFlow({
      dataset,
      entryPointId: "ep:root",
      viewMode: "code",
      depthCap: 5,
    });

    expect(res.edges).toHaveLength(4);
    expect(res.cycleEdgeIds.size).toBe(0);
    expect(res.edges.every((e) => (e.data as { isCycle?: boolean }).isCycle === false)).toBe(true);
  });

  it("marks only the true back-edge as isCycle in a cycle A -> B -> A", async () => {
    const dataset = buildDataset(
      [
        { id: "ep:loop", kind: "entry_point", label: "GET /loop" },
        { id: "file:src/a.ts", kind: "file", role: "service" },
        { id: "file:src/b.ts", kind: "file", role: "service" },
        { id: "fn:src/a.ts#a", kind: "function", parentId: "file:src/a.ts" },
        { id: "fn:src/b.ts#b", kind: "function", parentId: "file:src/b.ts" },
      ],
      [
        { kind: "handles", from: "ep:loop", to: "fn:src/a.ts#a" },
        { kind: "calls", from: "fn:src/a.ts#a", to: "fn:src/b.ts#b" },
        { kind: "calls", from: "fn:src/b.ts#b", to: "fn:src/a.ts#a" },
      ],
    );

    const res = await layoutEntryPointFlow({
      dataset,
      entryPointId: "ep:loop",
      viewMode: "code",
      depthCap: 5,
    });

    const cycleEdges = res.edges.filter((e) => (e.data as { isCycle?: boolean }).isCycle);
    expect(cycleEdges).toHaveLength(1);
    expect(cycleEdges[0].source).toBe("file:src/b.ts");
    expect(cycleEdges[0].target).toBe("file:src/a.ts");
    expect(res.cycleEdgeIds).toEqual(new Set([cycleEdges[0].id]));
  });

  it("counts only unresolvable references in flow function unresolvedCount", async () => {
    const dataset = buildDataset(
      [
        { id: "ep:req", kind: "entry_point", label: "GET /req" },
        { id: "file:src/a.ts", kind: "file", role: "api_endpoint" },
        { id: "fn:src/a.ts#handle", kind: "function", parentId: "file:src/a.ts" },
      ],
      [{ kind: "handles", from: "ep:req", to: "fn:src/a.ts#handle" }],
      [
        {
          from: "fn:src/a.ts#handle",
          codeSnippet: "lodash.merge()",
          kind: "call",
          reason: "external",
          line: 3,
        },
        {
          from: "fn:src/a.ts#handle",
          codeSnippet: "handlers[key]()",
          kind: "call",
          reason: "dynamic",
          line: 4,
        },
        {
          from: "fn:src/a.ts#handle",
          codeSnippet: "missingHelper()",
          kind: "call",
          reason: "unresolvable",
          line: 5,
        },
      ],
    );

    const res = await layoutEntryPointFlow({
      dataset,
      entryPointId: "ep:req",
      viewMode: "code",
      depthCap: 5,
    });

    const fileNode = res.nodes.find((n) => n.id === "file:src/a.ts");
    const functions = (fileNode?.data as { functions?: Array<{ unresolvedCount: number }> })?.functions ?? [];
    expect(functions).toHaveLength(1);
    expect(functions[0].unresolvedCount).toBe(1);
  });
});
