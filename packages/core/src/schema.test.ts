import { describe, expect, it } from "vitest";
import {
  BUILT_IN_FILE_ROLES,
  SCHEMA_VERSION,
  extractFileIdFromNodeId,
  extractRelPathFromNodeId,
  extractSymbolFromNodeId,
  parseGraph,
  safeParseGraph,
  type Graph,
} from "./schema.js";

function createValidGraph(): Graph {
  return {
    metadata: {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: "2026-12-14T10:00:00.000Z",
      frameworks: ["next"],
      resolutionStats: {
        totalImports: 12,
        resolvedImports: 11,
      },
      git: {
        branch: "main",
        headSha: "abc1234",
        changedFiles: ["src/app/page.tsx"],
      },
    },
    nodes: [
      {
        id: "module:src/app",
        kind: "module",
      },
      {
        id: "file:src/app/page.tsx",
        kind: "file",
        role: "page_route",
        parentId: "module:src/app",
      },
      {
        id: "file:src/components/Button.tsx",
        kind: "file",
        role: "UI",
      },
      {
        id: "fn:src/app/page.tsx#HomePage",
        kind: "function",
        parentId: "file:src/app/page.tsx",
      },
      {
        id: "entry:page:/",
        kind: "entry_point",
        parentId: "file:src/app/page.tsx",
      },
    ],
    edges: [
      {
        kind: "handles",
        from: "entry:page:/",
        to: "fn:src/app/page.tsx#HomePage",
      },
      {
        kind: "imports",
        from: "file:src/app/page.tsx",
        to: "file:src/components/Button.tsx",
      },
      {
        kind: "calls",
        from: "fn:src/app/page.tsx#HomePage",
        to: "file:src/components/Button.tsx",
      },
    ],
  };
}

describe("@traceflow/core/schema", () => {
  it("exports built-in file role constants", () => {
    expect(BUILT_IN_FILE_ROLES).toEqual([
      "page_route",
      "api_endpoint",
      "component",
      "service",
      "repository",
      "model",
      "utility",
      "config",
      "unknown",
    ]);
  });

  it("parses a valid graph including custom File roles", () => {
    const graph = createValidGraph();

    expect(parseGraph(graph)).toEqual(graph);

    const safeResult = safeParseGraph(graph);
    expect(safeResult.success).toBe(true);
    if (safeResult.success) {
      expect(safeResult.data).toEqual(graph);
    }
  });

  it("accepts metadata without optional frameworks and git fields", () => {
    const graph = createValidGraph();
    delete graph.metadata.frameworks;
    delete graph.metadata.git;

    expect(parseGraph(graph)).toEqual(graph);
  });

  it("rejects an empty frameworks array and empty framework string entries", () => {
    const base = createValidGraph();

    const emptyArray = safeParseGraph({
      ...base,
      metadata: {
        ...base.metadata,
        frameworks: [],
      },
    });
    expect(emptyArray.success).toBe(false);
    if (!emptyArray.success) {
      expect(emptyArray.error.issues[0]?.path).toEqual(["metadata", "frameworks"]);
    }

    const emptyEntry = safeParseGraph({
      ...base,
      metadata: {
        ...base.metadata,
        frameworks: ["express", ""],
      },
    });
    expect(emptyEntry.success).toBe(false);
    if (!emptyEntry.success) {
      expect(emptyEntry.error.issues[0]?.path).toEqual(["metadata", "frameworks", 1]);
    }
  });

  it("rejects an invalid schemaVersion with a clear field path", () => {
    const graph = {
      ...createValidGraph(),
      metadata: {
        ...createValidGraph().metadata,
        schemaVersion: 2,
      },
    };

    const result = safeParseGraph(graph);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(["metadata", "schemaVersion"]);
    }
    expect(() => parseGraph(graph)).toThrow();
  });

  it("rejects missing metadata with a clear field path", () => {
    const { metadata: _metadata, ...withoutMetadata } = createValidGraph();

    const result = safeParseGraph(withoutMetadata);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(["metadata"]);
    }
  });

  it("rejects malformed or non-repo-relative nodes", () => {
    const base = createValidGraph();

    const badPrefix = safeParseGraph({
      ...base,
      nodes: [{ id: "bad-id", kind: "file", role: "service" }],
    });
    expect(badPrefix.success).toBe(false);
    if (!badPrefix.success) {
      expect(badPrefix.error.issues[0]?.path).toEqual(["nodes", 0, "id"]);
    }

    expect(
      safeParseGraph({
        ...base,
        nodes: [{ id: "file:/etc/passwd", kind: "file", role: "service" }],
      }).success,
    ).toBe(false);

    expect(
      safeParseGraph({
        ...base,
        nodes: [{ id: "file:../secret.ts", kind: "file", role: "service" }],
      }).success,
    ).toBe(false);

    expect(
      safeParseGraph({
        ...base,
        nodes: [{ id: "file:src/a.ts", kind: "file", role: "" }],
      }).success,
    ).toBe(false);

    expect(
      safeParseGraph({
        ...base,
        nodes: [{ id: "unknown:src/a.ts", kind: "unknown_kind" }],
      }).success,
    ).toBe(false);
  });

  it("rejects malformed edges with clear field paths", () => {
    const base = createValidGraph();

    const badKind = safeParseGraph({
      ...base,
      edges: [{ kind: "contains", from: "module:src", to: "file:src/a.ts" }],
    });
    expect(badKind.success).toBe(false);
    if (!badKind.success) {
      expect(badKind.error.issues[0]?.path).toEqual(["edges", 0, "kind"]);
    }

    const badFrom = safeParseGraph({
      ...base,
      edges: [{ kind: "imports", from: "not-a-node-id", to: "file:src/a.ts" }],
    });
    expect(badFrom.success).toBe(false);
    if (!badFrom.success) {
      expect(badFrom.error.issues[0]?.path).toEqual(["edges", 0, "from"]);
    }
  });

  it("supports unresolved references, Edge.order, and optional Node metadata", () => {
    const extended: Graph = {
      ...createValidGraph(),
      nodes: [
        { id: "module:src/app", kind: "module" },
        {
          id: "file:src/app/page.tsx",
          kind: "file",
          role: "page_route",
          parentId: "module:src/app",
          hash: "sha256-abc",
        },
        {
          id: "fn:src/app/page.tsx#anonymous@L10:C5",
          kind: "function",
          parentId: "file:src/app/page.tsx",
          hash: "sha256-fn",
          startLine: 10,
          endLine: 20,
          isAnonymous: true,
        },
        {
          id: "entry:http:GET /health",
          kind: "entry_point",
          parentId: "file:src/app/page.tsx",
          label: "Health check",
        },
      ],
      edges: [
        {
          kind: "handles",
          from: "entry:http:GET /health",
          to: "fn:src/app/page.tsx#anonymous@L10:C5",
          order: 0,
        },
      ],
      unresolved: [
        {
          kind: "import",
          from: "file:src/app/page.tsx",
          codeSnippet: 'import "zod"',
          reason: "external",
          line: 1,
        },
        {
          kind: "call",
          from: "fn:src/app/page.tsx#anonymous@L10:C5",
          codeSnippet: "handler[name]()",
          reason: "dynamic",
        },
      ],
    };

    expect(parseGraph(extended)).toEqual(extended);
  });

  it("rejects malformed unresolved references and negative Edge.order", () => {
    const base = createValidGraph();

    const badOrder = safeParseGraph({
      ...base,
      edges: [
        {
          kind: "handles",
          from: "entry:page:/",
          to: "fn:src/app/page.tsx#HomePage",
          order: -1,
        },
      ],
    });
    expect(badOrder.success).toBe(false);
    if (!badOrder.success) {
      expect(badOrder.error.issues[0]?.path).toEqual(["edges", 0, "order"]);
    }

    const badUnresolved = safeParseGraph({
      ...base,
      unresolved: [
        {
          kind: "import",
          from: "file:src/app/page.tsx",
          codeSnippet: "",
          reason: "external",
        },
      ],
    });
    expect(badUnresolved.success).toBe(false);
    if (!badUnresolved.success) {
      expect(badUnresolved.error.issues[0]?.path).toEqual([
        "unresolved",
        0,
        "codeSnippet",
      ]);
    }
  });

  it("supports optional FunctionNode signature/jsdoc and GraphMetadata file coverage stats", () => {
    const base = createValidGraph();
    const extended: Graph = {
      ...base,
      metadata: {
        ...base.metadata,
        filesFound: 5,
        filesParsed: 4,
        filesSkipped: [
          { path: "src/broken.ts", reason: "parse_error" },
        ],
      },
      nodes: base.nodes.map((node) =>
        node.kind === "function"
          ? {
              ...node,
              signature: "function HomePage(): JSX.Element",
              jsdoc: "Render the home page.",
            }
          : node,
      ),
    };

    expect(parseGraph(extended)).toEqual(extended);

    const badSkipped = safeParseGraph({
      ...extended,
      metadata: {
        ...extended.metadata,
        filesSkipped: [{ path: "/abs/path.ts", reason: "parse_error" }],
      },
    });
    expect(badSkipped.success).toBe(false);
  });

  it("parses rel paths, owning file IDs, and symbols from Node IDs", () => {
    expect(extractRelPathFromNodeId("file:src/a.ts")).toBe("src/a.ts");
    expect(extractRelPathFromNodeId("fn:src/a.ts#run")).toBe("src/a.ts");
    expect(extractRelPathFromNodeId("fn:src/a.ts")).toBe("src/a.ts");
    expect(extractRelPathFromNodeId("fn:#run")).toBeNull();
    expect(extractRelPathFromNodeId("file:")).toBeNull();
    expect(extractRelPathFromNodeId("module:src")).toBeNull();

    expect(extractFileIdFromNodeId("file:src/a.ts")).toBe("file:src/a.ts");
    expect(extractFileIdFromNodeId("fn:src/a.ts#run")).toBe("file:src/a.ts");
    expect(extractFileIdFromNodeId("fn:src/a.ts")).toBe("file:src/a.ts");
    expect(extractFileIdFromNodeId("entry:http:GET /")).toBeNull();

    expect(extractSymbolFromNodeId("fn:src/a.ts#run")).toBe("run");
    expect(extractSymbolFromNodeId("fn:src/a.ts#")).toBeNull();
    expect(extractSymbolFromNodeId("fn:src/a.ts")).toBeNull();
    expect(extractSymbolFromNodeId("file:src/a.ts#ignored")).toBeNull();
  });
});
