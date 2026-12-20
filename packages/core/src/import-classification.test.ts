import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph } from "./build-graph.js";

function makeTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-import-cls-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return dir;
}

describe("import classification (#24)", () => {
  const created: string[] = [];

  afterEach(() => {
    while (created.length > 0) {
      const dir = created.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("excludes unparsed asset and SFC imports from unresolvable references", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({ name: "asset-app", private: true }),
      "src/helper.ts": `export function helper() { return 1; }\n`,
      "src/main.ts": [
        `import App from "./App.vue";`,
        `import "./styles.css";`,
        `import "./theme.scss";`,
        `import config from "./config.yaml";`,
        `import logo from "./logo.svg";`,
        `import rawCss from "./inline.css?inline";`,
        `import { helper } from "./helper";`,
        `export const out = { App, config, logo, rawCss, value: helper() };`,
      ].join("\n"),
      "src/App.vue": `<template><div>Hello</div></template>\n`,
      "src/styles.css": `body { margin: 0; }\n`,
      "src/theme.scss": `$c: red;\n`,
      "src/config.yaml": `port: 3000\n`,
      "src/logo.svg": `<svg></svg>\n`,
      "src/inline.css": `.x { color: blue; }\n`,
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const importUnresolved = (graph.unresolved ?? []).filter(
      (u) => u.kind === "import",
    );

    expect(importUnresolved).toEqual([]);
    expect(graph.metadata.resolutionStats).toEqual({
      totalImports: 1,
      resolvedImports: 1,
    });
  });

  it("classifies type-only imports backed by @types/<pkg> in package.json as external", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({
        name: "types-app",
        private: true,
        devDependencies: {
          "@types/express-serve-static-core": "^5.0.0",
          "@types/acme__widget": "^1.0.0",
        },
      }),
      "src/main.ts": [
        `import type { Request } from "express-serve-static-core";`,
        `import { type Widget } from "@acme/widget";`,
        `export type Combined = { req: Request; widget: Widget };`,
      ].join("\n"),
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const importUnresolved = (graph.unresolved ?? []).filter(
      (u) => u.kind === "import",
    );

    expect(importUnresolved).toHaveLength(2);
    expect(importUnresolved.map((u) => u.reason)).toEqual([
      "external",
      "external",
    ]);
  });

  it("classifies transitive type-only imports resolvable inside node_modules as external", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({
        name: "transitive-types-app",
        private: true,
        dependencies: {
          express: "^5.0.0",
        },
      }),
      "node_modules/ms/package.json": JSON.stringify({
        name: "ms",
        version: "2.1.3",
        types: "./index.d.ts",
      }),
      "node_modules/ms/index.d.ts": `export type StringValue = string;\n`,
      "node_modules/@types/express-serve-static-core/package.json":
        JSON.stringify({
          name: "@types/express-serve-static-core",
          version: "5.0.0",
          types: "./index.d.ts",
        }),
      "node_modules/@types/express-serve-static-core/index.d.ts": `export interface ParamsDictionary {}\n`,
      "src/main.ts": [
        `import type { StringValue } from "ms";`,
        `import type { ParamsDictionary } from "express-serve-static-core";`,
        `export type Input = { duration: StringValue; params: ParamsDictionary };`,
      ].join("\n"),
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const importUnresolved = (graph.unresolved ?? []).filter(
      (u) => u.kind === "import",
    );

    expect(importUnresolved).toHaveLength(2);
    expect(importUnresolved.map((u) => u.reason)).toEqual([
      "external",
      "external",
    ]);
  });

  it("keeps broken relative imports, undeclared bare imports, and unresolved workspace imports as unresolvable", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({
        name: "broken-imports-app",
        private: true,
        dependencies: {
          "@acme/missing-ws": "workspace:*",
        },
        devDependencies: {
          "@types/only-types": "^1.0.0",
        },
      }),
      "src/main.ts": [
        `import { missing } from "./does-not-exist.ts";`,
        `import type { MissingType } from "./missing-types.ts";`,
        `import { ghost } from "totally-missing-pkg";`,
        `import type { WsType } from "@acme/missing-ws";`,
        `import { runtimeVal } from "only-types";`,
        `export const x = { missing, ghost, runtimeVal };`,
        `export type Y = MissingType | WsType;`,
      ].join("\n"),
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const importUnresolved = (graph.unresolved ?? []).filter(
      (u) => u.kind === "import",
    );

    expect(importUnresolved).toHaveLength(5);
    expect(importUnresolved.every((u) => u.reason === "unresolvable")).toBe(
      true,
    );
  });
});
