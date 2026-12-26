import { describe, expect, it } from "vitest";
import type { FileNode, FunctionNode, Node } from "@flumemap/core/schema";
import type { SummaryEntry } from "@flumemap/core/summary";
import {
  buildFileFallback,
  computeSummaryCoverageCounts,
  extractFirstSentence,
  matchesSummaryCoverageFilter,
  resolveNodeSummary,
} from "./summary-resolution.js";

const fileNode: FileNode = {
  id: "file:src/services/auth.ts",
  kind: "file",
  role: "service",
  parentId: "module:src/services",
  hash: "hash-file-1",
};

const fnNode: FunctionNode = {
  id: "fn:src/services/auth.ts#login",
  kind: "function",
  parentId: "file:src/services/auth.ts",
  hash: "hash-fn-1",
  jsdoc: "Verify credentials and issue a session token. Logs failed attempts.",
};

describe("extractFirstSentence", () => {
  it("returns the first sentence from multi-sentence JSDoc", () => {
    expect(
      extractFirstSentence("Verify credentials and issue a token. Logs failed attempts."),
    ).toBe("Verify credentials and issue a token.");
  });

  it("keeps file paths with dots intact", () => {
    expect(extractFirstSentence("Reads config from src/auth.ts and returns defaults.")).toBe(
      "Reads config from src/auth.ts and returns defaults.",
    );
  });

  it("collapses internal whitespace and returns null for empty text", () => {
    expect(extractFirstSentence("  First\n  line.\n\n  Second line.  ")).toBe("First line.");
    expect(extractFirstSentence("   \n\t  ")).toBeNull();
    expect(extractFirstSentence(undefined)).toBeNull();
  });
});

describe("resolveNodeSummary", () => {
  it("prefers a fresh cached Summary over JSDoc and fallback", () => {
    const entries: Record<string, SummaryEntry> = {
      [fnNode.id]: {
        hash: "hash-fn-1",
        text: "Checks user credentials and creates a session.",
        source: "llm",
      },
    };
    const resolved = resolveNodeSummary({
      node: fnNode,
      entries,
      jsdoc: fnNode.jsdoc,
      fallback: "service · POST /login → checkPassword",
    });
    expect(resolved).toEqual({
      text: "Checks user credentials and creates a session.",
      source: "fresh",
      freshness: "fresh",
      isStale: false,
    });
  });

  it("prefers a stale cached Summary (flagged isStale) over JSDoc and fallback", () => {
    const entries: Record<string, SummaryEntry> = {
      [fnNode.id]: {
        hash: "old-hash",
        text: "Legacy authentication summary.",
        source: "agent",
      },
    };
    const resolved = resolveNodeSummary({
      node: fnNode,
      entries,
      jsdoc: fnNode.jsdoc,
      fallback: "service · POST /login → checkPassword",
    });
    expect(resolved).toEqual({
      text: "Legacy authentication summary.",
      source: "stale",
      freshness: "stale",
      isStale: true,
    });
  });

  it("falls back to JSDoc first sentence when no cached Summary exists", () => {
    const resolved = resolveNodeSummary({
      node: fnNode,
      entries: {},
      jsdoc: fnNode.jsdoc,
      fallback: "service · POST /login → checkPassword",
    });
    expect(resolved).toEqual({
      text: "Verify credentials and issue a session token.",
      source: "jsdoc",
      freshness: "missing",
      isStale: false,
    });
  });

  it("uses deterministic fallback when cached Summary and JSDoc are absent", () => {
    const resolved = resolveNodeSummary({
      node: fileNode,
      entries: {},
      fallback: buildFileFallback(fileNode),
    });
    expect(resolved).toEqual({
      text: "service file in src/services",
      source: "fallback",
      freshness: "missing",
      isStale: false,
    });
  });

  it("respects an explicit freshness override from the server API", () => {
    const entries: Record<string, SummaryEntry> = {
      [fileNode.id]: {
        hash: "hash-file-1",
        text: "Handles user authentication flows.",
        source: "llm",
      },
    };
    const resolved = resolveNodeSummary({
      node: fileNode,
      entries,
      freshnessOverride: "stale",
      fallback: "service file in src/services",
    });
    expect(resolved.source).toBe("stale");
    expect(resolved.isStale).toBe(true);
  });
});

describe("computeSummaryCoverageCounts", () => {
  it("counts fresh, stale, and missing only for File and Function nodes", () => {
    const nodes: Node[] = [
      { id: "module:src/services", kind: "module" },
      { id: "entry:http:POST /login", kind: "entry_point", parentId: fileNode.id },
      fileNode,
      { ...fileNode, id: "file:src/services/missing.ts", hash: "hash-file-2" },
      fnNode,
    ];
    const entries: Record<string, SummaryEntry> = {
      [fileNode.id]: { hash: "hash-file-1", text: "Auth service file.", source: "llm" },
      [fnNode.id]: { hash: "outdated", text: "Old login summary.", source: "agent" },
    };

    const counts = computeSummaryCoverageCounts(nodes, entries);
    expect(counts).toEqual({
      fresh: 1,
      stale: 1,
      missing: 1,
      total: 3,
    });
  });

  it("matches summary coverage filter cleanly", () => {
    expect(matchesSummaryCoverageFilter("fresh", "all")).toBe(true);
    expect(matchesSummaryCoverageFilter("fresh", "fresh")).toBe(true);
    expect(matchesSummaryCoverageFilter("stale", "fresh")).toBe(false);
    expect(matchesSummaryCoverageFilter("missing", "missing")).toBe(true);
  });
});
