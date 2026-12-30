import { describe, expect, it } from "vitest";
import type { FileNode, FunctionNode, Node } from "@flumemap/core/schema";
import type { SummaryEntry } from "@flumemap/core/summary";
import {
  buildFileFallback,
  computeCoverageMatchTargets,
  computeSummaryCoverageCounts,
  extractFirstSentence,
  formatCoverageCountLabel,
  formatCoverageCountTitle,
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
      byKind: {
        fresh: { fn: 0, file: 1 },
        stale: { fn: 1, file: 0 },
        missing: { fn: 0, file: 1 },
      },
    });
  });

  it("formats compact split labels and accurately pluralized hover titles", () => {
    expect(formatCoverageCountLabel({ fn: 33, file: 17 })).toBe("33 fn / 17 fl");
    expect(formatCoverageCountLabel({ fn: 0, file: 1 })).toBe("0 fn / 1 fl");

    expect(formatCoverageCountTitle({ fn: 33, file: 17 })).toBe("33 functions / 17 files");
    expect(formatCoverageCountTitle({ fn: 1, file: 1 })).toBe("1 function / 1 file");
    expect(formatCoverageCountTitle({ fn: 1, file: 0 })).toBe("1 function / 0 files");
    expect(formatCoverageCountTitle({ fn: 0, file: 2 })).toBe("0 functions / 2 files");
  });

  it("matches summary coverage filter cleanly", () => {
    expect(matchesSummaryCoverageFilter("fresh", "all")).toBe(true);
    expect(matchesSummaryCoverageFilter("fresh", "fresh")).toBe(true);
    expect(matchesSummaryCoverageFilter("stale", "fresh")).toBe(false);
    expect(matchesSummaryCoverageFilter("missing", "missing")).toBe(true);
  });
});

describe("computeCoverageMatchTargets", () => {
  it("composes coverage filter with activeRoleFilter using AND logic and tracks parent Modules", () => {
    const freshService: FileNode = {
      id: "file:src/auth/login.ts",
      kind: "file",
      role: "service",
      parentId: "module:src/auth",
      hash: "h1",
    };
    const missingUtil: FileNode = {
      id: "file:src/auth/hash.ts",
      kind: "file",
      role: "utility",
      parentId: "module:src/auth",
      hash: "h2",
    };
    const missingService: FileNode = {
      id: "file:src/billing/charge.ts",
      kind: "file",
      role: "service",
      parentId: "module:src/billing",
      hash: "h3",
    };
    const nodes: Node[] = [
      { id: "module:src/auth", kind: "module" },
      { id: "module:src/billing", kind: "module" },
      freshService,
      missingUtil,
      missingService,
    ];
    const entries: Record<string, SummaryEntry> = {
      [freshService.id]: { hash: "h1", text: "Login service.", source: "llm" },
    };

    // Missing + role:service => only billing/charge.ts (auth has fresh service + missing utility)
    const targets = computeCoverageMatchTargets({
      nodes,
      entries,
      summaryCoverageFilter: "missing",
      activeRoleFilter: "service",
    });
    expect([...targets.matchedFileIds]).toEqual(["file:src/billing/charge.ts"]);
    expect([...targets.matchedModuleIds]).toEqual(["module:src/billing"]);

    // Missing without role filter => both auth/hash.ts and billing/charge.ts
    const allMissing = computeCoverageMatchTargets({
      nodes,
      entries,
      summaryCoverageFilter: "missing",
      activeRoleFilter: null,
    });
    expect([...allMissing.matchedFileIds].sort()).toEqual([
      "file:src/auth/hash.ts",
      "file:src/billing/charge.ts",
    ]);
    expect([...allMissing.matchedModuleIds].sort()).toEqual([
      "module:src/auth",
      "module:src/billing",
    ]);
  });

  it("returns empty sets when summaryCoverageFilter is all", () => {
    const targets = computeCoverageMatchTargets({
      nodes: [fileNode],
      entries: {},
      summaryCoverageFilter: "all",
      activeRoleFilter: null,
    });
    expect(targets.matchedFileIds.size).toBe(0);
    expect(targets.matchedModuleIds.size).toBe(0);
  });
});
