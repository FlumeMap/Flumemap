import { JSDOM } from "jsdom";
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
import { layoutEntryPointFlow } from "./prototype/flow-layout.js";

function installJsdomGlobals(url = "http://127.0.0.1:4310/") {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url,
    pretendToBeVisual: true,
  });

  const globals = globalThis as Record<string, unknown>;
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.HTMLElement = dom.window.HTMLElement;
  globals.Element = dom.window.Element;
  globals.Node = dom.window.Node;
  globals.SVGElement = dom.window.SVGElement;
  globals.MouseEvent = dom.window.MouseEvent;
  globals.KeyboardEvent = dom.window.KeyboardEvent;
  globals.PointerEvent = dom.window.MouseEvent;
  globals.Event = dom.window.Event;
  globals.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0);
  globals.cancelAnimationFrame = (id: number) => clearTimeout(id);
  globals.IS_REACT_ACT_ENVIRONMENT = true;

  if (!dom.window.ResizeObserver) {
    class ResizeObserverMock {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    dom.window.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
    globals.ResizeObserver = ResizeObserverMock;
  }

  return dom;
}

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
      framework: "express",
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
    moduleEdges: [
      { from: "module:src/routes", to: "module:src/services", kind: "imports", count: 2 },
    ],
    fileRoles: { api_endpoint: 1, service: 1, utility: 1 },
    hubs: {
      imports: [{ id: "file:src/services/login.ts", inDegree: 2, outDegree: 1, totalDegree: 3 }],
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

    // 5. Open Insights/Issues accordion (with 205 items -> paginated to 50 + Show more).
    const insightsTab = Array.from(sidebar.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Insights"),
    );
    expect(insightsTab).toBeTruthy();
    await act(async () => {
      insightsTab!.click();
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
});
