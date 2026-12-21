import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph, expressAdapter, type FrameworkAdapter } from "./index.js";

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-ws-detect-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(dir, relPath);
    mkdirSync(join(fullPath, ".."), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("per-workspace framework detection", () => {
  it("runs FrameworkAdapter.detect per workspace and scopes role classification to owning workspace", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({ name: "monorepo", private: true }),
      "apps/api/package.json": JSON.stringify({
        name: "@repo/api",
        dependencies: { express: "^4.18.0" },
      }),
      "apps/api/src/index.ts": [
        'import express from "express";',
        "const app = express();",
        "export function health() { return { ok: true }; }",
        'app.get("/health", health);',
      ].join("\n"),
      "apps/web/package.json": JSON.stringify({
        name: "@repo/web",
        dependencies: { next: "^15.0.0" },
      }),
      "apps/web/src/settings/page.tsx": [
        "export function SettingsPage() { return null; }",
      ].join("\n"),
      "packages/shared/package.json": JSON.stringify({
        name: "@repo/shared",
      }),
      "packages/shared/src/util.ts": "export function format() { return ''; }\n",
    });

    const seenDetections: Array<{
      workspaceDirs: readonly string[] | undefined;
      files: string[];
    }> = [];

    const spyNextAdapter: FrameworkAdapter = {
      id: "next",
      detect(ctx) {
        seenDetections.push({
          workspaceDirs: ctx.workspaceDirs,
          files: [...ctx.fileRecords.keys()].sort(),
        });
        return (ctx.workspaceDirs ?? []).includes("apps/web");
      },
      classifyRole(file) {
        if (file.relPath.endsWith("page.tsx")) {
          return "page_route";
        }
        return "web_only_role";
      },
      emit() {},
    };

    const graph = await buildGraph(repo, {
      useCache: false,
      adapters: [spyNextAdapter, expressAdapter],
    });

    // detect runs once per workspace with only that workspace's files.
    expect(seenDetections).toEqual([
      { workspaceDirs: [""], files: [] },
      { workspaceDirs: ["apps/api"], files: ["apps/api/src/index.ts"] },
      { workspaceDirs: ["apps/web"], files: ["apps/web/src/settings/page.tsx"] },
      { workspaceDirs: ["packages/shared"], files: ["packages/shared/src/util.ts"] },
    ]);

    // Sorted unique canonical framework IDs.
    expect(graph.metadata.frameworks).toEqual(["express", "next"]);

    // spyNextAdapter only classifies apps/web, not packages/shared or apps/api.
    const roleByPath = Object.fromEntries(
      graph.nodes
        .filter((n) => n.kind === "file")
        .map((n) => [n.id.slice("file:".length), n.role]),
    );
    expect(roleByPath).toEqual({
      "apps/api/src/index.ts": "api_endpoint",
      "apps/web/src/settings/page.tsx": "page_route",
      "packages/shared/src/util.ts": "unknown",
    });
  });

  it("omits metadata.frameworks when no adapter matches any workspace", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({ name: "plain-lib" }),
      "src/index.ts": "export const answer = 42;\n",
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect("frameworks" in graph.metadata).toBe(false);
    expect(graph.metadata.frameworks).toBeUndefined();
  });

  it("does not detect express from a hoisted root package.json with no root source files", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({
        name: "monorepo",
        private: true,
        devDependencies: { express: "^4.18.0" },
      }),
      "packages/lib/package.json": JSON.stringify({ name: "@repo/lib" }),
      "packages/lib/src/index.ts": "export const value = 1;\n",
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect("frameworks" in graph.metadata).toBe(false);
  });
});

describe("stable EntryPointId prefixing", () => {
  it("keeps unprefixed EntryPointIds in single-package repos", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({
        name: "single-app",
        dependencies: { express: "^4.18.0" },
      }),
      "src/app.ts": [
        'import express from "express";',
        "const app = express();",
        "export function health() { return { ok: true }; }",
        'app.get("/health", health);',
      ].join("\n"),
      "src/pages/settings.tsx": "export function SettingsPage() { return null; }\n",
    });

    const pageAdapter: FrameworkAdapter = {
      id: "next",
      detect: () => true,
      emit(ctx) {
        if (!ctx.fileRecords.has("src/pages/settings.tsx")) return;
        const id: `entry:${string}` = "entry:page:/settings";
        ctx.entryPointNodes.set(id, {
          id,
          kind: "entry_point",
          parentId: "file:src/pages/settings.tsx",
          label: "/settings",
        });
        ctx.addEdge({
          kind: "handles",
          from: id,
          to: "fn:src/pages/settings.tsx#SettingsPage",
          order: 0,
        });
      },
    };

    const graph = await buildGraph(repo, {
      useCache: false,
      adapters: [expressAdapter, pageAdapter],
    });

    const entryIds = graph.nodes
      .filter((n) => n.kind === "entry_point")
      .map((n) => n.id);
    expect(entryIds).toEqual(["entry:http:GET /health", "entry:page:/settings"]);
    expect(graph.metadata.frameworks).toEqual(["express", "next"]);
  });

  it("keeps unprefixed EntryPointIds when only one workspace defines Entry Points", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({ name: "monorepo", private: true }),
      "apps/api/package.json": JSON.stringify({
        name: "@repo/api",
        dependencies: { express: "^4.18.0" },
      }),
      "apps/api/src/index.ts": [
        'import express from "express";',
        "const app = express();",
        "export function health() { return { ok: true }; }",
        'app.get("/health", health);',
      ].join("\n"),
      "packages/shared/package.json": JSON.stringify({ name: "@repo/shared" }),
      "packages/shared/src/util.ts": "export function noop() {}\n",
    });

    const graph = await buildGraph(repo, { useCache: false });
    const entryIds = graph.nodes
      .filter((n) => n.kind === "entry_point")
      .map((n) => n.id);
    expect(entryIds).toEqual(["entry:http:GET /health"]);
  });

  it("prefixes entry:http: and entry:page: with <workspaceRel>: when multiple workspaces define Entry Points", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({ name: "monorepo", private: true }),
      "apps/api/package.json": JSON.stringify({
        name: "@repo/api",
        dependencies: { express: "^4.18.0" },
      }),
      "apps/api/src/index.ts": [
        'import express from "express";',
        "const app = express();",
        "export function health() { return { ok: true }; }",
        'app.get("/health", health);',
      ].join("\n"),
      "apps/web/package.json": JSON.stringify({
        name: "@repo/web",
        dependencies: { next: "^15.0.0" },
      }),
      "apps/web/app/settings/page.tsx":
        "export function SettingsPage() { return null; }\n",
      "apps/web/app/actions.ts": [
        '"use server";',
        "export async function saveSettings() { return true; }",
      ].join("\n"),
    });

    const nextStubAdapter: FrameworkAdapter = {
      id: "next",
      detect: (ctx) => (ctx.workspaceDirs ?? []).includes("apps/web"),
      emit(ctx) {
        if (!ctx.fileRecords.has("apps/web/app/settings/page.tsx")) return;
        const pageId: `entry:${string}` = "entry:page:/settings";
        ctx.entryPointNodes.set(pageId, {
          id: pageId,
          kind: "entry_point",
          parentId: "file:apps/web/app/settings/page.tsx",
          label: "/settings",
        });
        ctx.addEdge({
          kind: "handles",
          from: pageId,
          to: "fn:apps/web/app/settings/page.tsx#SettingsPage",
          order: 0,
        });
        const actionId: `entry:${string}` =
          "entry:action:apps/web/app/actions.ts#saveSettings";
        ctx.entryPointNodes.set(actionId, {
          id: actionId,
          kind: "entry_point",
          parentId: "file:apps/web/app/actions.ts",
          label: "saveSettings",
        });
        ctx.addEdge({
          kind: "handles",
          from: actionId,
          to: "fn:apps/web/app/actions.ts#saveSettings",
          order: 0,
        });
      },
    };

    const graph = await buildGraph(repo, {
      useCache: false,
      adapters: [expressAdapter, nextStubAdapter],
    });

    expect(graph.metadata.frameworks).toEqual(["express", "next"]);
    const entryIds = graph.nodes
      .filter((n) => n.kind === "entry_point")
      .map((n) => n.id);
    expect(entryIds).toEqual([
      "entry:action:apps/web/app/actions.ts#saveSettings",
      "entry:http:apps/api:GET /health",
      "entry:page:apps/web:/settings",
    ]);

    const handleEdges = graph.edges.filter((e) => e.kind === "handles");
    expect(handleEdges).toEqual([
      {
        kind: "handles",
        from: "entry:action:apps/web/app/actions.ts#saveSettings",
        to: "fn:apps/web/app/actions.ts#saveSettings",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:apps/api:GET /health",
        to: "fn:apps/api/src/index.ts#health",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:page:apps/web:/settings",
        to: "fn:apps/web/app/settings/page.tsx#SettingsPage",
        order: 0,
      },
    ]);
  });

  it("keeps identical routes across two workspaces separate and resolves shared cross-workspace handlers", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({ name: "monorepo", private: true }),
      "packages/shared/package.json": JSON.stringify({
        name: "@repo/shared",
        exports: { ".": "./src/index.ts" },
      }),
      "packages/shared/src/index.ts":
        "export function sharedHealth() { return { ok: true }; }\n",
      "apps/api/package.json": JSON.stringify({
        name: "@repo/api",
        dependencies: { express: "^4.18.0", "@repo/shared": "workspace:*" },
      }),
      "apps/api/src/index.ts": [
        'import express from "express";',
        'import { sharedHealth } from "@repo/shared";',
        "const app = express();",
        'app.get("/health", sharedHealth);',
      ].join("\n"),
      "apps/admin/package.json": JSON.stringify({
        name: "@repo/admin",
        dependencies: { express: "^4.18.0", "@repo/shared": "workspace:*" },
      }),
      "apps/admin/src/index.ts": [
        'import express from "express";',
        'import { sharedHealth } from "@repo/shared";',
        "const app = express();",
        'app.get("/health", sharedHealth);',
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });

    const entryIds = graph.nodes
      .filter((n) => n.kind === "entry_point")
      .map((n) => n.id);
    expect(entryIds).toEqual([
      "entry:http:apps/admin:GET /health",
      "entry:http:apps/api:GET /health",
    ]);

    const handleEdges = graph.edges.filter((e) => e.kind === "handles");
    expect(handleEdges).toEqual([
      {
        kind: "handles",
        from: "entry:http:apps/admin:GET /health",
        to: "fn:packages/shared/src/index.ts#sharedHealth",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:apps/api:GET /health",
        to: "fn:packages/shared/src/index.ts#sharedHealth",
        order: 0,
      },
    ]);
  });
});
