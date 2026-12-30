import { SCHEMA_VERSION, type FileNode, type Graph } from "@flumemap/core/schema";
import type { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installJsdomGlobals } from "../test-setup.js";
import type { PrototypeDataset } from "../types.js";
import {
  applyRoleOverrides,
  buildOutgoingCallTargets,
  buildVscodeUri,
  computeRepoOverviewMetrics,
  countIssuesByFunction,
  findEntryPointForNode,
  formatFrameworkLabel,
  formatNodeDisplayName,
  popInspectorHistory,
  pushInspectorHistory,
  resolveScopeImportFileId,
} from "./helpers.js";
import { RightDetailPane } from "./index.js";

function buildDataset(): PrototypeDataset {
  const fileA: FileNode = {
    id: "file:src/routes/users.ts",
    kind: "file",
    role: "api_endpoint",
    parentId: "module:src/routes",
  };
  const fileB: FileNode = {
    id: "file:src/lib/db.ts",
    kind: "file",
    role: "unclassified",
    parentId: "module:src/lib",
  };
  const graph: Graph = {
    metadata: {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: "2026-12-19T00:00:00.000Z",
      frameworks: ["express"],
      resolutionStats: { totalImports: 3, resolvedImports: 1 },
    },
    nodes: [
      { id: "module:src/routes", kind: "module" },
      { id: "module:src/lib", kind: "module" },
      fileA,
      fileB,
      {
        id: "fn:src/lib/db.ts#queryUsers",
        kind: "function",
        parentId: fileB.id,
        startLine: 1,
        endLine: 10,
      },
    ],
    edges: [{ from: fileA.id, to: fileB.id, kind: "imports" }],
    unresolved: [],
  };

  return {
    repoName: "demo-app",
    graph,
    entryPoints: [],
    functionMeta: {
      "fn:src/lib/db.ts#queryUsers": {
        name: "queryUsers",
        signature: "queryUsers(): Promise<User[]>",
        deterministicFallback: "Queries users",
      },
    },
    issues: [],
    moduleEdges: [],
    modules: [
      {
        node: { id: "module:src/routes", kind: "module" },
        label: "src/routes",
        description: "Route handlers",
        files: [fileA],
        entryPoints: [],
        hubs: [],
        roleCounts: { api_endpoint: 1 },
        unresolvedCount: 0,
        cycleCount: 0,
      },
      {
        node: { id: "module:src/lib", kind: "module" },
        label: "src/lib",
        description: "Library helpers",
        files: [fileB],
        entryPoints: [],
        hubs: [{ fileId: fileB.id, path: "src/lib/db.ts", role: "unclassified", edgeCount: 1 }],
        roleCounts: { unclassified: 1 },
        unresolvedCount: 0,
        cycleCount: 0,
      },
    ],
    allNodesById: Object.fromEntries(graph.nodes.map((n) => [n.id, n])),
  };
}

describe("detail-panel helpers", () => {
  it("returns original dataset reference when roleOverrides is empty", () => {
    const dataset = buildDataset();
    expect(applyRoleOverrides(dataset, {})).toBe(dataset);
  });

  it("applies role overrides across nodes, allNodesById, module roleCounts, and hubs", () => {
    const dataset = buildDataset();
    const updated = applyRoleOverrides(dataset, { "file:src/lib/db.ts": "service" });

    expect((updated.allNodesById["file:src/lib/db.ts"] as FileNode).role).toBe("service");
    const libMod = updated.modules.find((m) => m.node.id === "module:src/lib");
    expect(libMod?.roleCounts).toEqual({ service: 1 });
    expect(libMod?.hubs[0]?.role).toBe("service");
    expect((dataset.allNodesById["file:src/lib/db.ts"] as FileNode).role).toBe("unclassified");
  });

  it("computes overview metrics including unclassified, reviewed, flagged, and reading starts", () => {
    const dataset = buildDataset();
    const metrics = computeRepoOverviewMetrics(dataset, {
      "file:src/routes/users.ts": "reviewed",
      "file:src/lib/db.ts": "flagged",
    });

    expect(metrics.fileCount).toBe(2);
    expect(metrics.internalImports).toBe(1);
    expect(metrics.totalImports).toBe(3);
    expect(metrics.unclassifiedCount).toBe(1);
    expect(metrics.reviewedCount).toBe(1);
    expect(metrics.flaggedCount).toBe(1);
    expect(metrics.unreviewedCount).toBe(0);
    expect(metrics.readingStarts.map((f) => f.id)).toEqual(["file:src/routes/users.ts"]);
    expect(metrics.mostDependedOn[0]?.file.id).toBe("file:src/lib/db.ts");
  });

  it("formats framework labels and node display names", () => {
    const dataset = buildDataset();
    expect(formatFrameworkLabel(["express"])).toBe("TypeScript / Express");
    expect(formatFrameworkLabel(["next", "fastify"])).toBe("TypeScript / Fastify, Next");
    expect(formatFrameworkLabel(["next", "express", "next"])).toBe("TypeScript / Express, Next");
    expect(formatFrameworkLabel([])).toBe("No framework detected");
    expect(formatFrameworkLabel(undefined)).toBe("No framework detected");
    expect(formatNodeDisplayName(dataset, "fn:src/lib/db.ts#queryUsers")).toBe("queryUsers");
    expect(formatNodeDisplayName(dataset, "file:src/lib/db.ts")).toBe("src/lib/db.ts");
  });
});

describe("RightDetailPane seam", () => {
  let dom: JSDOM;
  let root: Root | null = null;

  beforeEach(() => {
    dom = installJsdomGlobals();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount());
      root = null;
    }
    dom.window.close();
  });

  it("updates file role and review status locally and routes file selection to onSelectFile", async () => {
    const dataset = buildDataset();
    const onSelectFile = vi.fn();
    const onSelectNode = vi.fn();
    const container = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        createElement(RightDetailPane, {
          dataset,
          selectedNodeId: "file:src/lib/db.ts",
          viewMode: "plain",
          onClose: () => {},
          onSelectNode,
          onSelectFile,
          onSelectEntryPoint: () => {},
          onViewModeChange: () => {},
        }),
      );
    });

    const roleSelect = container.querySelector("select");
    expect(roleSelect?.value).toBe("unclassified");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        dom.window.HTMLSelectElement.prototype,
        "value",
      )!.set!;
      setter.call(roleSelect, "service");
      roleSelect!.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });
    expect(roleSelect?.value).toBe("service");

    const reviewedBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "Reviewed",
    );
    expect(reviewedBtn).toBeDefined();
    await act(async () => reviewedBtn!.click());
    expect(reviewedBtn?.className).toContain("text-emerald-300");

    const neighborBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("src/routes/users.ts"),
    );
    expect(neighborBtn).toBeDefined();
    await act(async () => neighborBtn!.click());
    expect(onSelectFile).toHaveBeenCalledWith("file:src/routes/users.ts");
    expect(onSelectNode).not.toHaveBeenCalled();
  });

  it("loads Code tab with scope header, call-token data-target-id hover/click, vscode URI, and expand toggle", async () => {
    const dataset = buildDataset();
    dataset.repoRoot = "/repo/demo";
    dataset.graph.nodes.push({
      id: "fn:src/routes/users.ts#getUsers",
      kind: "function",
      parentId: "file:src/routes/users.ts",
      startLine: 5,
      endLine: 8,
    });
    dataset.graph.edges.push({
      from: "fn:src/routes/users.ts#getUsers",
      to: "fn:src/lib/db.ts#queryUsers",
      kind: "calls",
    });
    dataset.allNodesById = Object.fromEntries(dataset.graph.nodes.map((n) => [n.id, n]));

    const fetchMock = vi.fn(async (_url: string | URL | Request) => ({
      ok: true,
      json: async () => ({
        file: "src/routes/users.ts",
        startLine: 5,
        endLine: 8,
        content: "export async function getUsers() {\n  return queryUsers();\n}",
        lineCount: 12,
        scopeBindings: {
          imports: [{ name: "queryUsers", specifier: "../lib/db.js" }],
          moduleVars: ["cache"],
          globals: ["process"],
        },
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const onSelectNode = vi.fn();
    const onSelectFile = vi.fn();
    const onHoverNode = vi.fn();
    const onHoverFile = vi.fn();
    const onHoverBlastTarget = vi.fn();
    const container = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(container);
    root = createRoot(container);

    try {
      await act(async () => {
        root!.render(
          createElement(RightDetailPane, {
            dataset,
            selectedNodeId: "fn:src/routes/users.ts#getUsers",
            viewMode: "code",
            onClose: () => {},
            onSelectNode,
            onSelectFile,
            onHoverFile,
            onHoverNode,
            onHoverBlastTarget,
            onSelectEntryPoint: () => {},
            onViewModeChange: () => {},
          }),
        );
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0]![0])).toContain(
        "/api/source?file=src%2Froutes%2Fusers.ts&start=5&end=8",
      );

      // Scope header is collapsed by default and expands on click.
      const scopeToggle = container.querySelector('[data-testid="scope-bindings-toggle"]');
      expect(scopeToggle?.getAttribute("aria-expanded")).toBe("false");
      await act(async () => (scopeToggle as HTMLButtonElement).click());
      expect(scopeToggle?.getAttribute("aria-expanded")).toBe("true");
      expect(container.textContent).toContain("../lib/db.js");
      expect(container.textContent).toContain("cache");
      expect(container.textContent).toContain("process");

      // Scope import chip highlights and jumps to the target file on the canvas.
      const scopeImportBtn = container.querySelector(
        '[data-target-file-id="file:src/lib/db.ts"]',
      ) as HTMLButtonElement | null;
      expect(scopeImportBtn).not.toBeNull();
      await act(async () => {
        scopeImportBtn!.dispatchEvent(new dom.window.MouseEvent("mouseover", { bubbles: true }));
      });
      expect(onHoverFile).toHaveBeenCalledWith("file:src/lib/db.ts");
      await act(async () => scopeImportBtn!.click());
      expect(onSelectFile).toHaveBeenCalledWith("file:src/lib/db.ts");

      // VS Code jump link includes absolute path and line.
      const vscodeLink = container.querySelector('[data-testid="vscode-jump-link"]');
      expect(vscodeLink?.getAttribute("href")).toBe(
        "vscode://file//repo/demo/src/routes/users.ts:5",
      );

      // Call token matching outgoing calls edge carries data-target-id and highlights/jumps.
      const callToken = container.querySelector(
        '[data-target-id="fn:src/lib/db.ts#queryUsers"]',
      ) as HTMLElement | null;
      expect(callToken).not.toBeNull();
      await act(async () => {
        callToken!.dispatchEvent(new dom.window.MouseEvent("mouseover", { bubbles: true }));
      });
      expect(onHoverNode).toHaveBeenCalledWith("fn:src/lib/db.ts#queryUsers");
      expect(onHoverBlastTarget).toHaveBeenCalledWith({
        fromId: "fn:src/routes/users.ts#getUsers",
        toId: "fn:src/lib/db.ts#queryUsers",
        direction: "downstream",
      });
      await act(async () => callToken!.click());
      expect(onSelectNode).toHaveBeenCalledWith("fn:src/lib/db.ts#queryUsers");

      // Expand button toggles width to 55vw.
      const paneWrapper = container.firstElementChild as HTMLElement;
      expect(paneWrapper.style.width).toBe("400px");
      const expandBtn = container.querySelector('[data-testid="inspector-expand-button"]') as HTMLButtonElement;
      await act(async () => expandBtn.click());
      expect(paneWrapper.style.width).toBe("55vw");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("clears highlighted code line when selectedNodeId switches externally", async () => {
    const dataset = buildDataset();
    dataset.repoRoot = "/repo/demo";
    dataset.graph.nodes.push({
      id: "fn:src/routes/users.ts#getUsers",
      kind: "function",
      parentId: "file:src/routes/users.ts",
      startLine: 10,
      endLine: 20,
    });
    // Ensure target function covers the same line 16 so a leaked highlight would light it up.
    const queryUsersNode = dataset.graph.nodes.find(
      (n) => n.id === "fn:src/lib/db.ts#queryUsers",
    );
    if (queryUsersNode && queryUsersNode.kind === "function") {
      queryUsersNode.startLine = 10;
      queryUsersNode.endLine = 20;
    }
    dataset.graph.unresolved = [
      {
        kind: "call",
        from: "fn:src/routes/users.ts#getUsers",
        reason: "external",
        codeSnippet: "fetchUsers()",
        line: 16,
      },
    ];
    dataset.allNodesById = Object.fromEntries(dataset.graph.nodes.map((n) => [n.id, n]));

    const lines10To20 = Array.from({ length: 11 }, (_, i) => `const line${10 + i} = ${10 + i};`).join("\n");
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const urlStr = String(url);
      const file = urlStr.includes("db.ts") ? "src/lib/db.ts" : "src/routes/users.ts";
      return {
        ok: true,
        json: async () => ({
          file,
          startLine: 10,
          endLine: 20,
          content: lines10To20,
          lineCount: 25,
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    const container = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(container);
    root = createRoot(container);

    let currentSelectedId = "file:src/routes/users.ts";
    let currentViewMode: "plain" | "code" = "plain";
    const renderPane = (selectedNodeId: string, viewMode: "plain" | "code", activeEntryPointId?: string) =>
      act(async () => {
        root!.render(
          createElement(RightDetailPane, {
            dataset,
            selectedNodeId,
            activeEntryPointId,
            viewMode,
            onClose: () => {},
            onSelectNode: (id) => {
              currentSelectedId = id;
            },
            onSelectFile: (id) => {
              currentSelectedId = id;
            },
            onSelectEntryPoint: () => {},
            onViewModeChange: (mode) => {
              currentViewMode = mode;
            },
          }),
        );
      });

    try {
      await renderPane(currentSelectedId, currentViewMode, "entry:http:GET /users");

      // Click the unresolved ref row to jump to getUsers at line 16.
      const refRow = container.querySelector('[data-testid="unresolved-ref-row"]') as HTMLElement | null;
      expect(refRow).not.toBeNull();
      await act(async () => refRow!.click());
      await renderPane(currentSelectedId, currentViewMode, "entry:http:GET /users");

      expect(currentSelectedId).toBe("fn:src/routes/users.ts#getUsers");
      expect(currentViewMode).toBe("code");
      const highlightedOnOrigin = container.querySelector('[data-line="16"][data-highlighted="true"]');
      expect(highlightedOnOrigin).not.toBeNull();

      // Simulate switching entry points from the left sidebar to a different function containing line 16.
      await renderPane("fn:src/lib/db.ts#queryUsers", "code", "entry:http:GET /db");
      expect(container.querySelector('[data-highlighted="true"]')).toBeNull();

      // Switching to another function/file without changing entry point must also clear the highlight
      // so returning to the original function does not resurrect the stale line.
      await renderPane("file:src/routes/users.ts", "plain", "entry:http:GET /db");
      const refRowAgain = container.querySelector('[data-testid="unresolved-ref-row"]') as HTMLElement | null;
      expect(refRowAgain).not.toBeNull();
      await act(async () => refRowAgain!.click());
      await renderPane(currentSelectedId, currentViewMode, "entry:http:GET /db");
      expect(container.querySelector('[data-line="16"][data-highlighted="true"]')).not.toBeNull();

      await renderPane("fn:src/lib/db.ts#queryUsers", "code", "entry:http:GET /db");
      expect(container.querySelector('[data-highlighted="true"]')).toBeNull();
      await renderPane("fn:src/routes/users.ts#getUsers", "code", "entry:http:GET /db");
      expect(container.querySelector('[data-highlighted="true"]')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("detail-panel navigation stack and jump helpers", () => {
  it("pushes without consecutive duplicates and pops LIFO", () => {
    const h1 = pushInspectorHistory([], "file:a.ts", "file:b.ts");
    expect(h1).toEqual(["file:a.ts"]);

    const h2 = pushInspectorHistory(h1, "file:a.ts", "file:c.ts");
    expect(h2).toEqual(["file:a.ts"]);

    const h3 = pushInspectorHistory(h2, "file:b.ts", "fn:c.ts#run");
    expect(h3).toEqual(["file:a.ts", "file:b.ts"]);

    const popped = popInspectorHistory(h3);
    expect(popped).toEqual({ previousId: "file:b.ts", history: ["file:a.ts"] });

    expect(popInspectorHistory([])).toEqual({ previousId: null, history: [] });
  });

  it("builds vscode URIs, outgoing call maps, per-function issue counts, and entry links", () => {
    const dataset = buildDataset();
    dataset.repoRoot = "/work/app/";
    dataset.graph.nodes.push({
      id: "fn:src/routes/users.ts#listUsers",
      kind: "function",
      parentId: "file:src/routes/users.ts",
      startLine: 1,
      endLine: 5,
    });
    dataset.graph.edges.push({
      from: "fn:src/routes/users.ts#listUsers",
      to: "fn:src/lib/db.ts#queryUsers",
      kind: "calls",
    });
    dataset.entryPoints.push({
      id: "entry:http:GET /users",
      kind: "entry_point",
      parentId: "file:src/routes/users.ts",
      label: "GET /users",
      moduleId: "module:src/routes",
      method: "GET",
      path: "/users",
    });
    dataset.issues.push({
      id: "u-1",
      kind: "unresolved",
      severity: "warning",
      moduleId: "module:src/routes",
      fileId: "file:src/routes/users.ts",
      nodeId: "fn:src/routes/users.ts#listUsers",
      title: "dynamic call",
      detail: "fn()",
      ref: {
        kind: "call",
        from: "fn:src/routes/users.ts#listUsers",
        reason: "dynamic",
        codeSnippet: "fn()",
        line: 3,
      },
    });
    dataset.allNodesById = Object.fromEntries(dataset.graph.nodes.map((n) => [n.id, n]));

    expect(buildVscodeUri(dataset.repoRoot, "src/routes/users.ts", 3)).toBe(
      "vscode://file//work/app/src/routes/users.ts:3",
    );
    expect(buildVscodeUri(undefined, "src/routes/users.ts", 3)).toBeNull();

    const targets = buildOutgoingCallTargets(dataset, "fn:src/routes/users.ts#listUsers");
    expect(targets.get("queryUsers")).toBe("fn:src/lib/db.ts#queryUsers");

    const fileTargets = buildOutgoingCallTargets(dataset, "file:src/routes/users.ts");
    expect(fileTargets.get("queryUsers")).toBe("fn:src/lib/db.ts#queryUsers");

    const counts = countIssuesByFunction(dataset, "file:src/routes/users.ts");
    expect(counts.get("fn:src/routes/users.ts#listUsers")).toBe(1);

    expect(findEntryPointForNode(dataset, "fn:src/routes/users.ts#listUsers")).toBe(
      "entry:http:GET /users",
    );

    expect(
      resolveScopeImportFileId(dataset, "file:src/routes/users.ts", "../lib/db.js"),
    ).toBe("file:src/lib/db.ts");
    expect(
      resolveScopeImportFileId(dataset, "file:src/routes/users.ts", "node:path"),
    ).toBeNull();
  });
});
