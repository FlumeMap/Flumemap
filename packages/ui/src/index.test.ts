import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, parseGraph, safeParseGraph } from "@traceflow/core/schema";

describe("@traceflow/ui", () => {
  it("validates a sample graph from @traceflow/core/schema", () => {
    const sampleGraph = {
      metadata: {
        schemaVersion: SCHEMA_VERSION,
        generatedAt: "2026-12-14T10:00:00.000Z",
        resolutionStats: {
          totalImports: 1,
          resolvedImports: 1,
        },
      },
      nodes: [
        { id: "module:src", kind: "module" },
        {
          id: "file:src/App.tsx",
          kind: "file",
          role: "component",
          parentId: "module:src",
        },
      ],
      edges: [],
    };

    expect(safeParseGraph(sampleGraph).success).toBe(true);
    expect(parseGraph(sampleGraph)).toEqual(sampleGraph);
  });
});
