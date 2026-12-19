import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./cli.js";
import { runExec } from "./exec.js";

const tempDirs: string[] = [];

function createFixtureRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-cli-exec-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, "src", "math.ts"),
    `export function add(a: number, b: number): number {
  return a + b;
}
export function mul(a: number, b: number): number {
  return a * b;
}
`,
    "utf8",
  );
  writeFileSync(
    join(dir, "src", "app.ts"),
    `import { add } from "./math.js";

export function handleRequest(): number {
  return helper();
}

function helper(): number {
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

describe("runExec", () => {
  it("auto-parses when .traceflow/graph.json is missing and runs -e TypeScript", async () => {
    const cwd = createFixtureRepo();
    const result = await runExec({
      cwd,
      code: `const fns = g.find("add", { kind: "function" });
console.log(fns.map((f) => f.id).join(","));`,
    });

    expect(existsSync(join(cwd, ".traceflow", "graph.json"))).toBe(true);
    expect(existsSync(join(cwd, ".traceflow", "traceflow.d.ts"))).toBe(true);
    expect(result.output).toBe("fn:src/math.ts#add");
  });

  it("exposes all 8 synchronous g.* methods", async () => {
    const cwd = createFixtureRepo();
    writeFileSync(
      join(cwd, "src", "server.ts"),
      `import { handleRequest } from "./app.js";

const app = { get: (_path: string, _fn: () => number) => {} };
app.get("/health", handleRequest);
`,
      "utf8",
    );

    const result = await runExec({
      cwd,
      code: `
const entries = g.entries();
const found = g.find("handleRequest", { kind: "function" });
const callers = g.callers("fn:src/math.ts#add", 2);
const deps = g.deps("fn:src/app.ts#handleRequest", 2);
const paths = g.paths("fn:src/app.ts#handleRequest", "fn:src/math.ts#add");
const cycles = g.cycles();
const blast = g.blastRadius("fn:src/math.ts#add");
const hubs = g.hubs();

console.log(JSON.stringify({
  entries: entries.map(e => e.id),
  found: found.map(f => f.id),
  callers: callers.map(c => c.id),
  deps: deps.map(d => d.id),
  paths: paths.map(p => p.map(n => n.id)),
  cycles,
  blastUpstream: blast.upstream,
  hubCallsTop: hubs.calls[0]?.nodeId ?? null,
}));
`,
    });

    const parsed = JSON.parse(result.output) as {
      entries: string[];
      found: string[];
      callers: string[];
      deps: string[];
      paths: string[][];
      cycles: { imports: string[][]; calls: string[][] };
      blastUpstream: string[];
      hubCallsTop: string | null;
    };

    expect(parsed.entries).toContain("entry:http:GET /health");
    expect(parsed.found).toEqual(["fn:src/app.ts#handleRequest"]);
    expect(parsed.callers).toContain("fn:src/app.ts#helper");
    expect(parsed.callers).toContain("fn:src/app.ts#handleRequest");
    expect(parsed.deps).toEqual([
      "fn:src/app.ts#helper",
      "fn:src/math.ts#add",
    ]);
    expect(parsed.paths).toEqual([
      [
        "fn:src/app.ts#handleRequest",
        "fn:src/app.ts#helper",
        "fn:src/math.ts#add",
      ],
    ]);
    expect(parsed.cycles).toEqual({ imports: [], calls: [] });
    expect(parsed.blastUpstream).toContain("fn:src/app.ts#handleRequest");
    expect(parsed.hubCallsTop).toBeTruthy();
  });

  it("blocks execution and reports clear diagnostics on TypeScript errors", async () => {
    const cwd = createFixtureRepo();
    await expect(
      runExec({
        cwd,
        code: `const x: number = "not-a-number"; console.log(x);`,
      }),
    ).rejects.toThrow(/TS2322/);

    await expect(
      runExec({
        cwd,
        code: `g.doesNotExist();`,
      }),
    ).rejects.toThrow(/doesNotExist/);
  });

  it("blocks fs, process, fetch, require, and import in the sandbox", async () => {
    const cwd = createFixtureRepo();
    for (const forbidden of [
      `process.exit(1);`,
      `fetch("https://example.com");`,
      `require("node:fs");`,
      `import fs from "node:fs"; console.log(fs);`,
    ]) {
      await expect(runExec({ cwd, code: forbidden })).rejects.toThrow(/Type-check failed/);
    }

    const runtimeCheck = await runExec({
      cwd,
      code: `const gAny = globalThis as Record<string, unknown>;
console.log(JSON.stringify({
  fs: typeof gAny.fs,
  process: typeof gAny.process,
  fetch: typeof gAny.fetch,
  require: typeof gAny.require,
}));`,
    });
    expect(JSON.parse(runtimeCheck.output)).toEqual({
      fs: "undefined",
      process: "undefined",
      fetch: "undefined",
      require: "undefined",
    });
  });

  it("interrupts synchronous CPU loops after --timeout", async () => {
    const cwd = createFixtureRepo();
    await expect(
      runExec({
        cwd,
        code: `while (true) {}`,
        timeoutMs: 50,
      }),
    ).rejects.toThrow(/timed out/i);
  });

  it("truncates output at item boundaries with an omission hint unless --full is set", async () => {
    const cwd = createFixtureRepo();
    const code = `for (let i = 0; i < 30; i++) {
  console.log("item-" + String(i).padStart(2, "0") + "-padding-to-exceed-limit");
}`;

    const truncated = await runExec({
      cwd,
      code,
      maxOutput: 200,
    });
    expect(truncated.truncated).toBe(true);
    expect(truncated.output.length).toBeLessThanOrEqual(200);
    expect(truncated.output).toContain("item-00-padding-to-exceed-limit");
    expect(truncated.output).toContain("pass --full");
    // Ensure item-boundary truncation: no partial "item-XX-padding" line.
    const lines = truncated.output.split("\n");
    for (const line of lines.slice(0, -1)) {
      expect(line).toMatch(/^item-\d{2}-padding-to-exceed-limit$/);
    }

    const full = await runExec({
      cwd,
      code,
      maxOutput: 200,
      full: true,
    });
    expect(full.truncated).toBe(false);
    expect(full.output.split("\n")).toHaveLength(30);

    // Multi-line console.log items are kept or omitted as whole items, never split mid-item.
    const multiLine = await runExec({
      cwd,
      code: `console.log("block-1-a\\nblock-1-b");
console.log("block-2-a\\n" + "x".repeat(120));`,
      maxOutput: 130,
    });
    expect(multiLine.truncated).toBe(true);
    expect(multiLine.output).toContain("block-1-a\nblock-1-b");
    expect(multiLine.output).not.toContain("block-2-a");
  });

  it("accepts stdin via runCli and exits non-zero via CLI binary on errors", async () => {
    const cwd = createFixtureRepo();
    const logs: string[] = [];
    await runCli(["exec"], {
      cwd,
      stdin: Readable.from([`console.log(g.find("add").length);`]),
      log: (msg) => logs.push(msg),
    });
    expect(logs).toEqual(["1"]);

    // Verify real CLI binary with -e, stdin, type error, and timeout
    const binPath = resolve(process.cwd(), "packages", "cli", "dist", "bin.js");
    if (!existsSync(binPath)) {
      execFileSync("pnpm", ["--filter", "@traceflow/cli", "build"], { stdio: "pipe" });
    }

    const okRes = spawnSync(process.execPath, [binPath, "exec", "-e", `console.log("ok");`], {
      cwd,
      encoding: "utf8",
    });
    expect(okRes.status).toBe(0);
    expect(okRes.stdout.trim()).toBe("ok");

    const stdinRes = spawnSync(process.execPath, [binPath, "exec"], {
      cwd,
      input: `console.log("from-stdin");`,
      encoding: "utf8",
    });
    expect(stdinRes.status).toBe(0);
    expect(stdinRes.stdout.trim()).toBe("from-stdin");

    const errRes = spawnSync(process.execPath, [binPath, "exec", "-e", `const n: number = "bad";`], {
      cwd,
      encoding: "utf8",
    });
    expect(errRes.status).not.toBe(0);
    expect(errRes.stderr).toContain("TS2322");

    const timeoutRes = spawnSync(
      process.execPath,
      [binPath, "exec", "--timeout", "50", "-e", `while (true) {}`],
      { cwd, encoding: "utf8" },
    );
    expect(timeoutRes.status).not.toBe(0);
    expect(timeoutRes.stderr.toLowerCase()).toContain("timed out");
  }, 15000);

  it("auto-prints bare trailing expressions without breaking explicit console.log", async () => {
    const cwd = createFixtureRepo();

    const exprRes = await runExec({
      cwd,
      code: `g.find("add", { kind: "function" }).map((n) => n.id)`,
    });
    expect(exprRes.output).toContain("fn:src/math.ts#add");

    const emptyEntriesRes = await runExec({
      cwd,
      code: `g.entries()`,
    });
    expect(emptyEntriesRes.output).toBe("[]");

    const logRes = await runExec({
      cwd,
      code: `console.log("explicit")`,
    });
    expect(logRes.output).toBe("explicit");

    const declRes = await runExec({
      cwd,
      code: `const x = g.find("add").length;`,
    });
    expect(declRes.output).toBe("");
  });

  it("preserves a bounded prefix plus truncation hint when the first output item exceeds maxOutput", async () => {
    const cwd = createFixtureRepo();
    const res = await runExec({
      cwd,
      code: `console.log("PREFIX:" + "A".repeat(400));`,
      maxOutput: 180,
    });

    expect(res.truncated).toBe(true);
    expect(res.output.length).toBeLessThanOrEqual(180);
    expect(res.output).toContain("PREFIX:AAAA");
    expect(res.output).toContain("pass --full");
  });

  it("prefers bundled TRACEFLOW_DTS (including GraphNode.hash) over stale .traceflow/traceflow.d.ts", async () => {
    const cwd = createFixtureRepo();
    await runExec({ cwd, code: `g.entries()` });

    // Overwrite on-disk traceflow.d.ts with a stale/incomplete declaration.
    writeFileSync(
      join(cwd, ".traceflow", "traceflow.d.ts"),
      `interface GraphNode { id: string; }\ndeclare const g: { find(p: string): GraphNode[] };\n`,
      "utf8",
    );

    const res = await runExec({
      cwd,
      code: `g.find("add", { kind: "function" }).map((n) => typeof n.hash)`,
    });
    expect(res.output).toContain("string");
  });
});
