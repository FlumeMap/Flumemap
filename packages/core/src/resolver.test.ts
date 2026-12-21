import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph, OxcLanguageParser, type LanguageParser } from "./index.js";

function makeTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-resolver-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return dir;
}

describe("dual ESM/CJS resolver, JS/TS extensions & asset skipping (#27)", () => {
  const created: string[] = [];

  afterEach(() => {
    while (created.length > 0) {
      const dir = created.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("exposes all JS/TS extensions on OxcLanguageParser and skips declaration files", async () => {
    const parser = new OxcLanguageParser();
    expect(parser.extensions).toEqual([
      ".ts",
      ".tsx",
      ".js",
      ".jsx",
      ".mjs",
      ".cjs",
      ".mts",
      ".cts",
    ]);

    const repo = makeTempRepo({
      "package.json": JSON.stringify({ name: "all-exts", private: true }),
      "src/a.ts": "export const a = 1;\n",
      "src/b.tsx": "export function B() { return null; }\n",
      "src/c.js": "export const c = 3;\n",
      "src/d.jsx": "export function D() { return null; }\n",
      "src/e.mjs": "export const e = 5;\n",
      "src/f.cjs": "module.exports = { f: 6 };\n",
      "src/g.mts": "export const g = 7;\n",
      "src/h.cts": "export const h = 8;\n",
      "src/types.d.ts": "export declare const t: number;\n",
      "src/esm.d.mts": "export declare const em: number;\n",
      "src/cjs.d.cts": "export declare const cm: number;\n",
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const fileIds = graph.nodes
      .filter((n) => n.kind === "file")
      .map((n) => n.id);

    expect(fileIds).toEqual([
      "file:src/a.ts",
      "file:src/b.tsx",
      "file:src/c.js",
      "file:src/d.jsx",
      "file:src/e.mjs",
      "file:src/f.cjs",
      "file:src/g.mts",
      "file:src/h.cts",
    ]);
    expect(graph.metadata.filesSkipped).toEqual([]);
  });

  it("resolves dual exports entries using import condition for ESM and require condition for CJS files", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({
        name: "dual-pkg",
        private: true,
        exports: {
          ".": {
            import: "./src/esm-entry.ts",
            require: "./src/cjs-entry.ts",
            default: "./src/default-entry.ts",
          },
        },
      }),
      "src/esm-entry.ts": "export function greet() { return 'esm'; }\n",
      "src/cjs-entry.ts": "export function greet() { return 'cjs'; }\n",
      "src/default-entry.ts": "export function greet() { return 'default'; }\n",
      "src/consumer.mts": 'import { greet } from "dual-pkg";\nexport const out = greet();\n',
      "src/consumer.cts": 'import { greet } from "dual-pkg";\nexport const out = greet();\n',
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const importEdges = graph.edges.filter((e) => e.kind === "imports");

    expect(importEdges).toEqual([
      {
        kind: "imports",
        from: "file:src/consumer.cts",
        to: "file:src/cjs-entry.ts",
      },
      {
        kind: "imports",
        from: "file:src/consumer.mts",
        to: "file:src/esm-entry.ts",
      },
    ]);
    expect(
      (graph.unresolved ?? []).filter((u) => u.kind === "import"),
    ).toEqual([]);
  });

  it("resolves per-workspace @/* aliases across multiple workspaces via tsconfig auto", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({
        name: "alias-monorepo",
        private: true,
        workspaces: ["apps/*"],
      }),
      "apps/web/tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@/*": ["./src/*"] },
        },
      }),
      "apps/web/src/util.ts": "export function webUtil() { return 'web'; }\n",
      "apps/web/src/main.ts":
        'import { webUtil } from "@/util";\nexport const out = webUtil();\n',
      "apps/api/tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@/*": ["./src/*"] },
        },
      }),
      "apps/api/src/util.ts": "export function apiUtil() { return 'api'; }\n",
      "apps/api/src/main.ts":
        'import { apiUtil } from "@/util";\nexport const out = apiUtil();\n',
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const importEdges = graph.edges.filter((e) => e.kind === "imports");

    expect(importEdges).toEqual([
      {
        kind: "imports",
        from: "file:apps/api/src/main.ts",
        to: "file:apps/api/src/util.ts",
      },
      {
        kind: "imports",
        from: "file:apps/web/src/main.ts",
        to: "file:apps/web/src/util.ts",
      },
    ]);
    expect(
      (graph.unresolved ?? []).filter((u) => u.kind === "import"),
    ).toEqual([]);
  });

  it("resolves NodeNext .js, .mjs, and .cjs imports to .ts, .tsx, .mts, and .cts targets", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({ name: "nodenext-app", private: true }),
      "src/helper.ts": "export function helper() { return 1; }\n",
      "src/view.tsx": "export function View() { return null; }\n",
      "src/esm.mts": "export function esmFn() { return 2; }\n",
      "src/cjs.cts": "export function cjsFn() { return 3; }\n",
      "src/main.ts": [
        'import { helper } from "./helper.js";',
        'import { View } from "./view.js";',
        'import { esmFn } from "./esm.mjs";',
        'import { cjsFn } from "./cjs.cjs";',
        "export const out = { helper, View, esmFn, cjsFn };",
      ].join("\n"),
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const importEdges = graph.edges.filter((e) => e.kind === "imports");

    expect(importEdges).toEqual([
      { kind: "imports", from: "file:src/main.ts", to: "file:src/cjs.cts" },
      { kind: "imports", from: "file:src/main.ts", to: "file:src/esm.mts" },
      { kind: "imports", from: "file:src/main.ts", to: "file:src/helper.ts" },
      { kind: "imports", from: "file:src/main.ts", to: "file:src/view.tsx" },
    ]);
    expect(graph.metadata.resolutionStats).toEqual({
      totalImports: 4,
      resolvedImports: 4,
    });
  });

  it("skips non-JS/TS resolved targets (.json, .css, assets) without File nodes, AST parses, or false UnresolvedReferences", async () => {
    const parsedPaths: string[] = [];
    const inner = new OxcLanguageParser();
    const spyParser: LanguageParser = {
      extensions: inner.extensions,
      parseFile(filePath, source) {
        parsedPaths.push(filePath);
        return inner.parseFile(filePath, source);
      },
    };

    const repo = makeTempRepo({
      "package.json": JSON.stringify({ name: "skip-assets", private: true }),
      "src/data.json": JSON.stringify({ ok: true }),
      "src/settings.json": JSON.stringify({ theme: "dark" }),
      "src/styles.css": "body { margin: 0; }\n",
      "src/logo.svg": "<svg></svg>\n",
      "src/schema.proto": 'syntax = "proto3";\n',
      "src/helper.ts": "export function helper() { return 1; }\n",
      "src/main.ts": [
        'import data from "./data.json";',
        'import settings from "./settings";',
        'import "./styles.css";',
        'import logo from "./logo.svg";',
        'import schema from "./schema.proto";',
        'import { helper } from "./helper";',
        "export const out = { data, settings, logo, schema, v: helper() };",
      ].join("\n"),
    });
    created.push(repo);

    const graph = await buildGraph(repo, {
      useCache: false,
      parsers: [spyParser],
    });
    const fileIds = graph.nodes
      .filter((n) => n.kind === "file")
      .map((n) => n.id);
    const importUnresolved = (graph.unresolved ?? []).filter(
      (u) => u.kind === "import",
    );

    expect(fileIds).toEqual(["file:src/helper.ts", "file:src/main.ts"]);
    expect(
      parsedPaths.every(
        (p) =>
          !p.endsWith(".json") &&
          !p.endsWith(".css") &&
          !p.endsWith(".svg") &&
          !p.endsWith(".proto"),
      ),
    ).toBe(true);
    expect(importUnresolved).toEqual([]);
    expect(graph.metadata.resolutionStats).toEqual({
      totalImports: 1,
      resolvedImports: 1,
    });
  });
});
