import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph } from "./index.js";

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-barrel-test-"));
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

describe("Barrel file (index.ts) re-export resolution", () => {
  it("keeps searching remaining export * branches when earlier target lacks the symbol", async () => {
    const repo = createTempRepo({
      "src/lib/a.ts": "export function alpha() { return 'a'; }\n",
      "src/lib/b.ts": "export function beta() { return 'b'; }\n",
      "src/lib/index.ts": [
        'export * from "./a.js";',
        'export * from "./b.js";',
      ].join("\n"),
      "src/caller.ts": [
        'import { alpha, beta } from "./lib/index.js";',
        "export function run() {",
        "  alpha();",
        "  beta();",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const importEdges = graph.edges.filter((e) => e.kind === "imports");
    expect(importEdges).toContainEqual({
      kind: "imports",
      from: "file:src/caller.ts",
      to: "file:src/lib/index.ts",
    });
    expect(importEdges).toContainEqual({
      kind: "imports",
      from: "file:src/lib/index.ts",
      to: "file:src/lib/a.ts",
    });
    expect(importEdges).toContainEqual({
      kind: "imports",
      from: "file:src/lib/index.ts",
      to: "file:src/lib/b.ts",
    });

    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/caller.ts#run",
        to: "fn:src/lib/a.ts#alpha",
      },
      {
        kind: "calls",
        from: "fn:src/caller.ts#run",
        to: "fn:src/lib/b.ts#beta",
      },
    ]);
  });

  it("skips unexported local functions when searching export * branches", async () => {
    const repo = createTempRepo({
      "src/lib/a.ts": "function helper() { return 'private'; }\nexport function other() { return helper(); }\n",
      "src/lib/b.ts": "export function helper() { return 'public'; }\n",
      "src/lib/index.ts": [
        'export * from "./a.js";',
        'export * from "./b.js";',
      ].join("\n"),
      "src/caller.ts": [
        'import { helper } from "./lib/index.js";',
        "export function run() { return helper(); }",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    expect(callEdges).toContainEqual({
      kind: "calls",
      from: "fn:src/caller.ts#run",
      to: "fn:src/lib/b.ts#helper",
    });
    expect(callEdges).not.toContainEqual({
      kind: "calls",
      from: "fn:src/caller.ts#run",
      to: "fn:src/lib/a.ts#helper",
    });
  });

  it("skips default in export * while forwarding explicit default re-exports", async () => {
    const repo = createTempRepo({
      "src/lib/def.ts": "export default function implDefault() { return 1; }\n",
      "src/lib/star-barrel.ts": 'export * from "./def.js";\n',
      "src/lib/explicit-barrel.ts": [
        'export { default } from "./def.js";',
        'export { default as NamedDefault } from "./def.js";',
      ].join("\n"),
      "src/caller.ts": [
        'import StarDefault from "./lib/star-barrel.js";',
        'import ExplicitDefault, { NamedDefault } from "./lib/explicit-barrel.js";',
        "export function run() {",
        "  StarDefault();",
        "  ExplicitDefault();",
        "  NamedDefault();",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/caller.ts#run",
        to: "fn:src/lib/def.ts#implDefault",
      },
    ]);
    const unresolvedCalls = (graph.unresolved ?? []).filter(
      (u) => u.kind === "call",
    );
    expect(unresolvedCalls).toHaveLength(1);
    expect(unresolvedCalls[0]?.codeSnippet).toContain("StarDefault()");
  });

  it("lets explicit export { foo } from shadow export * from", async () => {
    const repo = createTempRepo({
      "src/lib/a.ts": "export function foo() { return 'a'; }\n",
      "src/lib/b.ts": "export function foo() { return 'b'; }\n",
      "src/lib/index.ts": [
        'export * from "./b.js";',
        'export { foo } from "./a.js";',
      ].join("\n"),
      "src/caller.ts": [
        'import { foo } from "./lib/index.js";',
        "export function run() { return foo(); }",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/caller.ts#run",
        to: "fn:src/lib/a.ts#foo",
      },
    ]);
  });

  it("allows diamond export * to the same binding and emits UnresolvedReference for distinct bindings", async () => {
    const repo = createTempRepo({
      "src/lib/base.ts": "export function shared() { return 'shared'; }\n",
      "src/lib/left.ts": [
        'export * from "./base.js";',
        "export function conflict() { return 'left'; }",
      ].join("\n"),
      "src/lib/right.ts": [
        'export * from "./base.js";',
        "export function conflict() { return 'right'; }",
      ].join("\n"),
      "src/lib/index.ts": [
        'export * from "./left.js";',
        'export * from "./right.js";',
      ].join("\n"),
      "src/caller.ts": [
        'import { shared, conflict } from "./lib/index.js";',
        "export function run() {",
        "  shared();",
        "  conflict();",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/caller.ts#run",
        to: "fn:src/lib/base.ts#shared",
      },
    ]);
    const unresolvedCalls = (graph.unresolved ?? []).filter(
      (u) => u.kind === "call",
    );
    expect(unresolvedCalls).toHaveLength(1);
    expect(unresolvedCalls[0]?.codeSnippet).toContain("conflict()");
  });

  it("resolves export * as ns namespace member calls to the target function", async () => {
    const repo = createTempRepo({
      "src/lib/sub.ts": "export function greet() { return 'hi'; }\n",
      "src/lib/index.ts": 'export * as sub from "./sub.js";\n',
      "src/caller.ts": [
        'import { sub } from "./lib/index.js";',
        "export function run() { return sub.greet(); }",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/caller.ts#run",
        to: "fn:src/lib/sub.ts#greet",
      },
    ]);
    expect((graph.unresolved ?? []).filter((u) => u.kind === "call")).toEqual(
      [],
    );
  });

  it("does not emit runtime edges or false cycles for type-only re-exports", async () => {
    const repo = createTempRepo({
      "src/types.ts": [
        'export type { Helper } from "./impl.js";',
        "export interface Foo { id: string; }",
      ].join("\n"),
      "src/impl.ts": [
        'export type { Foo } from "./types.js";',
        "export type Helper = string;",
        "export function runImpl() { return 1; }",
      ].join("\n"),
      "src/index.ts": [
        'export type * from "./types.js";',
        'export { runImpl } from "./impl.js";',
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.edges.filter((e) => e.kind === "imports")).toEqual([
      {
        kind: "imports",
        from: "file:src/index.ts",
        to: "file:src/impl.ts",
      },
    ]);
    expect(graph.edges.filter((e) => e.kind === "calls")).toEqual([]);
  });

  it("terminates safely on circular barrel files", async () => {
    const repo = createTempRepo({
      "src/a.ts": [
        'export * from "./b.js";',
        "export function fromA() { return 'a'; }",
      ].join("\n"),
      "src/b.ts": [
        'export * from "./a.js";',
        "export function fromB() { return 'b'; }",
      ].join("\n"),
      "src/caller.ts": [
        'import { fromA, fromB, missing } from "./a.js";',
        "export function run() {",
        "  fromA();",
        "  fromB();",
        "  missing();",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/caller.ts#run",
        to: "fn:src/a.ts#fromA",
      },
      {
        kind: "calls",
        from: "fn:src/caller.ts#run",
        to: "fn:src/b.ts#fromB",
      },
    ]);
    const unresolvedCalls = (graph.unresolved ?? []).filter(
      (u) => u.kind === "call",
    );
    expect(unresolvedCalls).toHaveLength(1);
    expect(unresolvedCalls[0]?.codeSnippet).toContain("missing()");
  });

  it("resolves Entry Point handles edges straight through barrels to the handler function", async () => {
    const repo = createTempRepo({
      "src/handlers/users.ts":
        "export function listUsers(_req: unknown, _res: unknown) {}\n",
      "src/handlers/other.ts":
        "export function healthCheck(_req: unknown, _res: unknown) {}\n",
      "src/handlers/index.ts": [
        'export * from "./other.js";',
        'export * from "./users.js";',
      ].join("\n"),
      "src/app.ts": [
        'import express from "express";',
        'import { listUsers } from "./handlers/index.js";',
        "const app = express();",
        'app.get("/users", listUsers);',
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(
      graph.edges.filter((e) => e.kind === "handles"),
    ).toEqual([
      {
        kind: "handles",
        from: "entry:http:GET /users",
        to: "fn:src/handlers/users.ts#listUsers",
        order: 0,
      },
    ]);
  });
});
