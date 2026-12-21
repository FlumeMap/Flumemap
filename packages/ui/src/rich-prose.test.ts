import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type Graph } from "@traceflow/core/schema";
import { answerFromDataset, isSubjectiveQualityQuestion } from "./detail-panel/index.js";
import {
  buildRepoFilePathLookup,
  parseInlineSegments,
  parseProseBlocks,
} from "./RichProse.js";
import type { PrototypeDataset } from "./types.js";

function buildTestDataset(): PrototypeDataset {
  const graph: Graph = {
    metadata: {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: "2026-12-17T20:00:00.000Z",
      frameworks: ["express"],
      resolutionStats: { totalImports: 2, resolvedImports: 2 },
    },
    nodes: [
      { id: "module:src", kind: "module" },
      {
        id: "file:src/a.ts",
        kind: "file",
        role: "api_endpoint",
        parentId: "module:src",
      },
      {
        id: "file:src/a.tsx",
        kind: "file",
        role: "component",
        parentId: "module:src",
      },
      {
        id: "file:src/services/auth.ts",
        kind: "file",
        role: "service",
        parentId: "module:src",
      },
      {
        id: "fn:src/a.ts#handler",
        kind: "function",
        parentId: "file:src/a.ts",
      },
    ],
    edges: [
      { kind: "imports", from: "file:src/a.ts", to: "file:src/services/auth.ts" },
    ],
  };

  const allNodesById: PrototypeDataset["allNodesById"] = {};
  for (const node of graph.nodes) {
    allNodesById[node.id] = node;
  }

  return {
    repoName: "demo-repo",
    graph,
    modules: [],
    moduleEdges: [],
    functionMeta: {},
    issues: [],
    entryPoints: [
      {
        id: "ep:GET:/health",
        kind: "entry_point",
        moduleId: "module:src",
        parentId: "file:src/a.ts",
        method: "GET",
        path: "/health",
      },
    ],
    allNodesById,
  };
}

describe("RichProse helpers", () => {
  it("builds a lookup only for file nodes", () => {
    const dataset = buildTestDataset();
    const lookup = buildRepoFilePathLookup(dataset);

    expect(Array.from(lookup.entries())).toEqual([
      ["src/a.ts", "file:src/a.ts"],
      ["src/a.tsx", "file:src/a.tsx"],
      ["src/services/auth.ts", "file:src/services/auth.ts"],
    ]);
  });

  it("extracts clickable repo file paths in prose, backticks, and bold without partial collisions", () => {
    const dataset = buildTestDataset();
    const lookup = buildRepoFilePathLookup(dataset);

    const segments = parseInlineSegments(
      "Check `src/a.ts`, src/a.tsx, and **src/services/auth.ts** (not other/src/a.ts or `unknown/file.ts`).",
      lookup,
    );

    expect(segments).toEqual([
      { type: "text", text: "Check " },
      { type: "file", path: "src/a.ts", fileId: "file:src/a.ts" },
      { type: "text", text: ", " },
      { type: "file", path: "src/a.tsx", fileId: "file:src/a.tsx" },
      { type: "text", text: ", and " },
      {
        type: "bold",
        children: [
          {
            type: "file",
            path: "src/services/auth.ts",
            fileId: "file:src/services/auth.ts",
          },
        ],
      },
      { type: "text", text: " (not other/src/a.ts or " },
      { type: "code", text: "unknown/file.ts" },
      { type: "text", text: ")." },
    ]);
  });

  it("parses paragraphs and bullet lists without treating # as headings", () => {
    const blocks = parseProseBlocks(
      "# Not a heading\nSecond line.\n\n- First bullet\n* Second bullet",
    );

    expect(blocks).toEqual([
      { type: "paragraph", text: "# Not a heading Second line." },
      { type: "list", items: ["First bullet", "Second bullet"] },
    ]);
  });
});

describe("AskPanel subjective-grading refusal", () => {
  const qualityPrompts = [
    "Is this code good?",
    "Is the code any good?",
    "How is the code quality here?",
    "Rate this file",
    "Score this codebase",
    "Does this follow clean code?",
    "Is this bad code?",
    "Does it follow best practices?",
  ];

  it.each(qualityPrompts)(
    "declines subjective grading for: %s",
    (prompt) => {
      const dataset = buildTestDataset();
      expect(isSubjectiveQualityQuestion(prompt)).toBe(true);

      const answer = answerFromDataset(prompt, dataset, "file:src/a.ts");
      expect(answer.fileIds).toEqual([]);
      expect(answer.text).toContain("can't grade or rate code quality");
      expect(answer.text).toContain("Entry points");
      expect(answer.text).toContain("Blast radius");
      expect(answer.text).toContain("Dependency chains");
      expect(answer.text).toContain("Cycles & unresolved imports");
    },
  );

  it("still answers structural graph questions normally", () => {
    const dataset = buildTestDataset();
    const answer = answerFromDataset(
      "Where does execution start?",
      dataset,
      null,
    );

    expect(answer.fileIds).toEqual(["file:src/a.ts"]);
    expect(answer.text).toContain("entry points");
  });
});
