import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, parseGraph, safeParseGraph } from "@flumemap/core/schema";

describe("@flumemap/cli", () => {
  it("validates a sample graph from @flumemap/core/schema", () => {
    const sampleGraph = {
      metadata: {
        schemaVersion: SCHEMA_VERSION,
        generatedAt: "2026-12-14T10:00:00.000Z",
        resolutionStats: {
          totalImports: 2,
          resolvedImports: 2,
        },
      },
      nodes: [
        { id: "module:src", kind: "module" },
        {
          id: "file:src/cli.ts",
          kind: "file",
          role: "utility",
          parentId: "module:src",
        },
        {
          id: "entry:cli:flumemap",
          kind: "entry_point",
          parentId: "file:src/cli.ts",
        },
      ],
      edges: [],
    };

    expect(safeParseGraph(sampleGraph).success).toBe(true);
    expect(parseGraph(sampleGraph)).toEqual(sampleGraph);
  });
});
