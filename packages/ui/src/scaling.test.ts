import type { JSDOM } from "jsdom";
import ELK from "elkjs/lib/elk.bundled.js";
import type { EntriesResponse, FlowResponse, OverviewResponse } from "@flumemap/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDatasetFromApi } from "./api-dataset.js";
import { App } from "./App.js";
import { RightDetailPane } from "./detail-panel/index.js";
import { layoutEntryPointFlow } from "./flow-layout.js";
import { installJsdomGlobals } from "./test-setup.js";

describe("Large-repo dataset & flow scaling", () => {
  it("pre-indexes module issues and deduplicates parallel edges before elk.layout", async () => {
    const overview: OverviewResponse = {
      repoName: "large-repo",
      metadata: {
        schemaVersion: 1,
        generatedAt: "2026-01-01T00:00:00.000Z",
        frameworks: ["express"],
        filesFound: 2,
        filesParsed: 2,
        filesSkipped: [],
        resolutionStats: {
          totalImports: 1,
          resolvedImports: 1,
        },
      },
      modules: [
        {
          id: "module:src/a",
          fileCount: 1,
          entryPointCount: 1,
        },
        {
          id: "module:src/b",
          fileCount: 1,
          entryPointCount: 0,
        },
      ],
      files: [
        { id: "file:src/a/route.ts", kind: "file", role: "api_endpoint", parentId: "module:src/a" },
        { id: "file:src/b/svc.ts", kind: "file", role: "service", parentId: "module:src/b" },
      ],
      importEdges: [],
      moduleEdges: [],
      fileRoles: { api_endpoint: 1, service: 1 },
      hubs: { imports: [], calls: [] },
      cycles: { imports: [], calls: [] },
      unresolved: {
        total: 5,
        byKind: { call: 5 },
        byReason: { unresolvable: 3, dynamic: 1, external: 1 },
        items: [
          {
            kind: "call",
            from: "fn:src/a/route.ts#handler",
            codeSnippet: "missing1()",
            reason: "unresolvable",
            line: 10,
          },
          {
            kind: "call",
            from: "fn:src/a/route.ts#handler",
            codeSnippet: "missing2()",
            reason: "unresolvable",
            line: 11,
          },
          {
            kind: "call",
            from: "fn:src/a/route.ts#handler",
            codeSnippet: "dyn1()",
            reason: "dynamic",
            line: 12,
          },
          {
            kind: "call",
            from: "fn:src/a/route.ts#handler",
            codeSnippet: "pkg.call()",
            reason: "external",
            line: 13,
          },
          {
            kind: "call",
            from: "fn:src/b/svc.ts#work1",
            codeSnippet: "missing3()",
            reason: "unresolvable",
            line: 20,
          },
        ],
      },
    };

    const entries: EntriesResponse = {
      entries: [
        {
          id: "entry:http:GET /items",
          label: "GET /items",
          tag: "http",
          fileId: "file:src/a/route.ts",
          moduleId: "module:src/a",
        },
      ],
      grouped: {},
    };

    // 5 distinct functions in svc.ts all called from handler in route.ts -> 5 parallel file-to-file edges
    const svcFns = Array.from({ length: 5 }, (_, i) => ({
      id: `fn:src/b/svc.ts#work${i}`,
      kind: "function" as const,
      symbol: `work${i}`,
      parentId: "file:src/b/svc.ts",
      hash: `h${i}`,
      startLine: i * 10 + 1,
      endLine: i * 10 + 5,
      isAnonymous: false,
    }));

    const flow: FlowResponse = {
      entryPointId: "entry:http:GET /items",
      nodes: [
        {
          id: "entry:http:GET /items",
          kind: "entry_point",
          label: "GET /items",
          parentId: "file:src/a/route.ts",
        },
        {
          id: "fn:src/a/route.ts#handler",
          kind: "function",
          symbol: "handler",
          parentId: "file:src/a/route.ts",
          hash: "h-route",
          startLine: 1,
          endLine: 20,
          isAnonymous: false,
        },
        ...svcFns,
      ],
      edges: [
        {
          kind: "handles",
          from: "entry:http:GET /items",
          to: "fn:src/a/route.ts#handler",
          order: 0,
        },
        ...svcFns.map((fn, i) => ({
          kind: "calls" as const,
          from: "fn:src/a/route.ts#handler",
          to: fn.id,
          order: i,
        })),
      ],
      unresolved: [],
    };

    const dataset = buildDatasetFromApi(overview, entries, {
      "entry:http:GET /items": flow,
    });

    const modA = dataset.modules.find((m) => m.node.id === "module:src/a");
    const modB = dataset.modules.find((m) => m.node.id === "module:src/b");
    expect(modA?.unresolvedCount).toBe(2);
    expect(modB?.unresolvedCount).toBe(1);
    expect(dataset.issues.filter((i) => i.kind === "unresolved")).toHaveLength(5);

    const elkSpy = vi.spyOn(ELK.prototype, "layout");
    try {
      const result = await layoutEntryPointFlow({
        dataset,
        entryPointId: "entry:http:GET /items",
        viewMode: "plain",
        depthCap: 8,
      });

      // All 6 React Flow edges (1 handles + 5 calls) are preserved for rendering
      expect(result.edges).toHaveLength(6);

      // But ELK only receives deduplicated (source -> target) edges:
      // 1 for entry -> file:src/a/route.ts (if not same container) and 1 for file:src/a/route.ts -> file:src/b/svc.ts
      const elkInput = elkSpy.mock.calls[0]?.[0] as {
        edges?: Array<{ sources: string[]; targets: string[] }>;
      };
      const pairKeys = (elkInput.edges ?? []).map((e) => `${e.sources[0]}->${e.targets[0]}`);
      expect(new Set(pairKeys).size).toBe(pairKeys.length);
      expect(
        pairKeys.filter((k) => k === "file:src/a/route.ts->file:src/b/svc.ts"),
      ).toHaveLength(1);
    } finally {
      elkSpy.mockRestore();
    }
  });

  describe("UI pagination", () => {
    let dom: JSDOM | null = null;
    let root: Root | null = null;

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      dom?.window.close();
      dom = null;
    });

    it("paginates Command Palette (⌘K) issues and DetailLedger module file lists", async () => {
      dom = installJsdomGlobals();

      const fileNodes = Array.from({ length: 120 }, (_, i) => ({
        id: `file:src/big/f${String(i).padStart(3, "0")}.ts`,
        kind: "file" as const,
        role: "service" as const,
        parentId: "module:src/big",
      }));

      const unresolvedItems = Array.from({ length: 120 }, (_, i) => ({
        kind: "call" as const,
        from: `fn:src/big/f${String(i).padStart(3, "0")}.ts#run`,
        codeSnippet: `dyn(${i})`,
        reason: "dynamic" as const,
        line: i + 1,
      }));

      const overview: OverviewResponse = {
        repoName: "big-repo",
        metadata: {
          schemaVersion: 1,
          generatedAt: "2026-12-19T00:00:00.000Z",
          frameworks: ["express"],
          resolutionStats: { totalImports: 1, resolvedImports: 1 },
          filesFound: 120,
          filesParsed: 120,
        },
        modules: [{ id: "module:src/big", fileCount: 120, entryPointCount: 0 }],
        files: fileNodes,
        importEdges: [],
        moduleEdges: [],
        fileRoles: { service: 120 },
        hubs: { imports: [], calls: [] },
        cycles: { imports: [], calls: [] },
        unresolved: {
          total: 120,
          byKind: { call: 120 },
          byReason: { dynamic: 120 },
          items: unresolvedItems,
        },
      };

      const dataset = buildDatasetFromApi(overview, { entries: [], grouped: {} }, {});

      // 1. Test Module Inspector file pagination through RightDetailPane
      const ledgerContainer = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(ledgerContainer);
      root = createRoot(ledgerContainer);

      await act(async () => {
        root!.render(
          createElement(RightDetailPane, {
            dataset,
            activeEntryPointId: null,
            selectedNodeId: "module:src/big",
            hoveredFileId: null,
            viewMode: "plain",
            canGoBack: false,
            onBack: () => {},
            onClose: () => {},
            onSelectNode: () => {},
            onSelectFile: () => {},
            onSelectEntryPoint: () => {},
            onViewModeChange: () => {},
          }),
        );
      });

      expect(ledgerContainer.textContent).toContain("src/big/f000.ts");
      expect(ledgerContainer.textContent).not.toContain("src/big/f060.ts");
      const showMoreFilesBtn = Array.from(ledgerContainer.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Show 50 more (70 remaining)"),
      );
      expect(showMoreFilesBtn).toBeDefined();

      await act(async () => {
        showMoreFilesBtn!.click();
      });
      expect(ledgerContainer.textContent).toContain("src/big/f060.ts");
      expect(ledgerContainer.textContent).toContain("Show 20 more (20 remaining)");

      await act(async () => {
        root!.unmount();
      });

      // 2. Test Command Palette (⌘K) issue pagination via App
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/api/overview")) {
          return new Response(JSON.stringify(overview), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/api/entries")) {
          return new Response(JSON.stringify({ entries: [], grouped: {} }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      try {
        const appContainer = dom.window.document.createElement("div");
        dom.window.document.body.appendChild(appContainer);
        root = createRoot(appContainer);

        await act(async () => {
          root!.render(createElement(App));
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 30));
        });

        // Open Command Palette via ⌘K
        await act(async () => {
          dom!.window.dispatchEvent(
            new dom!.window.KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }),
          );
        });

        const paletteInput = appContainer.querySelector(
          'input[placeholder="Jump to Entry Point or Issue"]',
        );
        expect(paletteInput).not.toBeNull();

        const showMoreIssuesBtn = Array.from(appContainer.querySelectorAll("button")).find((b) =>
          b.textContent?.includes("Show 50 more (70 remaining)"),
        );
        expect(showMoreIssuesBtn).toBeDefined();

        await act(async () => {
          showMoreIssuesBtn!.click();
        });
        expect(appContainer.textContent).toContain("Show 20 more (20 remaining)");
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("surfaces filesSkipped when non-zero, supports unlimited depthCap All, and syncs depthCap to URL", async () => {
      dom = installJsdomGlobals("http://127.0.0.1:4310/?entry=entry:http:GET%20/deep&depth=all");

      // Build a 25-deep call chain (> 20) to verify "All" is truly unlimited.
      const deepFns = Array.from({ length: 25 }, (_, i) => ({
        id: `fn:src/deep.ts#step${i}`,
        kind: "function" as const,
        symbol: `step${i}`,
        parentId: "file:src/deep.ts",
        hash: `h${i}`,
        startLine: i * 5 + 1,
        endLine: i * 5 + 4,
        isAnonymous: false,
      }));

      const overview: OverviewResponse = {
        repoName: "deep-repo",
        metadata: {
          schemaVersion: 1,
          generatedAt: "2026-12-19T00:00:00.000Z",
          frameworks: ["express"],
          resolutionStats: { totalImports: 1, resolvedImports: 1 },
          filesFound: 3,
          filesParsed: 1,
          filesSkipped: [
            { path: "src/broken.ts", reason: "parse_error" },
            { path: "assets/logo.png", reason: "unsupported_extension" },
          ],
        },
        modules: [{ id: "module:src", fileCount: 1, entryPointCount: 1 }],
        files: [{ id: "file:src/deep.ts", kind: "file", role: "api_endpoint", parentId: "module:src" }],
        importEdges: [],
        moduleEdges: [],
        fileRoles: { api_endpoint: 1 },
        hubs: { imports: [], calls: [] },
        cycles: { imports: [], calls: [] },
        unresolved: { total: 0, byKind: {}, byReason: {}, items: [] },
      };

      const entries: EntriesResponse = {
        entries: [
          {
            id: "entry:http:GET /deep",
            label: "GET /deep",
            tag: "http",
            fileId: "file:src/deep.ts",
            moduleId: "module:src",
          },
        ],
        grouped: {
          http: [
            {
              id: "entry:http:GET /deep",
              label: "GET /deep",
              tag: "http",
              fileId: "file:src/deep.ts",
              moduleId: "module:src",
            },
          ],
        },
      };

      const flow: FlowResponse = {
        entryPointId: "entry:http:GET /deep",
        nodes: [
          {
            id: "entry:http:GET /deep",
            kind: "entry_point",
            label: "GET /deep",
            parentId: "file:src/deep.ts",
          },
          ...deepFns,
        ],
        edges: [
          { kind: "handles", from: "entry:http:GET /deep", to: deepFns[0]!.id, order: 0 },
          ...deepFns.slice(1).map((fn, i) => ({
            kind: "calls" as const,
            from: deepFns[i]!.id,
            to: fn.id,
            order: 0,
          })),
        ],
        unresolved: [],
      };

      // Verify unlimited depthCap (Infinity) traverses all 25 steps without cap at 20.
      const dataset = buildDatasetFromApi(overview, entries, { "entry:http:GET /deep": flow });
      const unlimitedLayout = await layoutEntryPointFlow({
        dataset,
        entryPointId: "entry:http:GET /deep",
        viewMode: "plain",
        depthCap: Infinity,
      });
      expect(unlimitedLayout.truncatedCount).toBe(0);
      expect(unlimitedLayout.reachableCount).toBe(26);

      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/api/overview")) {
          return new Response(JSON.stringify(overview), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/api/entries")) {
          return new Response(JSON.stringify(entries), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes("/api/flow")) {
          return new Response(JSON.stringify(flow), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      try {
        const appContainer = dom.window.document.createElement("div");
        dom.window.document.body.appendChild(appContainer);
        root = createRoot(appContainer);

        await act(async () => {
          root!.render(createElement(App));
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 40));
        });

        // filesSkipped surfaced in HeaderBar
        expect(appContainer.textContent).toContain("2 skipped");

        // depthCap initialized from ?depth=all
        const select = appContainer.querySelector(
          'select[aria-label="Flow depth cap"]',
        ) as HTMLSelectElement | null;
        expect(select).not.toBeNull();
        expect(select!.value).toBe("all");

        // Changing depthCap updates URL query state
        await act(async () => {
          select!.value = "2";
          select!.dispatchEvent(new dom!.window.Event("change", { bubbles: true }));
        });
        expect(dom.window.location.search).toContain("depth=2");
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });
});
