import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph } from "./index.js";

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-workspace-test-"));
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

describe("buildGraph workspace resolution", () => {
  it("resolves internal workspace root imports (with missing or skipped dist/) to source Entry Files, links cross-package calls, and counts resolvedImports", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({
        name: "monorepo-root",
        private: true,
        workspaces: ["packages/*"],
      }),
      // @scope/types has exports/main pointing to a MISSING dist/ directory.
      "packages/types/package.json": JSON.stringify({
        name: "@scope/types",
        main: "./dist/index.js",
        exports: {
          ".": {
            types: "./dist/index.d.ts",
            import: "./dist/index.js",
          },
        },
      }),
      "packages/types/src/index.ts": [
        "export interface User {",
        "  id: string;",
        "}",
        "export function createUser(id: string): User {",
        "  return { id };",
        "}",
      ].join("\n"),
      // @scope/errors has exports pointing to a PRESENT but skipped dist/ directory.
      "packages/errors/package.json": JSON.stringify({
        name: "@scope/errors",
        main: "./dist/index.js",
        exports: {
          ".": "./dist/index.js",
        },
      }),
      "packages/errors/dist/index.js": "export function makeError(msg) { return new Error(msg); }\n",
      "packages/errors/src/index.ts": [
        "export function makeError(msg: string): Error {",
        "  return new Error(msg);",
        "}",
      ].join("\n"),
      "packages/api/package.json": JSON.stringify({
        name: "@scope/api",
        dependencies: {
          "@scope/types": "workspace:*",
          "@scope/errors": "workspace:^",
        },
      }),
      "packages/api/src/index.ts": [
        'import { createUser } from "@scope/types";',
        'import { makeError } from "@scope/errors";',
        "",
        "export function handleRequest(id: string) {",
        "  if (!id) {",
        '    throw makeError("missing id");',
        "  }",
        "  return createUser(id);",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });

    const importEdges = graph.edges.filter((e) => e.kind === "imports");
    expect(importEdges).toEqual([
      {
        kind: "imports",
        from: "file:packages/api/src/index.ts",
        to: "file:packages/errors/src/index.ts",
      },
      {
        kind: "imports",
        from: "file:packages/api/src/index.ts",
        to: "file:packages/types/src/index.ts",
      },
    ]);

    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:packages/api/src/index.ts#handleRequest",
        to: "fn:packages/errors/src/index.ts#makeError",
      },
      {
        kind: "calls",
        from: "fn:packages/api/src/index.ts#handleRequest",
        to: "fn:packages/types/src/index.ts#createUser",
      },
    ]);

    expect(graph.metadata.resolutionStats.totalImports).toBe(2);
    expect(graph.metadata.resolutionStats.resolvedImports).toBe(2);
    expect(
      (graph.unresolved ?? []).filter((u) => u.kind === "import"),
    ).toEqual([]);
  });

  it("resolves subpath imports targeting sibling workspace packages to matching source Files", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({
        name: "monorepo-root",
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/shared/package.json": JSON.stringify({
        name: "@scope/shared",
        exports: {
          "./format": {
            types: "./dist/format.d.ts",
            import: "./dist/format.js",
          },
          "./*": "./dist/*.js",
        },
      }),
      "packages/shared/src/format.ts": [
        "export function formatName(name: string): string {",
        "  return name.trim();",
        "}",
      ].join("\n"),
      "packages/shared/src/date.ts": [
        "export function today(): string {",
        '  return "2026-01-01";',
        "}",
      ].join("\n"),
      "packages/web/package.json": JSON.stringify({
        name: "@scope/web",
        dependencies: {
          "@scope/shared": "workspace:*",
        },
      }),
      "packages/web/src/index.ts": [
        'import { formatName } from "@scope/shared/format";',
        'import { today } from "@scope/shared/date";',
        "",
        "export function render(name: string) {",
        '  return formatName(name) + " " + today();',
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });

    const importEdges = graph.edges.filter((e) => e.kind === "imports");
    expect(importEdges).toEqual([
      {
        kind: "imports",
        from: "file:packages/web/src/index.ts",
        to: "file:packages/shared/src/date.ts",
      },
      {
        kind: "imports",
        from: "file:packages/web/src/index.ts",
        to: "file:packages/shared/src/format.ts",
      },
    ]);

    expect(graph.metadata.resolutionStats.totalImports).toBe(2);
    expect(graph.metadata.resolutionStats.resolvedImports).toBe(2);
  });

  it("classifies declared workspace:* dependencies that cannot be mapped to a source File as unresolvable instead of external", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({
        name: "monorepo-root",
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/api/package.json": JSON.stringify({
        name: "@scope/api",
        dependencies: {
          "@scope/missing": "workspace:*",
          "@scope/missing-caret": "workspace:^",
          zod: "^4.0.0",
        },
      }),
      "packages/api/src/index.ts": [
        'import { a } from "@scope/missing";',
        'import { b } from "@scope/missing-caret/sub";',
        'import { z } from "zod";',
        "export { a, b, z };",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });

    const unresolvedImports = (graph.unresolved ?? [])
      .filter((u) => u.kind === "import")
      .map((u) => ({ line: u.line, reason: u.reason }));

    expect(unresolvedImports).toEqual([
      { line: 1, reason: "unresolvable" },
      { line: 2, reason: "unresolvable" },
      { line: 3, reason: "external" },
    ]);
  });

  it("falls back from dist/<subpath> to package-root <subpath> when no src/ directory exists", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({
        name: "monorepo-root",
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/utils/package.json": JSON.stringify({
        name: "@scope/utils",
        main: "dist/shared/index.js",
        exports: {
          ".": "./dist/shared/index.js",
          "./node": "./dist/node/index.js",
        },
      }),
      "packages/utils/shared/index.ts": "export function toArray<T>(v: T): T[] { return [v]; }\n",
      "packages/utils/node/index.ts": "export function readFlag(): boolean { return true; }\n",
      "packages/api/package.json": JSON.stringify({
        name: "@scope/api",
        dependencies: {
          "@scope/utils": "workspace:*",
        },
      }),
      "packages/api/src/index.ts": [
        'import { toArray } from "@scope/utils";',
        'import { readFlag } from "@scope/utils/node";',
        "export { toArray, readFlag };",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });

    const importEdges = graph.edges.filter((e) => e.kind === "imports");
    expect(importEdges).toEqual([
      {
        kind: "imports",
        from: "file:packages/api/src/index.ts",
        to: "file:packages/utils/node/index.ts",
      },
      {
        kind: "imports",
        from: "file:packages/api/src/index.ts",
        to: "file:packages/utils/shared/index.ts",
      },
    ]);

    expect(graph.metadata.resolutionStats.totalImports).toBe(2);
    expect(graph.metadata.resolutionStats.resolvedImports).toBe(2);
  });
});
