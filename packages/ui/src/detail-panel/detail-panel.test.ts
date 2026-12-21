import { SCHEMA_VERSION, type FileNode, type Graph } from "@traceflow/core/schema";
import type { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installJsdomGlobals } from "../test-setup.js";
import type { PrototypeDataset } from "../types.js";
import {
  applyRoleOverrides,
  computeRepoOverviewMetrics,
  formatFrameworkLabel,
  formatNodeDisplayName,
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
});
