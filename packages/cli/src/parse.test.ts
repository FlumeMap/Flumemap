import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EdgeSchema,
  EntryPointNodeSchema,
  FileNodeSchema,
  FunctionNodeSchema,
  ModuleNodeSchema,
  parseGraph,
} from "@traceflow/core/schema";
import { afterEach, describe, expect, it } from "vitest";
import { loadOrParseGraph, parseRepo, TRACEFLOW_DTS } from "./parse.js";

const tempDirs: string[] = [];

function createFixtureRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-cli-parse-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, "src", "math.ts"),
    `/** Add two numbers together. */
export function add(a: number, b: number): number {
  return a + b;
}
`,
    "utf8",
  );
  writeFileSync(
    join(dir, "src", "app.ts"),
    `import { add } from "./math.js";

export function run(): number {
  return add(1, 2);
}
`,
    "utf8",
  );
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseRepo", () => {
  it("writes .traceflow/graph.json and .traceflow/traceflow.d.ts headlessly", async () => {
    const repoDir = createFixtureRepo();

    const result = await parseRepo(repoDir);

    const graphPath = join(repoDir, ".traceflow", "graph.json");
    const dtsPath = join(repoDir, ".traceflow", "traceflow.d.ts");

    expect(result.graphPath).toBe(graphPath);
    expect(result.dtsPath).toBe(dtsPath);
    expect(existsSync(graphPath)).toBe(true);
    expect(existsSync(dtsPath)).toBe(true);

    const parsed = parseGraph(JSON.parse(readFileSync(graphPath, "utf8")));
    expect(parsed.metadata.filesFound).toBe(2);
    expect(parsed.metadata.filesParsed).toBe(2);

    const addFn = parsed.nodes.find(
      (n) => n.kind === "function" && n.id === "fn:src/math.ts#add",
    );
    expect(addFn).toMatchObject({
      kind: "function",
      jsdoc: "Add two numbers together.",
      signature: "function add(a: number, b: number): number",
    });

    const dts = readFileSync(dtsPath, "utf8");
    expect(dts).toContain("declare const g:");
    for (const method of [
      "entries",
      "find",
      "callers",
      "deps",
      "paths",
      "cycles",
      "blastRadius",
      "hubs",
    ]) {
      expect(dts).toContain(`${method}(`);
    }
  });

  it("type-checks TRACEFLOW_DTS against @traceflow/core result shapes", () => {
    const dir = mkdtempSync(join(tmpdir(), "traceflow-dts-check-"));
    tempDirs.push(dir);
    const dtsPath = join(dir, "traceflow.d.ts");
    const checkPath = join(dir, "check.ts");
    writeFileSync(dtsPath, TRACEFLOW_DTS, "utf8");
    writeFileSync(
      checkPath,
      `/// <reference path="./traceflow.d.ts" />
const entries = g.entries();
const found = g.find("auth", { kind: "function" });
const callers = g.callers("fn:a.ts#b", 2);
const deps = g.deps("fn:a.ts#b");
const paths = g.paths("entry:http:GET /", "fn:a.ts#b");
const cycles = g.cycles();
const blast = g.blastRadius("fn:a.ts#b");
const hubs = g.hubs();
const _check: {
  entriesLen: number;
  foundLen: number;
  callersLen: number;
  depsLen: number;
  pathsLen: number;
  importsCycles: string[][];
  callsCycles: string[][];
  blastEdges: number;
  hubTotal: number;
} = {
  entriesLen: entries.length,
  foundLen: found.length,
  callersLen: callers.length,
  depsLen: deps.length,
  pathsLen: paths.length,
  importsCycles: cycles.imports,
  callsCycles: cycles.calls,
  blastEdges: blast.edges.length,
  hubTotal: hubs.imports[0]?.totalDegree ?? 0,
};
void _check;
`,
      "utf8",
    );

    let output = "";
    try {
      execFileSync(
        "pnpm",
        ["exec", "tsc", "--ignoreConfig", "--noEmit", "--strict", "--skipLibCheck", dtsPath, checkPath],
        { encoding: "utf8", stdio: "pipe" },
      );
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message: string };
      output = `${e.stdout ?? ""}\n${e.stderr ?? ""}\n${e.message}`;
    }
    expect(output).toBe("");
  });

  it("shows a --refresh recovery hint when .traceflow/graph.json is corrupt", async () => {
    const repoDir = createFixtureRepo();
    mkdirSync(join(repoDir, ".traceflow"), { recursive: true });
    writeFileSync(join(repoDir, ".traceflow", "graph.json"), "{not-valid-json", "utf8");

    await expect(loadOrParseGraph(repoDir)).rejects.toThrow(/--refresh/);
  });

  it("keeps TRACEFLOW_DTS GraphNode and GraphEdge fields in sync with @traceflow/core/schema", () => {
    const nodeBlock = /interface GraphNode \{([\s\S]*?)\n\}/.exec(TRACEFLOW_DTS)?.[1] ?? "";
    const edgeBlock = /interface GraphEdge \{([\s\S]*?)\n\}/.exec(TRACEFLOW_DTS)?.[1] ?? "";

    const schemaNodeKeys = new Set([
      ...Object.keys(ModuleNodeSchema.shape),
      ...Object.keys(FileNodeSchema.shape),
      ...Object.keys(FunctionNodeSchema.shape),
      ...Object.keys(EntryPointNodeSchema.shape),
    ]);
    for (const key of schemaNodeKeys) {
      expect(nodeBlock, `TRACEFLOW_DTS GraphNode missing field "${key}"`).toMatch(
        new RegExp(`\\b${key}\\??:`),
      );
    }

    for (const key of Object.keys(EdgeSchema.shape)) {
      expect(edgeBlock, `TRACEFLOW_DTS GraphEdge missing field "${key}"`).toMatch(
        new RegExp(`\\b${key}\\??:`),
      );
    }
  });
});
