import { describe, expect, it } from "vitest";
import { findCycles, getBlastRadius, getFlow, getHubs } from "./index.js";
import type { Graph } from "./schema.js";

function makeFixtureGraph(): Graph {
  return {
    metadata: {
      schemaVersion: 1,
      generatedAt: "2026-12-15T00:00:00.000Z",
      resolutionStats: { totalImports: 2, resolvedImports: 2 },
    },
    nodes: [
      { id: "module:src", kind: "module" },
      { id: "file:src/routes.ts", kind: "file", role: "api_endpoint", parentId: "module:src" },
      { id: "file:src/service.ts", kind: "file", role: "service", parentId: "module:src" },
      { id: "file:src/repo.ts", kind: "file", role: "repository", parentId: "module:src" },
      { id: "entry:http:GET /users", kind: "entry_point", parentId: "file:src/routes.ts", label: "GET /users" },
      { id: "fn:src/routes.ts#authMiddleware", kind: "function", parentId: "file:src/routes.ts" },
      { id: "fn:src/routes.ts#listUsers", kind: "function", parentId: "file:src/routes.ts" },
      { id: "fn:src/service.ts#fetchUsers", kind: "function", parentId: "file:src/service.ts" },
      { id: "fn:src/repo.ts#queryUsers", kind: "function", parentId: "file:src/repo.ts" },
      { id: "fn:src/service.ts#unusedFn", kind: "function", parentId: "file:src/service.ts" },
    ],
    edges: [
      { kind: "imports", from: "file:src/routes.ts", to: "file:src/service.ts" },
      { kind: "imports", from: "file:src/service.ts", to: "file:src/repo.ts" },
      { kind: "handles", from: "entry:http:GET /users", to: "fn:src/routes.ts#listUsers", order: 1 },
      { kind: "handles", from: "entry:http:GET /users", to: "fn:src/routes.ts#authMiddleware", order: 0 },
      { kind: "calls", from: "fn:src/routes.ts#listUsers", to: "fn:src/service.ts#fetchUsers" },
      { kind: "calls", from: "fn:src/service.ts#fetchUsers", to: "fn:src/repo.ts#queryUsers" },
      { kind: "calls", from: "fn:src/service.ts#unusedFn", to: "fn:src/repo.ts#queryUsers" },
    ],
    unresolved: [
      { kind: "import", from: "file:src/routes.ts", codeSnippet: "import 'express'", reason: "external", line: 1 },
      { kind: "call", from: "fn:src/service.ts#fetchUsers", codeSnippet: "logger.info()", reason: "dynamic", line: 12 },
      { kind: "call", from: "fn:src/service.ts#unusedFn", codeSnippet: "other.run()", reason: "dynamic", line: 25 },
    ],
  };
}

describe("getFlow", () => {
  it("traverses order-sorted handles then calls, includes attached unresolved, and excludes imports", () => {
    const graph = makeFixtureGraph();
    const flow = getFlow(graph, "entry:http:GET /users");

    expect(flow.nodes.map((n) => n.id)).toEqual([
      "entry:http:GET /users",
      "fn:src/routes.ts#authMiddleware",
      "fn:src/routes.ts#listUsers",
      "fn:src/service.ts#fetchUsers",
      "fn:src/repo.ts#queryUsers",
    ]);

    expect(flow.edges).toEqual([
      { kind: "handles", from: "entry:http:GET /users", to: "fn:src/routes.ts#authMiddleware", order: 0 },
      { kind: "handles", from: "entry:http:GET /users", to: "fn:src/routes.ts#listUsers", order: 1 },
      { kind: "calls", from: "fn:src/routes.ts#listUsers", to: "fn:src/service.ts#fetchUsers" },
      { kind: "calls", from: "fn:src/service.ts#fetchUsers", to: "fn:src/repo.ts#queryUsers" },
    ]);

    expect(flow.unresolved).toEqual([
      { kind: "call", from: "fn:src/service.ts#fetchUsers", codeSnippet: "logger.info()", reason: "dynamic", line: 12 },
    ]);
  });
});

describe("getBlastRadius", () => {
  it("scopes Function blast radius to upstream calls/handles and downstream calls", () => {
    const graph = makeFixtureGraph();
    const radius = getBlastRadius(graph, "fn:src/service.ts#fetchUsers");

    expect(radius.kind).toBe("function");
    expect(radius.upstream).toEqual([
      "entry:http:GET /users",
      "fn:src/routes.ts#listUsers",
    ]);
    expect(radius.downstream).toEqual(["fn:src/repo.ts#queryUsers"]);
  });

  it("scopes File blast radius to imports and contained Function impact", () => {
    const graph = makeFixtureGraph();
    const radius = getBlastRadius(graph, "file:src/service.ts");

    expect(radius.kind).toBe("file");
    expect(radius.upstream).toEqual([
      "entry:http:GET /users",
      "file:src/routes.ts",
      "fn:src/routes.ts#listUsers",
    ]);
    expect(radius.downstream).toEqual([
      "file:src/repo.ts",
      "fn:src/repo.ts#queryUsers",
    ]);
  });
});

describe("findCycles", () => {
  it("computes strongly connected components separately for imports (File) and calls (Function)", () => {
    const graph: Graph = {
      metadata: {
        schemaVersion: 1,
        generatedAt: "2026-12-15T00:00:00.000Z",
        resolutionStats: { totalImports: 4, resolvedImports: 4 },
      },
      nodes: [
        { id: "file:a.ts", kind: "file", role: "service" },
        { id: "file:b.ts", kind: "file", role: "service" },
        { id: "file:c.ts", kind: "file", role: "utility" },
        { id: "fn:a.ts#fa", kind: "function", parentId: "file:a.ts" },
        { id: "fn:b.ts#fb", kind: "function", parentId: "file:b.ts" },
        { id: "fn:c.ts#fc", kind: "function", parentId: "file:c.ts" },
      ],
      edges: [
        { kind: "imports", from: "file:a.ts", to: "file:b.ts" },
        { kind: "imports", from: "file:b.ts", to: "file:a.ts" },
        { kind: "imports", from: "file:b.ts", to: "file:c.ts" },
        { kind: "calls", from: "fn:a.ts#fa", to: "fn:b.ts#fb" },
        { kind: "calls", from: "fn:b.ts#fb", to: "fn:c.ts#fc" },
        { kind: "calls", from: "fn:c.ts#fc", to: "fn:a.ts#fa" },
      ],
    };

    const cycles = findCycles(graph);
    expect(cycles.imports).toEqual([["file:a.ts", "file:b.ts"]]);
    expect(cycles.calls).toEqual([["fn:a.ts#fa", "fn:b.ts#fb", "fn:c.ts#fc"]]);
  });
});

describe("getHubs", () => {
  it("ranks File hubs by imports degree and Function hubs by calls degree separately", () => {
    const graph = makeFixtureGraph();
    const hubs = getHubs(graph);

    expect(hubs.imports).toEqual([
      { nodeId: "file:src/service.ts", inDegree: 1, outDegree: 1, totalDegree: 2 },
      { nodeId: "file:src/repo.ts", inDegree: 1, outDegree: 0, totalDegree: 1 },
      { nodeId: "file:src/routes.ts", inDegree: 0, outDegree: 1, totalDegree: 1 },
    ]);

    expect(hubs.calls).toEqual([
      { nodeId: "fn:src/repo.ts#queryUsers", inDegree: 2, outDegree: 0, totalDegree: 2 },
      { nodeId: "fn:src/service.ts#fetchUsers", inDegree: 1, outDegree: 1, totalDegree: 2 },
      { nodeId: "fn:src/routes.ts#listUsers", inDegree: 0, outDegree: 1, totalDegree: 1 },
      { nodeId: "fn:src/service.ts#unusedFn", inDegree: 0, outDegree: 1, totalDegree: 1 },
    ]);
  });
});
