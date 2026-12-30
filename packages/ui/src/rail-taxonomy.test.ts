import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type Graph } from "@flumemap/core/schema";
import { buildDatasetFromApi } from "./api-dataset.js";
import { buildPrototypeDataset } from "./__fixtures__/mock-data.js";
import { computeGraphInsights } from "./rail-insights.js";
import {
  computeRailCategories,
  getDefaultTaxonomyMode,
  getFileExtensionCategory,
  getFileRoleCategory,
  getSelectedScopeFileIds,
  matchesRailFilter,
  toRailFilterValue,
} from "./rail-taxonomy.js";
import type { PrototypeDataset } from "./types.js";

function makeSyntheticDataset(graph: Graph): PrototypeDataset {
  const allNodesById: PrototypeDataset["allNodesById"] = {};
  for (const n of graph.nodes) {
    allNodesById[n.id] = n;
  }
  return {
    repoName: "synthetic",
    graph,
    modules: [],
    moduleEdges: [],
    functionMeta: {},
    issues: [],
    entryPoints: [],
    allNodesById,
  };
}

describe("rail-taxonomy", () => {
  it("computes fixed-order framework role categories from file nodes", () => {
    const dataset = buildPrototypeDataset();
    expect(getDefaultTaxonomyMode(dataset)).toBe("role");

    const categories = computeRailCategories(dataset, "role");
    expect(categories.map((c) => [c.id, c.count])).toEqual([
      ["api_endpoint", 4],
      ["service", 6],
      ["repository", 2],
      ["utility", 2],
      ["config", 1],
    ]);
  });

  it("maps unknown or unrecognized roles to Unclassified in fixed order", () => {
    const graph: Graph = {
      metadata: {
        schemaVersion: SCHEMA_VERSION,
        generatedAt: "2026-12-15T00:00:00.000Z",
        frameworks: ["next"],
        resolutionStats: { totalImports: 0, resolvedImports: 0 },
      },
      nodes: [
        { id: "file:src/app/page.tsx", kind: "file", role: "page_route" },
        { id: "file:src/mystery.ts", kind: "file", role: "unknown" },
        { id: "file:src/custom.ts", kind: "file", role: "custom_weird_role" },
      ],
      edges: [],
    };
    const dataset = makeSyntheticDataset(graph);
    const categories = computeRailCategories(dataset, "role");

    expect(categories.map((c) => [c.id, c.label, c.count])).toEqual([
      ["page_route", "page_route", 1],
      ["unclassified", "Unclassified", 2],
    ]);
    expect(getFileRoleCategory({ id: "file:a.ts", kind: "file", role: "unknown" })).toBe(
      "unclassified",
    );
  });

  it("falls back to extension categories (ts, tsx, js, none) when no framework is detected", () => {
    const graph: Graph = {
      metadata: {
        schemaVersion: SCHEMA_VERSION,
        generatedAt: "2026-12-15T00:00:00.000Z",
        resolutionStats: { totalImports: 0, resolvedImports: 0 },
      },
      nodes: [
        { id: "file:src/index.ts", kind: "file", role: "utility" },
        { id: "file:src/App.tsx", kind: "file", role: "component" },
        { id: "file:scripts/build.js", kind: "file", role: "config" },
        { id: "file:Makefile", kind: "file", role: "config" },
        { id: "file:.env", kind: "file", role: "config" },
      ],
      edges: [],
    };
    const dataset = makeSyntheticDataset(graph);
    expect(getDefaultTaxonomyMode(dataset)).toBe("extension");

    const emptyFrameworksDataset = makeSyntheticDataset({
      ...graph,
      metadata: { ...graph.metadata, frameworks: [] },
    });
    expect(getDefaultTaxonomyMode(emptyFrameworksDataset)).toBe("extension");

    const categories = computeRailCategories(dataset, "extension");
    expect(categories.map((c) => [c.id, c.label, c.count])).toEqual([
      ["ts", "ts", 1],
      ["tsx", "tsx", 1],
      ["js", "js", 1],
      ["none", "none", 2],
    ]);
    expect(getFileExtensionCategory({ id: "file:Makefile", kind: "file", role: "config" })).toBe(
      "none",
    );
  });

  it("matches both role and extension rail filters cleanly", () => {
    const tsFile = { id: "file:src/lib/logger.ts", kind: "file" as const, role: "utility" };
    const noExtFile = { id: "file:Dockerfile", kind: "file" as const, role: "config" };

    expect(matchesRailFilter(tsFile, null)).toBe(true);
    expect(matchesRailFilter(tsFile, "utility")).toBe(true);
    expect(matchesRailFilter(tsFile, "service")).toBe(false);
    expect(matchesRailFilter(tsFile, toRailFilterValue("extension", "ts"))).toBe(true);
    expect(matchesRailFilter(tsFile, toRailFilterValue("extension", "tsx"))).toBe(false);
    expect(matchesRailFilter(noExtFile, toRailFilterValue("extension", "none"))).toBe(true);
  });

  it("computes selection scope matching counts for a selected node", () => {
    const dataset = buildPrototypeDataset();
    const scope = getSelectedScopeFileIds(dataset, "file:src/lib/logger.ts");
    expect(scope).not.toBeNull();
    expect(scope!.has("file:src/lib/logger.ts")).toBe(true);

    const categories = computeRailCategories(dataset, "role", scope);
    const utility = categories.find((c) => c.id === "utility");
    expect(utility?.matchingCount).toBe(1);
    expect(utility?.count).toBe(2);
  });
});

describe("rail-insights", () => {
  it("derives cycles, heavy dependents, large files, and excludes framework entries from zero-import", () => {
    const dataset = buildPrototypeDataset();
    const insights = computeGraphInsights(dataset);

    expect(insights.cycles.map((c) => c.fileId)).toEqual([
      "file:src/services/billing/reconcile.ts",
    ]);
    expect(insights.heavilyDependedOn.map((h) => [h.fileId, h.metric])).toEqual([
      ["file:src/lib/logger.ts", "4 importers"],
      ["file:src/repositories/ordersRepo.ts", "3 importers"],
    ]);
    expect(insights.unusuallyLargeFiles.length).toBeGreaterThan(0);
    expect(insights.unusuallyLargeFiles[0]?.fileId).toBe(
      "file:src/services/billing/stripeClient.ts",
    );
    // All zero-import files in mockGraph are routes/middleware (framework entries), so none flagged
    expect(insights.zeroImportFiles).toEqual([]);

    // FlumeMap's static-analysis unresolved signals are split into 3 tiers;
    // external boundaries are excluded from totalCount.
    expect(insights.unresolvableRefs.map((u) => [u.kind, u.fileId, u.nodeId])).toEqual([
      [
        "unresolvable",
        "file:src/middleware/rateLimit.ts",
        "fn:src/middleware/rateLimit.ts#checkRateLimit",
      ],
    ]);
    expect(insights.dynamicRefs.map((u) => [u.kind, u.fileId, u.nodeId])).toEqual([
      [
        "dynamic",
        "file:src/lib/pluginLoader.ts",
        "fn:src/lib/pluginLoader.ts#loadPaymentAdapter",
      ],
    ]);
    expect(insights.externalRefs.map((u) => [u.kind, u.fileId, u.nodeId])).toEqual([
      [
        "external",
        "file:src/services/billing/stripeClient.ts",
        "fn:src/services/billing/stripeClient.ts#createPaymentIntent",
      ],
    ]);
    expect(insights.totalCount).toBe(
      insights.cycles.length +
        insights.zeroImportFiles.length +
        insights.heavilyDependedOn.length +
        insights.unusuallyLargeFiles.length +
        insights.unresolvableRefs.length +
        insights.dynamicRefs.length,
    );
  });

  it("deduplicates duplicate unresolved and cycle issue signals", () => {
    const graph: Graph = {
      metadata: {
        schemaVersion: SCHEMA_VERSION,
        generatedAt: "2026-12-15T00:00:00.000Z",
        frameworks: ["next"],
        resolutionStats: { totalImports: 1, resolvedImports: 1 },
      },
      nodes: [
        { id: "file:src/a.ts", kind: "file", role: "service" },
        { id: "file:src/b.ts", kind: "file", role: "service" },
      ],
      edges: [
        { kind: "imports", from: "file:src/a.ts", to: "file:src/b.ts" },
        { kind: "imports", from: "file:src/b.ts", to: "file:src/a.ts" },
      ],
    };
    const dataset = makeSyntheticDataset(graph);
    dataset.issues = [
      {
        id: "issue:cycle-a",
        kind: "cycle",
        severity: "warning",
        moduleId: "module:src",
        fileId: "file:src/a.ts",
        nodeId: "file:src/a.ts",
        title: "Cycle A",
        detail: "A <-> B",
        cyclePath: ["file:src/a.ts", "file:src/b.ts"],
      },
      {
        id: "issue:dyn-1",
        kind: "unresolved",
        severity: "error",
        moduleId: "module:src",
        fileId: "file:src/a.ts",
        nodeId: "fn:src/a.ts#load",
        title: "Dynamic import",
        detail: "Dynamic import",
        ref: {
          kind: "import",
          from: "fn:src/a.ts#load",
          codeSnippet: "import(path)",
          reason: "dynamic",
          line: 10,
        },
      },
      {
        id: "issue:dyn-1-dup",
        kind: "unresolved",
        severity: "error",
        moduleId: "module:src",
        fileId: "file:src/a.ts",
        nodeId: "fn:src/a.ts#load",
        title: "Dynamic import duplicate",
        detail: "Dynamic import",
        ref: {
          kind: "import",
          from: "fn:src/a.ts#load",
          codeSnippet: "import(path)",
          reason: "dynamic",
          line: 10,
        },
      },
    ];

    const insights = computeGraphInsights(dataset);
    expect(insights.cycles).toHaveLength(1);
    expect(insights.dynamicRefs).toHaveLength(1);
    expect(insights.dynamicRefs[0]?.kind).toBe("dynamic");
    expect(insights.dynamicRefs[0]?.metric).toBe("1");
    expect(insights.unresolvableRefs).toHaveLength(0);
    expect(insights.externalRefs).toHaveLength(0);
  });

  it("groups multiple unresolved references per file across all 3 tiers and sorts highest count first", () => {
    const graph: Graph = {
      metadata: {
        schemaVersion: SCHEMA_VERSION,
        generatedAt: "2026-12-15T00:00:00.000Z",
        frameworks: ["express"],
        resolutionStats: { totalImports: 2, resolvedImports: 2 },
      },
      nodes: [
        { id: "file:src/a.ts", kind: "file", role: "service" },
        { id: "file:src/b.ts", kind: "file", role: "service" },
      ],
      edges: [],
    };
    const dataset = makeSyntheticDataset(graph);
    const makeRef = (
      id: string,
      fileId: string,
      reason: "unresolvable" | "dynamic" | "external",
      line: number,
    ) => ({
      id,
      kind: "unresolved" as const,
      severity: "error" as const,
      moduleId: "module:src",
      fileId,
      nodeId: fileId,
      title: id,
      detail: id,
      ref: { kind: "call" as const, from: fileId, codeSnippet: `${id}()`, reason, line },
    });
    dataset.issues = [
      makeRef("e1", "file:src/a.ts", "external", 1),
      makeRef("e2", "file:src/b.ts", "external", 2),
      makeRef("e3", "file:src/b.ts", "external", 3),
      makeRef("e4", "file:src/b.ts", "external", 4),
      makeRef("d1", "file:src/a.ts", "dynamic", 5),
      makeRef("d2", "file:src/a.ts", "dynamic", 6),
      makeRef("u1", "file:src/a.ts", "unresolvable", 7),
      makeRef("u2", "file:src/a.ts", "unresolvable", 8),
    ];

    const insights = computeGraphInsights(dataset);
    expect(insights.externalRefs.map((x) => [x.fileId, x.metric])).toEqual([
      ["file:src/b.ts", "3"],
      ["file:src/a.ts", "1"],
    ]);
    expect(insights.dynamicRefs.map((x) => [x.fileId, x.metric])).toEqual([
      ["file:src/a.ts", "2"],
    ]);
    expect(insights.unresolvableRefs.map((x) => [x.fileId, x.metric])).toEqual([
      ["file:src/a.ts", "2"],
    ]);
    expect(insights.totalCount).toBe(
      insights.cycles.length +
        insights.zeroImportFiles.length +
        insights.heavilyDependedOn.length +
        insights.unusuallyLargeFiles.length +
        insights.unresolvableRefs.length +
        insights.dynamicRefs.length,
    );
  });

  it("excludes page/route/layout/middleware, entry-linked files, and test files from zero-import signals", () => {
    const graph: Graph = {
      metadata: {
        schemaVersion: SCHEMA_VERSION,
        generatedAt: "2026-12-15T00:00:00.000Z",
        frameworks: ["next"],
        resolutionStats: { totalImports: 2, resolvedImports: 2 },
      },
      nodes: [
        { id: "file:src/app/page.tsx", kind: "file", role: "component" },
        { id: "file:src/app/layout.tsx", kind: "file", role: "component" },
        { id: "file:src/app/api/health/route.ts", kind: "file", role: "utility" },
        { id: "file:src/app/default.tsx", kind: "file", role: "default_fallback" },
        { id: "file:src/app/forbidden.tsx", kind: "file", role: "forbidden" },
        { id: "file:src/app/unauthorized.tsx", kind: "file", role: "unauthorized" },
        { id: "file:src/app/global-not-found.tsx", kind: "file", role: "not_found" },
        { id: "file:src/instrumentation.ts", kind: "file", role: "instrumentation" },
        { id: "file:src/instrumentation-client.ts", kind: "file", role: "instrumentation" },
        { id: "file:src/middleware.ts", kind: "file", role: "utility" },
        { id: "file:src/boot.ts", kind: "file", role: "utility" },
        { id: "entry:cli:boot", kind: "entry_point", parentId: "file:src/boot.ts", label: "CLI boot" },
        { id: "file:src/utils/math.test.ts", kind: "file", role: "utility" },
        { id: "file:src/__tests__/helper.ts", kind: "file", role: "utility" },
        { id: "file:src/unused/deadHelper.ts", kind: "file", role: "utility" },
        { id: "file:src/cycleA.ts", kind: "file", role: "service" },
        { id: "file:src/cycleB.ts", kind: "file", role: "service" },
      ],
      edges: [
        { kind: "imports", from: "file:src/cycleA.ts", to: "file:src/cycleB.ts" },
        { kind: "imports", from: "file:src/cycleB.ts", to: "file:src/cycleA.ts" },
      ],
    };

    const insights = computeGraphInsights(makeSyntheticDataset(graph));
    expect(insights.zeroImportFiles.map((z) => z.fileId)).toEqual([
      "file:src/unused/deadHelper.ts",
    ]);
    expect(insights.cycles.map((c) => c.fileId)).toEqual(["file:src/cycleA.ts"]);
  });

  it("excludes *.config.* framework and tool config files from zero-import signals", () => {
    const graph: Graph = {
      metadata: {
        schemaVersion: SCHEMA_VERSION,
        generatedAt: "2026-12-15T00:00:00.000Z",
        frameworks: ["next"],
        resolutionStats: { totalImports: 0, resolvedImports: 0 },
      },
      nodes: [
        { id: "file:next.config.ts", kind: "file", role: "utility" },
        { id: "file:vite.config.mjs", kind: "file", role: "utility" },
        { id: "file:tailwind.config.js", kind: "file", role: "utility" },
        { id: "file:eslint.config.mjs", kind: "file", role: "utility" },
        { id: "file:packages/ui/vitest.config.ts", kind: "file", role: "utility" },
        { id: "file:src/unused/orphan.ts", kind: "file", role: "utility" },
      ],
      edges: [],
    };

    const insights = computeGraphInsights(makeSyntheticDataset(graph));
    expect(insights.zeroImportFiles.map((z) => z.fileId)).toEqual([
      "file:src/unused/orphan.ts",
    ]);
  });

  it("detects cycles iteratively on deep import chains without overflowing the call stack", () => {
    const chainLength = 2500;
    const nodes: Graph["nodes"] = [];
    const edges: Graph["edges"] = [];

    for (let i = 0; i < chainLength; i += 1) {
      nodes.push({
        id: `file:src/chain/node_${String(i).padStart(4, "0")}.ts`,
        kind: "file",
        role: "service",
      });
      if (i > 0) {
        edges.push({
          kind: "imports",
          from: `file:src/chain/node_${String(i - 1).padStart(4, "0")}.ts`,
          to: `file:src/chain/node_${String(i).padStart(4, "0")}.ts`,
        });
      }
    }

    // Add a 2-node cycle at the tail of the deep chain
    nodes.push(
      { id: "file:src/chain/tailA.ts", kind: "file", role: "service" },
      { id: "file:src/chain/tailB.ts", kind: "file", role: "service" },
    );
    edges.push(
      {
        kind: "imports",
        from: `file:src/chain/node_${String(chainLength - 1).padStart(4, "0")}.ts`,
        to: "file:src/chain/tailA.ts",
      },
      { kind: "imports", from: "file:src/chain/tailA.ts", to: "file:src/chain/tailB.ts" },
      { kind: "imports", from: "file:src/chain/tailB.ts", to: "file:src/chain/tailA.ts" },
    );

    const graph: Graph = {
      metadata: {
        schemaVersion: SCHEMA_VERSION,
        generatedAt: "2026-12-15T00:00:00.000Z",
        frameworks: ["next"],
        resolutionStats: { totalImports: edges.length, resolvedImports: edges.length },
      },
      nodes,
      edges,
    };

    const insights = computeGraphInsights(makeSyntheticDataset(graph));
    expect(insights.cycles.map((c) => c.fileId)).toEqual(["file:src/chain/tailA.ts"]);
    expect(insights.cycles[0]?.metric).toBe("2 files");
  });

  it("flags undocumented exported, entry-point, and >=25-line functions while ignoring short private helpers and excluding them from totalCount", () => {
    const graph: Graph = {
      metadata: {
        schemaVersion: SCHEMA_VERSION,
        generatedAt: "2026-12-15T00:00:00.000Z",
        frameworks: ["express"],
        resolutionStats: { totalImports: 0, resolvedImports: 0 },
      },
      nodes: [
        { id: "file:src/service.ts", kind: "file", role: "service" },
        { id: "entry:http:GET /health", kind: "entry_point", parentId: "file:src/service.ts", label: "GET /health" },
        {
          id: "fn:src/service.ts#shortPrivateHelper",
          kind: "function",
          parentId: "file:src/service.ts",
          startLine: 1,
          endLine: 10,
        },
        {
          id: "fn:src/service.ts#boundary24Lines",
          kind: "function",
          parentId: "file:src/service.ts",
          startLine: 12,
          endLine: 35,
        },
        {
          id: "fn:src/service.ts#exportedUndoc",
          kind: "function",
          parentId: "file:src/service.ts",
          startLine: 37,
          endLine: 40,
          exported: true,
        },
        {
          id: "fn:src/service.ts#entryHandler",
          kind: "function",
          parentId: "file:src/service.ts",
          startLine: 42,
          endLine: 45,
        },
        {
          id: "fn:src/service.ts#longPrivateFn",
          kind: "function",
          parentId: "file:src/service.ts",
          startLine: 50,
          endLine: 74,
        },
        {
          id: "fn:src/service.ts#documentedExport",
          kind: "function",
          parentId: "file:src/service.ts",
          startLine: 80,
          endLine: 120,
          exported: true,
          jsdoc: "Already documented.",
        },
      ],
      edges: [
        {
          kind: "handles",
          from: "entry:http:GET /health",
          to: "fn:src/service.ts#entryHandler",
          order: 0,
        },
      ],
    };

    const insights = computeGraphInsights(makeSyntheticDataset(graph));
    expect(insights.missingJsdoc.map((item) => [item.nodeId, item.fileId, item.metric])).toEqual([
      ["fn:src/service.ts#entryHandler", "file:src/service.ts", "entry"],
      ["fn:src/service.ts#exportedUndoc", "file:src/service.ts", "export"],
      ["fn:src/service.ts#longPrivateFn", "file:src/service.ts", "25L"],
    ]);
    expect(insights.totalCount).toBe(
      insights.cycles.length +
        insights.zeroImportFiles.length +
        insights.heavilyDependedOn.length +
        insights.unusuallyLargeFiles.length +
        insights.unresolvableRefs.length +
        insights.dynamicRefs.length,
    );
  });

  it("populates missingJsdoc from overview functions and handlesEdges before any flow is fetched", () => {
    const dataset = buildDatasetFromApi(
      {
        repoName: "api-repo",
        metadata: {
          schemaVersion: SCHEMA_VERSION,
          generatedAt: "2026-12-15T00:00:00.000Z",
          frameworks: ["express"],
          resolutionStats: { totalImports: 0, resolvedImports: 0 },
        },
        modules: [{ id: "module:src", fileCount: 1, entryPointCount: 1 }],
        files: [{ id: "file:src/handler.ts", kind: "file", role: "api_endpoint", parentId: "module:src" }],
        functions: [
          {
            id: "fn:src/handler.ts#getUser",
            kind: "function",
            parentId: "file:src/handler.ts",
            startLine: 1,
            endLine: 5,
          },
          {
            id: "fn:src/handler.ts#helper",
            kind: "function",
            parentId: "file:src/handler.ts",
            startLine: 7,
            endLine: 12,
            exported: true,
          },
          {
            id: "fn:src/handler.ts#documented",
            kind: "function",
            parentId: "file:src/handler.ts",
            startLine: 14,
            endLine: 20,
            exported: true,
            jsdoc: "Has JSDoc.",
          },
        ],
        importEdges: [],
        handlesEdges: [
          {
            kind: "handles",
            from: "entry:http:GET /user",
            to: "fn:src/handler.ts#getUser",
            order: 0,
          },
        ],
        moduleEdges: [],
        fileRoles: { api_endpoint: 1 },
        hubs: { imports: [], calls: [] },
        cycles: { imports: [], calls: [] },
        unresolved: { total: 0, byKind: {}, byReason: {}, items: [] },
      },
      {
        entries: [
          {
            id: "entry:http:GET /user",
            label: "GET /user",
            tag: "http",
            fileId: "file:src/handler.ts",
            moduleId: "module:src",
          },
        ],
        grouped: {},
      },
      {},
    );

    const insights = computeGraphInsights(dataset);
    expect(insights.missingJsdoc.map((item) => [item.nodeId, item.fileId, item.metric])).toEqual([
      ["fn:src/handler.ts#getUser", "file:src/handler.ts", "entry"],
      ["fn:src/handler.ts#helper", "file:src/handler.ts", "export"],
    ]);
  });
});
