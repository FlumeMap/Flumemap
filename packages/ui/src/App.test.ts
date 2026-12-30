import type { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDatasetFromApi,
  type EntriesResponse,
  type FlowResponse,
  type OverviewResponse,
} from "./api-dataset.js";
import { App } from "./App.js";
import { computeRepoOverviewMetrics } from "./detail-panel/index.js";
import { layoutArchitectureMap, layoutEntryPointFlow } from "./flow-layout.js";
import { computeArchFocusContext } from "./graph-highlight.js";
import { installJsdomGlobals } from "./test-setup.js";

function buildOverviewFixture(): OverviewResponse {
  const unresolvedItems = Array.from({ length: 205 }, (_, i) => ({
    kind: "call" as const,
    from:
      i === 0
        ? ("fn:src/routes/auth.ts#postLogin" as const)
        : (`fn:src/lib/util${i}.ts#helper${i}` as const),
    codeSnippet: `dynamicCall(${i})`,
    reason: i === 0 ? ("unresolvable" as const) : ("external" as const),
    line: 10 + i,
  }));

  return {
    repoName: "sample-app",
    metadata: {
      schemaVersion: 1,
      generatedAt: "2026-12-18T12:00:00.000Z",
      frameworks: ["express"],
      resolutionStats: { totalImports: 12, resolvedImports: 10 },
      filesFound: 3,
      filesParsed: 3,
    },
    modules: [
      { id: "module:src/routes", fileCount: 1, entryPointCount: 1 },
      { id: "module:src/services", fileCount: 2, entryPointCount: 0 },
    ],
    files: [
      { id: "file:src/routes/auth.ts", kind: "file", role: "api_endpoint", parentId: "module:src/routes" },
      { id: "file:src/services/login.ts", kind: "file", role: "service", parentId: "module:src/services" },
      { id: "file:src/services/token.ts", kind: "file", role: "utility", parentId: "module:src/services" },
    ],
    importEdges: [
      { kind: "imports", from: "file:src/routes/auth.ts", to: "file:src/services/login.ts" },
      { kind: "imports", from: "file:src/services/login.ts", to: "file:src/services/token.ts" },
    ],
    moduleEdges: [
      { from: "module:src/routes", to: "module:src/services", kind: "imports", count: 2 },
    ],
    fileRoles: { api_endpoint: 1, service: 1, utility: 1 },
    hubs: {
      imports: [{ nodeId: "file:src/services/login.ts", inDegree: 2, outDegree: 1, totalDegree: 3 }],
      calls: [],
    },
    cycles: { imports: [], calls: [] },
    unresolved: {
      total: unresolvedItems.length,
      byKind: { call: unresolvedItems.length },
      byReason: { unresolvable: 1, external: 204 },
      items: unresolvedItems,
    },
  };
}

function buildEntriesFixture(): EntriesResponse {
  const entries = [
    {
      id: "entry:http:POST /api/login",
      label: "POST /api/login",
      tag: "http",
      fileId: "file:src/routes/auth.ts",
      moduleId: "module:src/routes",
    },
  ];
  return { entries, grouped: { http: entries } };
}

function buildFlowFixture(): FlowResponse {
  return {
    entryPointId: "entry:http:POST /api/login",
    nodes: [
      {
        id: "entry:http:POST /api/login",
        kind: "entry_point",
        parentId: "file:src/routes/auth.ts",
        label: "POST /api/login",
      },
      {
        id: "fn:src/routes/auth.ts#postLogin",
        kind: "function",
        parentId: "file:src/routes/auth.ts",
        startLine: 12,
        endLine: 28,
        signature: "postLogin(req: Request, res: Response): Promise<void>",
      },
      {
        id: "fn:src/services/login.ts#authenticateUser",
        kind: "function",
        parentId: "file:src/services/login.ts",
        startLine: 5,
        endLine: 22,
        signature: "authenticateUser(email: string): Promise<User>",
        jsdoc: "Verify credentials and return the authenticated user.",
      },
    ],
    edges: [
      { kind: "handles", from: "entry:http:POST /api/login", to: "fn:src/routes/auth.ts#postLogin", order: 0 },
      { kind: "calls", from: "fn:src/routes/auth.ts#postLogin", to: "fn:src/services/login.ts#authenticateUser", order: 0 },
    ],
    unresolved: [
      {
        kind: "call",
        from: "fn:src/routes/auth.ts#postLogin",
        codeSnippet: "dynamicCall(0)",
        reason: "unresolvable",
        line: 10,
      },
    ],
  };
}

function createStubFetch(
  overview: OverviewResponse,
  entries: EntriesResponse,
  flow: FlowResponse,
) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "/api/overview") {
      return new Response(JSON.stringify(overview), { status: 200 });
    }
    if (url === "/api/entries") {
      return new Response(JSON.stringify(entries), { status: 200 });
    }
    if (url.startsWith("/api/flow?entry=")) {
      return new Response(JSON.stringify(flow), { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  });
}

async function flushUi(ticks = 4) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

describe("App live /api/* integration", () => {
  let dom: JSDOM;
  let root: Root;

  beforeEach(() => {
    dom = installJsdomGlobals();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.restoreAllMocks();
  });

  it("loads /api/overview and /api/entries on startup, lazily fetches /api/flow, and supports drill-down, Issues accordion, mode toggle, and URL sync", async () => {
    const overview = buildOverviewFixture();
    const entries = buildEntriesFixture();
    const flow = buildFlowFixture();

    const fetchMock = createStubFetch(overview, entries, flow);
    vi.stubGlobal("fetch", fetchMock);

    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);
    await act(async () => {
      root.render(createElement(App));
    });
    await flushUi();

    // 1. Startup fetches /api/overview and /api/entries ONLY (no /api/flow yet).
    const requestedUrls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(requestedUrls).toContain("/api/overview");
    expect(requestedUrls).toContain("/api/entries");
    expect(requestedUrls.some((u) => u.startsWith("/api/flow"))).toBe(false);
    expect(container.textContent).toContain("sample-app");
    expect(container.textContent).toContain("/api/login");

    // 2. Drill down into a Module from the Architecture Map -> syncs ?module= URL param.
    const moduleCard = Array.from(container.querySelectorAll("button, div")).find(
      (el) => el.textContent?.includes("src/routes") && el.getAttribute("data-id") === "module:src/routes",
    );
    if (moduleCard) {
      await act(async () => {
        (moduleCard as HTMLElement).click();
      });
      await flushUi();
    }

    // 3. Select an Entry Point -> lazily fetches /api/flow?entry=... and syncs ?entry= URL param.
    const sidebar = container.querySelector("aside")!;
    expect(sidebar).toBeTruthy();
    const entryButton = Array.from(sidebar.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("/api/login"),
    );
    expect(entryButton).toBeTruthy();
    await act(async () => {
      entryButton!.click();
    });
    await flushUi();

    const afterEntryUrls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(
      afterEntryUrls.some((u) => u === "/api/flow?entry=entry%3Ahttp%3APOST%20%2Fapi%2Flogin"),
    ).toBe(true);
    expect(dom.window.location.search).toContain("entry=entry");

    // 4. Return to Architecture Map -> clears ?entry= and keeps ?module= if set.
    const backToMapBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Architecture Map"),
    );
    expect(backToMapBtn).toBeTruthy();
    await act(async () => {
      backToMapBtn!.click();
    });
    await flushUi();
    expect(dom.window.location.search).not.toContain("entry=");

    // 5. Open Insights/Issues accordion (1 unresolvable ref counted in badge; 204 external boundaries collapsed by default).
    const insightsTab = Array.from(sidebar.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Insights"),
    );
    expect(insightsTab).toBeTruthy();
    await act(async () => {
      insightsTab!.click();
    });
    await flushUi();

    expect(insightsTab!.textContent).toContain("1");
    expect(sidebar.textContent).not.toContain("Show 50 more");
    const externalGroupBtn = Array.from(sidebar.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("External boundaries"),
    );
    expect(externalGroupBtn).toBeTruthy();
    expect(externalGroupBtn!.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      externalGroupBtn!.click();
    });
    await flushUi();
    expect(sidebar.textContent).toContain("Show 50 more");

    // 6. Click an unresolved issue in the accordion -> selects its FunctionNode in DetailLedger.
    const issueBtn = Array.from(sidebar.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("auth.ts"),
    );
    expect(issueBtn).toBeTruthy();
    await act(async () => {
      issueBtn!.click();
    });
    await flushUi();

    // 7. Plain-English mode shows deterministic fallback; Code mode shows signature, file:line, File.role, and Unresolved Reference.
    expect(container.textContent).toContain("api_endpoint · POST /api/login → authenticateUser");

    const codeToggle = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Code",
    );
    expect(codeToggle).toBeTruthy();
    await act(async () => {
      codeToggle!.click();
    });
    await flushUi();

    expect(container.textContent).toContain("postLogin(req: Request, res: Response): Promise<void>");
    expect(container.textContent).toContain("src/routes/auth.ts:12-28");
    expect(container.textContent).toContain("api_endpoint");
    expect(container.textContent).toContain("dynamicCall(0)");
  });

  it("initializes from ?module= and ?entry= URL query params", async () => {
    dom = installJsdomGlobals(
      "http://127.0.0.1:4310/?module=module%3Asrc%2Froutes&entry=entry%3Ahttp%3APOST%20%2Fapi%2Flogin",
    );
    const overview = buildOverviewFixture();
    const entries = buildEntriesFixture();
    const flow = buildFlowFixture();

    const fetchMock = createStubFetch(overview, entries, flow);
    vi.stubGlobal("fetch", fetchMock);

    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);
    await act(async () => {
      root.render(createElement(App));
    });
    await flushUi();

    const requestedUrls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(requestedUrls).toContain("/api/overview");
    expect(requestedUrls).toContain("/api/entries");
    expect(requestedUrls).toContain("/api/flow?entry=entry%3Ahttp%3APOST%20%2Fapi%2Flogin");
    expect(container.textContent).toContain("Architecture Map");
  });

  it("auto-collapses multi-function files for 150+ node flows and allows single-file override", async () => {
    const overview = buildOverviewFixture();
    const entries = buildEntriesFixture();
    const fnNodes = Array.from({ length: 155 }, (_, i) => ({
      id: `fn:src/services/file${Math.floor(i / 3)}.ts#fn${i}` as const,
      kind: "function" as const,
      parentId: `file:src/services/file${Math.floor(i / 3)}.ts` as const,
      startLine: 1,
      endLine: 10,
    }));
    const fileNodes = Array.from({ length: 52 }, (_, f) => ({
      id: `file:src/services/file${f}.ts` as const,
      kind: "file" as const,
      role: "service",
      parentId: "module:src/services" as const,
    }));
    const flow: FlowResponse = {
      entryPointId: "entry:http:POST /api/login",
      nodes: [
        {
          id: "entry:http:POST /api/login",
          kind: "entry_point",
          parentId: "file:src/routes/auth.ts",
          label: "POST /api/login",
        },
        ...fileNodes,
        ...fnNodes,
      ],
      edges: [
        { kind: "handles", from: "entry:http:POST /api/login", to: fnNodes[0]!.id, order: 0 },
        ...fnNodes.slice(1).map((fn, idx) => ({
          kind: "calls" as const,
          from: fnNodes[idx]!.id,
          to: fn.id,
          order: 0,
        })),
      ],
      unresolved: [],
    };

    const dataset = buildDatasetFromApi(overview, entries, {
      "entry:http:POST /api/login": flow,
    });
    const res1 = await layoutEntryPointFlow({
      dataset,
      entryPointId: "entry:http:POST /api/login",
      viewMode: "plain",
      depthCap: 200,
    });
    expect(res1.reachableCount).toBe(156);
    expect(res1.autoCollapsed).toBe(true);
    const collapsedContainers = res1.nodes.filter(
      (n) => n.type === "fileContainerNode" && Boolean((n.data as { isCollapsed?: boolean }).isCollapsed),
    );
    expect(collapsedContainers.length).toBeGreaterThan(10);

    // Expanding a single file keeps all other multi-function files collapsed.
    const res2 = await layoutEntryPointFlow({
      dataset,
      entryPointId: "entry:http:POST /api/login",
      viewMode: "plain",
      depthCap: 200,
      fileCollapseOverrides: { "file:src/services/file0.ts": false },
    });
    expect(res2.autoCollapsed).toBe(true);
    const file0 = res2.nodes.find((n) => n.id === "file:src/services/file0.ts");
    const file1 = res2.nodes.find((n) => n.id === "file:src/services/file1.ts");
    expect((file0?.data as { isCollapsed?: boolean }).isCollapsed).toBe(false);
    expect((file1?.data as { isCollapsed?: boolean }).isCollapsed).toBe(true);
  });

  it("renders Architecture Map edges and Overview metrics before any Flow is fetched", async () => {
    const overview = buildOverviewFixture();
    const dataset = buildDatasetFromApi(overview, { entries: [], grouped: {} }, {});
    expect(dataset.graph.edges).toEqual([
      { kind: "imports", from: "file:src/routes/auth.ts", to: "file:src/services/login.ts" },
      { kind: "imports", from: "file:src/services/login.ts", to: "file:src/services/token.ts" },
    ]);

    const arch = await layoutArchitectureMap({
      dataset,
      expandedModuleId: "module:src/services",
    });
    expect(arch.edges).toHaveLength(1);
    expect(arch.edges[0]?.source).toBe("module:.");
    expect(arch.edges[0]?.target).toBe("module:src/services");
    // buildArchitectureEdges emits per-file targetHandle when the target module is expanded
    expect(arch.edges[0]?.targetHandle).toMatch(/^file:src\/services\/login\.ts:target:/);

    const servicesNode = arch.nodes.find((n) => n.id === "module:src/services");
    const fileInOut = (
      servicesNode?.data as { fileInOut?: Record<string, { inCount: number; outCount: number }> }
    )?.fileInOut;
    expect(fileInOut?.["file:src/routes/auth.ts"]).toEqual({ inCount: 0, outCount: 1 });
    expect(fileInOut?.["file:src/services/login.ts"]).toEqual({ inCount: 1, outCount: 1 });
    expect(fileInOut?.["file:src/services/token.ts"]).toEqual({ inCount: 1, outCount: 0 });

    const focus = computeArchFocusContext(dataset, null, "file:src/services/login.ts", null);
    expect(focus.hasSelection).toBe(true);
    expect(focus.selectedFileId).toBe("file:src/services/login.ts");
    expect([...focus.connectedModules].sort()).toEqual([
      "module:src/routes",
      "module:src/services",
    ]);

    // Selecting a FunctionNode on the Architecture Map resolves to its owning file
    // even before any Flow loads that fn: node into allNodesById.
    const fnFocusUnloaded = computeArchFocusContext(
      dataset,
      null,
      "fn:src/services/login.ts#unloadedFn",
      null,
    );
    expect(fnFocusUnloaded.hasSelection).toBe(true);
    expect(fnFocusUnloaded.selectedFileId).toBe("file:src/services/login.ts");
    expect([...fnFocusUnloaded.connectedModules].sort()).toEqual([
      "module:src/routes",
      "module:src/services",
    ]);

    dataset.allNodesById["fn:src/services/login.ts#login"] = {
      id: "fn:src/services/login.ts#login",
      kind: "function",
      parentId: "file:src/services/login.ts",
    };
    const fnFocus = computeArchFocusContext(
      dataset,
      null,
      "fn:src/services/login.ts#login",
      null,
    );
    expect(fnFocus.hasSelection).toBe(true);
    expect(fnFocus.selectedFileId).toBe("file:src/services/login.ts");
    expect([...fnFocus.connectedModules].sort()).toEqual([
      "module:src/routes",
      "module:src/services",
    ]);

    const metrics = computeRepoOverviewMetrics(dataset, {});
    expect(metrics.internalImports).toBe(2);
    expect(metrics.totalImports).toBe(12);
    expect(metrics.mostDependedOn.length).toBeGreaterThan(0);
    expect(metrics.mostDependedOn[0]?.file.id).toBe("file:src/services/login.ts");
    expect(metrics.mostDependedOn[0]?.inCount).toBe(1);
    expect(metrics.mostDependedOn[0]?.totalCount).toBe(2);
    expect(metrics.readingStarts.map((f) => f.id)).toEqual(["file:src/routes/auth.ts"]);
  });

  it("applies Summary precedence in Plain-English Mode, preserves raw metadata in Code Mode, and shows quiet Summary Coverage counts separately from warnings", async () => {
    const overview = buildOverviewFixture();
    overview.files = [
      {
        id: "file:src/routes/auth.ts",
        kind: "file",
        role: "api_endpoint",
        parentId: "module:src/routes",
        hash: "hash-auth",
      },
      {
        id: "file:src/services/login.ts",
        kind: "file",
        role: "service",
        parentId: "module:src/services",
        hash: "hash-login",
      },
      {
        id: "file:src/services/token.ts",
        kind: "file",
        role: "utility",
        parentId: "module:src/services",
        hash: "hash-token",
      },
    ];
    overview.summaries = {
      version: 1,
      entries: {
        "file:src/routes/auth.ts": {
          hash: "hash-auth",
          text: "Fresh cached summary for auth routes.",
          source: "llm",
        },
        "file:src/services/login.ts": {
          hash: "outdated-login-hash",
          text: "Stale cached summary for login service.",
          source: "agent",
        },
        "fn:src/services/login.ts#authenticateUser": {
          hash: "outdated-fn-hash",
          text: "Old cached login function summary.",
          source: "llm",
        },
      },
    };
    overview.summaryFreshness = {
      "file:src/routes/auth.ts": "fresh",
      "file:src/services/login.ts": "stale",
      "file:src/services/token.ts": "missing",
      "fn:src/services/login.ts#authenticateUser": "stale",
    };

    const entries = buildEntriesFixture();
    const flow = buildFlowFixture();
    const fetchMock = createStubFetch(overview, entries, flow);
    vi.stubGlobal("fetch", fetchMock);

    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);
    await act(async () => {
      root.render(createElement(App));
    });
    await flushUi();

    // 1. Open Files tab in Navigator: verify quiet Summary Coverage filter counts.
    const sidebar = container.querySelector("aside")!;
    const insightsTab = Array.from(sidebar.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Insights"),
    );
    expect(insightsTab!.textContent).toContain("1"); // Only 1 unresolvable ref, NOT missing summaries.

    const filesTab = Array.from(sidebar.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Files",
    );
    expect(filesTab).toBeTruthy();
    await act(async () => {
      filesTab!.click();
    });
    await flushUi();

    const coverageSection = sidebar.querySelector('[data-testid="summary-coverage-filter"]');
    expect(coverageSection).toBeTruthy();
    expect(coverageSection!.textContent).toContain("Fresh");
    expect(coverageSection!.textContent).toContain("Stale");
    expect(coverageSection!.textContent).toContain("Missing");
    expect(coverageSection!.querySelector('[data-testid="coverage-count-fresh"]')?.textContent).toBe("0fn1fl");
    expect(coverageSection!.querySelector('[data-testid="coverage-count-stale"]')?.textContent).toBe("0fn1fl");
    expect(coverageSection!.querySelector('[data-testid="coverage-count-missing"]')?.textContent).toBe("0fn1fl");

    // 2. Toggle Fresh / Stale / Missing coverage filters on and off and verify filtered file list.
    const freshBtn = coverageSection!.querySelector('button[data-coverage="fresh"]') as HTMLButtonElement;
    const staleBtn = coverageSection!.querySelector('button[data-coverage="stale"]') as HTMLButtonElement;
    const missingBtn = coverageSection!.querySelector('button[data-coverage="missing"]') as HTMLButtonElement;
    expect(freshBtn.getAttribute("title")).toBe("Summary matches current source code\n0 functions / 1 file");
    expect(staleBtn.getAttribute("title")).toBe("Source changed since summary was written\n0 functions / 1 file");
    expect(missingBtn.getAttribute("title")).toBe("No summary written yet\n0 functions / 1 file");
    expect(freshBtn).toBeTruthy();
    expect(staleBtn).toBeTruthy();
    expect(missingBtn.className).toContain("border-dashed");
    expect(sidebar.querySelector('[data-testid="coverage-filtered-files"]')).toBeNull();
    await act(async () => {
      freshBtn.click();
    });
    await flushUi();
    expect(freshBtn.getAttribute("aria-pressed")).toBe("true");
    const freshItemButtons = Array.from(
      sidebar.querySelectorAll('button[data-testid="coverage-filtered-file-item"]'),
    ) as HTMLButtonElement[];
    expect(freshItemButtons.map((el) => el.textContent?.trim())).toEqual(["src/routes/auth.ts"]);

    // Clicking a filtered file row selects the file and shows its Summary in the inspector.
    await act(async () => {
      freshItemButtons[0]!.click();
    });
    await flushUi();
    expect(container.textContent).toContain("Fresh cached summary for auth routes.");

    await act(async () => {
      staleBtn.click();
    });
    await flushUi();
    expect(staleBtn.getAttribute("aria-pressed")).toBe("true");
    expect(staleBtn.className).toContain("amber");
    const staleItems = Array.from(
      sidebar.querySelectorAll('button[data-testid="coverage-filtered-file-item"]'),
    ).map((el) => el.textContent?.trim());
    expect(staleItems).toEqual(["src/services/login.ts"]);

    await act(async () => {
      missingBtn.click();
    });
    await flushUi();
    expect(missingBtn.getAttribute("aria-pressed")).toBe("true");
    expect(missingBtn.className).toContain("rose");
    const missingItems = Array.from(
      sidebar.querySelectorAll('button[data-testid="coverage-filtered-file-item"]'),
    ).map((el) => el.textContent?.trim());
    expect(missingItems).toEqual(["src/services/token.ts"]);

    await act(async () => {
      missingBtn.click();
    });
    await flushUi();
    expect(missingBtn.getAttribute("aria-pressed")).toBe("false");
    expect(sidebar.querySelector('[data-testid="coverage-filtered-files"]')).toBeNull();

    // 3. Load flow first so fn:src/services/login.ts#authenticateUser is available.
    const entriesTab = Array.from(sidebar.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Entries",
    );
    await act(async () => {
      entriesTab!.click();
    });
    await flushUi();
    const clearModBtn = sidebar.querySelector(
      'button[aria-label="Clear module filter"]',
    ) as HTMLButtonElement | null;
    if (clearModBtn) {
      await act(async () => {
        clearModBtn.click();
      });
      await flushUi();
    }
    const loginEntryBtn = Array.from(sidebar.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("/api/login"),
    );
    expect(loginEntryBtn).toBeTruthy();
    await act(async () => {
      loginEntryBtn!.click();
    });
    await flushUi();

    // Return to Architecture Map with no selection to inspect Files in RepoOverview.
    const backToMapBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Architecture Map"),
    );
    await act(async () => {
      backToMapBtn!.click();
    });
    await flushUi();

    const closeInspectorBtn = container.querySelector('button[aria-label="Close inspector"]') as HTMLButtonElement | null;
    if (closeInspectorBtn) {
      await act(async () => {
        closeInspectorBtn.click();
      });
      await flushUi();
    }

    // 4. Click a File with a fresh Summary -> shows fresh text, no stale badge.
    const authFileBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("src/routes/auth.ts"),
    );
    expect(authFileBtn).toBeTruthy();
    await act(async () => {
      authFileBtn!.click();
    });
    await flushUi();
    expect(container.textContent).toContain("Fresh cached summary for auth routes.");
    expect(container.querySelector('[data-testid="summary-stale-badge"]')).toBeNull();

    // 5. Close inspector and click a File with a stale Summary -> shows stale text + quiet stale badge.
    const closeAuthBtn = container.querySelector('button[aria-label="Close inspector"]') as HTMLButtonElement | null;
    expect(closeAuthBtn).toBeTruthy();
    await act(async () => {
      closeAuthBtn!.click();
    });
    await flushUi();

    const loginFileBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("src/services/login.ts"),
    );
    expect(loginFileBtn).toBeTruthy();
    await act(async () => {
      loginFileBtn!.click();
    });
    await flushUi();
    expect(container.textContent).toContain("Stale cached summary for login service.");
    expect(container.querySelector('[data-testid="summary-stale-badge"]')?.textContent).toBe("stale");

    // 6. Click authenticateUser inside FileInspector -> Plain-English shows stale Summary + stale badge.
    const authUserFnBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("authenticateUser"),
    );
    expect(authUserFnBtn).toBeTruthy();
    await act(async () => {
      authUserFnBtn!.click();
    });
    await flushUi();
    expect(container.textContent).toContain("Old cached login function summary.");
    expect(container.querySelector('[data-testid="summary-stale-badge"]')?.textContent).toBe("stale");

    // 7. Switch to Code Mode -> shows file:line, signature, and raw JSDoc unchanged (no stale summary).
    const codeToggle = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Code",
    );
    expect(codeToggle).toBeTruthy();
    await act(async () => {
      codeToggle!.click();
    });
    await flushUi();
    expect(container.textContent).toContain("src/services/login.ts:5-22");
    expect(container.textContent).toContain("authenticateUser(email: string): Promise<User>");
    expect(container.textContent).toContain("Verify credentials and return the authenticated user.");
    expect(container.textContent).not.toContain("Old cached login function summary.");
  });
});
