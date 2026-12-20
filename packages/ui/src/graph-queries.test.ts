import { describe, expect, it } from "vitest";
import type { Edge } from "@traceflow/core/schema";
import { getFileIdForNode, projectFileEdges, type NodeLookup } from "./graph-queries.js";

function createLookup(): NodeLookup {
  return {
    "module:src": { id: "module:src", kind: "module" },
    "file:src/a.ts": {
      id: "file:src/a.ts",
      kind: "file",
      role: "service",
      parentId: "module:src",
    },
    "file:src/b.ts": {
      id: "file:src/b.ts",
      kind: "file",
      role: "utility",
      parentId: "module:src",
    },
    "fn:src/a.ts#loaded": {
      id: "fn:src/a.ts#loaded",
      kind: "function",
      parentId: "file:src/a.ts",
    },
    "entry:http:GET /a": {
      id: "entry:http:GET /a",
      kind: "entry_point",
      parentId: "file:src/a.ts",
    },
  };
}

describe("graph-queries", () => {
  it("resolves loaded nodes and unloaded fn: IDs to their owning file ID", () => {
    const lookup = createLookup();

    expect(getFileIdForNode(lookup, "file:src/a.ts")).toBe("file:src/a.ts");
    expect(getFileIdForNode(lookup, "fn:src/a.ts#loaded")).toBe("file:src/a.ts");
    expect(getFileIdForNode(lookup, "entry:http:GET /a")).toBe("file:src/a.ts");
    // Unloaded fn: node whose owning file exists on Overview
    expect(getFileIdForNode(lookup, "fn:src/b.ts#unloaded")).toBe("file:src/b.ts");
    expect(getFileIdForNode(lookup, "fn:src/b.ts")).toBe("file:src/b.ts");
    // Unloaded fn: node whose owning file is not in allNodesById
    expect(getFileIdForNode(lookup, "fn:src/missing.ts#nope")).toBeUndefined();
    expect(getFileIdForNode(lookup, "module:src")).toBeUndefined();
    expect(getFileIdForNode(lookup, null)).toBeUndefined();
  });

  it("projects file-to-file edges with optional self-loop and kind filters", () => {
    const lookup = createLookup();
    const edges: Edge[] = [
      { kind: "imports", from: "file:src/a.ts", to: "file:src/b.ts" },
      { kind: "calls", from: "fn:src/a.ts#loaded", to: "fn:src/b.ts#unloaded" },
      { kind: "calls", from: "file:src/a.ts", to: "fn:src/a.ts#internal" },
      { kind: "imports", from: "file:src/a.ts", to: "file:src/missing.ts" },
    ];

    expect(projectFileEdges(lookup, edges)).toEqual([
      { edge: edges[0], fromFileId: "file:src/a.ts", toFileId: "file:src/b.ts" },
      { edge: edges[1], fromFileId: "file:src/a.ts", toFileId: "file:src/b.ts" },
    ]);

    expect(projectFileEdges(lookup, edges, { allowSelfLoops: true })).toEqual([
      { edge: edges[0], fromFileId: "file:src/a.ts", toFileId: "file:src/b.ts" },
      { edge: edges[1], fromFileId: "file:src/a.ts", toFileId: "file:src/b.ts" },
      { edge: edges[2], fromFileId: "file:src/a.ts", toFileId: "file:src/a.ts" },
    ]);
    expect(projectFileEdges(lookup, edges, { kind: "calls" })).toEqual([
      { edge: edges[1], fromFileId: "file:src/a.ts", toFileId: "file:src/b.ts" },
    ]);
  });
});
