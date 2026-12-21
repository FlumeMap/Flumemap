import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph, getFlow, OxcLanguageParser } from "./index.js";

function makeTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-cjs-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return dir;
}

describe("CommonJS (require / module.exports) resolution (#29)", () => {
  const created: string[] = [];

  afterEach(() => {
    while (created.length > 0) {
      const dir = created.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("resolves static require() default binding, destructured bindings, and property access", async () => {
    const repo = makeTempRepo({
      "src/fn.cjs": [
        "function greet() { return 'hi'; }",
        "module.exports = greet;",
      ].join("\n"),
      "src/math.cjs": [
        "function add(a, b) { return a + b; }",
        "function sub(a, b) { return a - b; }",
        "module.exports = { add, sub };",
      ].join("\n"),
      "src/consumer.cjs": [
        'const greet = require("./fn.cjs");',
        'const { add, sub: subtract } = require("./math.cjs");',
        'const directAdd = require("./math.cjs").add;',
        "function run() {",
        "  greet();",
        "  add(1, 2);",
        "  subtract(3, 1);",
        "  directAdd(4, 5);",
        '  require("./math.cjs").sub(9, 2);',
        '  require("./fn.cjs")();',
        "}",
        "module.exports = { run };",
      ].join("\n"),
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    const importEdges = graph.edges.filter((e) => e.kind === "imports");

    expect(importEdges).toContainEqual({
      kind: "imports",
      from: "file:src/consumer.cjs",
      to: "file:src/fn.cjs",
    });
    expect(importEdges).toContainEqual({
      kind: "imports",
      from: "file:src/consumer.cjs",
      to: "file:src/math.cjs",
    });
    expect(callEdges).toEqual([
      { kind: "calls", from: "fn:src/consumer.cjs#run", to: "fn:src/fn.cjs#greet" },
      { kind: "calls", from: "fn:src/consumer.cjs#run", to: "fn:src/math.cjs#add" },
      { kind: "calls", from: "fn:src/consumer.cjs#run", to: "fn:src/math.cjs#sub" },
    ]);
    expect(graph.unresolved).toEqual([]);
  });

  it("supports module.exports = fn | class | { ... }, passthrough, module.exports.x, and exports.x before reassignment", async () => {
    const repo = makeTempRepo({
      "src/target.cjs": [
        "function leaf() { return 1; }",
        "module.exports = { leaf };",
      ].join("\n"),
      "src/passthrough.cjs": 'module.exports = require("./target.cjs");\n',
      "src/svc.cjs": [
        "class Svc {",
        "  work() { return 2; }",
        "}",
        "module.exports = Svc;",
      ].join("\n"),
      "src/inline-fn.cjs": "module.exports = function compute() { return 3; };\n",
      "src/obj.cjs": [
        "function helper() { return 4; }",
        "module.exports = {",
        "  helper,",
        "  arrow: () => helper(),",
        "};",
      ].join("\n"),
      "src/mixed-exports.cjs": [
        "exports.before = function beforeFn() { return 5; };",
        "module.exports.attached = function attachedFn() { return 6; };",
        "exports = {};",
        "exports.after = function afterFn() { return 7; };",
      ].join("\n"),
      "src/app.cjs": [
        'const { leaf } = require("./passthrough.cjs");',
        'const Svc = require("./svc.cjs");',
        'const compute = require("./inline-fn.cjs");',
        'const { helper, arrow } = require("./obj.cjs");',
        'const { before, attached, after } = require("./mixed-exports.cjs");',
        "function main() {",
        "  leaf();",
        "  const s = new Svc();",
        "  s.work();",
        "  compute();",
        "  helper();",
        "  arrow();",
        "  before();",
        "  attached();",
        "  after();",
        "}",
        "module.exports = { main };",
      ].join("\n"),
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter(
      (e) => e.kind === "calls" && e.from === "fn:src/app.cjs#main",
    );

    expect(callEdges).toContainEqual({
      kind: "calls",
      from: "fn:src/app.cjs#main",
      to: "fn:src/target.cjs#leaf",
    });
    expect(callEdges).toContainEqual({
      kind: "calls",
      from: "fn:src/app.cjs#main",
      to: "fn:src/inline-fn.cjs#compute",
    });
    expect(callEdges).toContainEqual({
      kind: "calls",
      from: "fn:src/app.cjs#main",
      to: "fn:src/obj.cjs#helper",
    });
    expect(callEdges).toContainEqual({
      kind: "calls",
      from: "fn:src/app.cjs#main",
      to: "fn:src/obj.cjs#arrow",
    });
    expect(callEdges).toContainEqual({
      kind: "calls",
      from: "fn:src/app.cjs#main",
      to: "fn:src/mixed-exports.cjs#beforeFn",
    });
    expect(callEdges).toContainEqual({
      kind: "calls",
      from: "fn:src/app.cjs#main",
      to: "fn:src/mixed-exports.cjs#attachedFn",
    });
    expect(callEdges).not.toContainEqual({
      kind: "calls",
      from: "fn:src/app.cjs#main",
      to: "fn:src/mixed-exports.cjs#afterFn",
    });
    // `exports.after` after reassignment must remain unresolved.
    expect(
      (graph.unresolved ?? []).some(
        (u) => u.kind === "call" && u.codeSnippet.includes("after()"),
      ),
    ).toBe(true);
  });

  it("ignores transpiler-emitted Object.defineProperty(exports, '__esModule', { value: true })", async () => {
    const parser = new OxcLanguageParser();
    const frag = parser.parseFile(
      "compiled.js",
      [
        '"use strict";',
        'Object.defineProperty(exports, "__esModule", { value: true });',
        "exports.run = function run() { return 1; };",
      ].join("\n"),
    );

    expect(frag.exports.some((e) => e.exportedName === "__esModule")).toBe(false);
    expect(frag.calls.some((c) => c.codeSnippet.includes("__esModule"))).toBe(false);
  });

  it("uses CJS resolver mode (['node', 'require', 'default']) for require() even in .js/.ts files", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({
        name: "dual-req-pkg",
        private: true,
        exports: {
          ".": {
            import: "./src/esm-impl.js",
            require: "./src/cjs-impl.js",
          },
        },
      }),
      "src/esm-impl.js": "export function ping() { return 'esm'; }\n",
      "src/cjs-impl.js": "function ping() { return 'cjs'; }\nmodule.exports = { ping };\n",
      "src/caller.js": [
        'const { ping } = require("dual-req-pkg");',
        "export function run() { return ping(); }",
      ].join("\n"),
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.edges.filter((e) => e.kind === "imports")).toEqual([
      {
        kind: "imports",
        from: "file:src/caller.js",
        to: "file:src/cjs-impl.js",
      },
    ]);
    expect(graph.edges.filter((e) => e.kind === "calls")).toEqual([
      {
        kind: "calls",
        from: "fn:src/caller.js#run",
        to: "fn:src/cjs-impl.js#ping",
      },
    ]);
  });

  it("skips .json and asset require() targets cleanly without File nodes or UnresolvedReferences", async () => {
    const repo = makeTempRepo({
      "src/config.json": '{"port":3000}\n',
      "src/styles.css": "body { color: red; }\n",
      "src/index.cjs": [
        'const cfg = require("./config.json");',
        'require("./styles.css");',
        "module.exports = cfg;",
      ].join("\n"),
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const fileIds = graph.nodes.filter((n) => n.kind === "file").map((n) => n.id);
    expect(fileIds).toEqual(["file:src/index.cjs"]);
    expect(graph.unresolved).toEqual([]);
    expect(graph.metadata.resolutionStats).toEqual({
      totalImports: 0,
      resolvedImports: 0,
    });
  });

  it("records dynamic require(expr) as an UnresolvedReference without duplicate call entries", async () => {
    const repo = makeTempRepo({
      "src/loader.cjs": [
        "function load(name) {",
        "  return require(name);",
        "}",
        "module.exports = { load };",
      ].join("\n"),
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.unresolved).toEqual([
      {
        kind: "import",
        from: "file:src/loader.cjs",
        codeSnippet: "require(name)",
        reason: "dynamic",
        line: 2,
      },
    ]);
  });

  it("traces end-to-end Flows across mixed ESM and CJS files", async () => {
    const repo = makeTempRepo({
      "src/repo.cjs": [
        "function findUser(id) { return { id }; }",
        "exports.findUser = findUser;",
      ].join("\n"),
      "src/service.js": [
        'import repo from "./repo.cjs";',
        "export function getUser(id) { return repo.findUser(id); }",
      ].join("\n"),
      "src/routes.cjs": [
        'const express = require("express");',
        'const { getUser } = require("./service.js");',
        "const router = express.Router();",
        "function handleGetUser(req, res) {",
        "  return res.json(getUser(req.params.id));",
        "}",
        'router.get("/users/:id", handleGetUser);',
        "module.exports = router;",
      ].join("\n"),
    });
    created.push(repo);

    const graph = await buildGraph(repo, { useCache: false });
    const entry = graph.nodes.find((n) => n.kind === "entry_point");
    expect(entry).toBeDefined();
    expect(entry?.id).toBe("entry:http:GET /users/:id");

    const flow = getFlow(graph, entry!.id);
    const nodeIds = flow.nodes.map((n) => n.id);
    expect(nodeIds).toContain("entry:http:GET /users/:id");
    expect(nodeIds).toContain("fn:src/routes.cjs#handleGetUser");
    expect(nodeIds).toContain("fn:src/service.js#getUser");
    expect(nodeIds).toContain("fn:src/repo.cjs#findUser");
  });
});
