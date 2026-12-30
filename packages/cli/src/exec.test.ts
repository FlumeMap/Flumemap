import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { compareAscii } from "@flumemap/core/schema";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./cli.js";
import { runExec } from "./exec.js";

const tempDirs: string[] = [];

function createFixtureRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-cli-exec-"));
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
  it("auto-parses when .flumemap/graph.json is missing and runs -e TypeScript", async () => {
    const cwd = createFixtureRepo();
    const result = await runExec({
      cwd,
      code: `const fns = g.find("add", { kind: "function" });
console.log(fns.map((f) => f.id).join(","));`,
    });

    expect(existsSync(join(cwd, ".flumemap", "graph.json"))).toBe(true);
    expect(existsSync(join(cwd, ".flumemap", "flumemap.d.ts"))).toBe(true);
    expect(result.output).toBe("fn:src/math.ts#add");
  });

  it("exposes all 8 synchronous g.* methods", async () => {
    const cwd = createFixtureRepo();
    writeFileSync(
      join(cwd, "src", "server.ts"),
      `import express from "express";
import { handleRequest } from "./app.js";

const app = express();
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
      execFileSync("pnpm", ["--filter", "flumemap", "build"], { stdio: "pipe" });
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
  }, 30000);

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

  it("prefers bundled FLUMEMAP_DTS (including GraphNode.hash) over stale .flumemap/flumemap.d.ts", async () => {
    const cwd = createFixtureRepo();
    await runExec({ cwd, code: `g.entries()` });

    // Overwrite on-disk flumemap.d.ts with a stale/incomplete declaration.
    writeFileSync(
      join(cwd, ".flumemap", "flumemap.d.ts"),
      `interface GraphNode { id: string; }\ndeclare const g: { find(p: string): GraphNode[] };\n`,
      "utf8",
    );

    const res = await runExec({
      cwd,
      code: `g.find("add", { kind: "function" }).map((n) => typeof n.hash)`,
    });
    expect(res.output).toContain("string");
  });

  it("g.summary() returns fresh, stale, missing, and handles missing summaries file and unknown IDs", async () => {
    const cwd = createFixtureRepo();
    const parseRes = await runExec({
      cwd,
      code: `JSON.stringify(Object.fromEntries(g.find("").filter(n => n.kind === "file" || n.kind === "function").map(n => [n.id, n.hash])))`,
    });
    const hashes = JSON.parse(parseRes.output) as Record<string, string>;
    const addId = "fn:src/math.ts#add";
    const mulId = "fn:src/math.ts#mul";
    const helperId = "fn:src/app.ts#helper";
    const mathFileId = "file:src/math.ts";

    // Before .flumemap/summaries.json exists, summaries report missing with currentHash.
    const noFileRes = await runExec({
      cwd,
      code: `JSON.stringify({
        add: g.summary("${addId}"),
        missing: g.summary("fn:src/does-not-exist.ts#nope"),
      })`,
    });
    const noFile = JSON.parse(noFileRes.output) as Record<string, unknown>;
    expect(noFile.add).toEqual({ status: "missing", currentHash: hashes[addId] });
    expect(noFile.missing).toEqual({ status: "missing" });

    // Write summaries.json with one fresh, one stale, and leave others missing.
    writeFileSync(
      join(cwd, ".flumemap", "summaries.json"),
      JSON.stringify(
        {
          version: 1,
          entries: {
            [addId]: {
              hash: hashes[addId],
              text: "Adds two numbers.",
              source: "agent",
            },
            [mulId]: {
              hash: "outdated-hash",
              text: "Old multiplication summary.",
              source: "llm",
              model: "test-model",
            },
            [mathFileId]: {
              hash: hashes[mathFileId],
              text: "Basic arithmetic helpers.",
              source: "agent",
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const res = await runExec({
      cwd,
      code: `JSON.stringify({
        add: g.summary("${addId}"),
        mul: g.summary("${mulId}"),
        helper: g.summary("${helperId}"),
        mathFile: g.summary("${mathFileId}"),
        unknown: g.summary("fn:src/unknown.ts#missing"),
        mod: g.summary("module:src"),
      })`,
    });
    const parsed = JSON.parse(res.output) as Record<string, unknown>;
    expect(parsed.add).toEqual({
      status: "fresh",
      currentHash: hashes[addId],
      entry: {
        hash: hashes[addId],
        text: "Adds two numbers.",
        source: "agent",
      },
    });
    expect(parsed.mul).toEqual({
      status: "stale",
      currentHash: hashes[mulId],
      entry: {
        hash: "outdated-hash",
        text: "Old multiplication summary.",
        source: "llm",
        model: "test-model",
      },
    });
    expect(parsed.helper).toEqual({
      status: "missing",
      currentHash: hashes[helperId],
    });
    expect(parsed.mathFile).toEqual({
      status: "fresh",
      currentHash: hashes[mathFileId],
      entry: {
        hash: hashes[mathFileId],
        text: "Basic arithmetic helpers.",
        source: "agent",
      },
    });
    expect(parsed.unknown).toEqual({ status: "missing" });
    expect(parsed.mod).toEqual({ status: "missing" });
  });

  it("g.missingSummaries() filters missing/stale nodes by status, kind, entryId, and moduleId in ASCII order", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "flumemap-cli-exec-summaries-"));
    tempDirs.push(cwd);
    mkdirSync(join(cwd, "src", "billing"), { recursive: true });
    mkdirSync(join(cwd, "src", "math"), { recursive: true });

    writeFileSync(
      join(cwd, "src", "math", "ops.ts"),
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
      join(cwd, "src", "billing", "service.ts"),
      `import { add } from "../math/ops.js";
export function charge(a: number): number {
  return add(a, 1);
}
export function refund(a: number): number {
  return a;
}
`,
      "utf8",
    );
    writeFileSync(
      join(cwd, "src", "server.ts"),
      `import express from "express";
import { charge } from "./billing/service.js";
const app = express();
app.get("/charge", charge);
`,
      "utf8",
    );

    const hashRes = await runExec({
      cwd,
      code: `JSON.stringify(Object.fromEntries(g.find("").filter(n => n.kind === "file" || n.kind === "function").map(n => [n.id, n.hash])))`,
    });
    const hashes = JSON.parse(hashRes.output) as Record<string, string>;

    // When summaries.json does not exist yet, every File and Function is returned as missing in ASCII order.
    const allIds = Object.keys(hashes).sort(compareAscii);
    const noStoreRes = await runExec({
      cwd,
      code: `JSON.stringify(g.missingSummaries())`,
    });
    const noStore = JSON.parse(noStoreRes.output) as Array<{
      nodeId: string;
      kind: string;
      status: string;
      currentHash?: string;
    }>;
    expect(noStore.map((item) => item.nodeId)).toEqual(allIds);
    expect(noStore.every((item) => item.status === "missing")).toBe(true);

    // Mark charge fresh, add stale, leave everything else missing.
    writeFileSync(
      join(cwd, ".flumemap", "summaries.json"),
      JSON.stringify(
        {
          version: 1,
          entries: {
            "fn:src/billing/service.ts#charge": {
              hash: hashes["fn:src/billing/service.ts#charge"],
              text: "Charges a customer.",
              source: "agent",
            },
            "fn:src/math/ops.ts#add": {
              hash: "stale-hash",
              text: "Adds two numbers.",
              source: "llm",
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const res = await runExec({
      cwd,
      code: `JSON.stringify({
        all: g.missingSummaries().map(m => [m.nodeId, m.status]),
        staleOnly: g.missingSummaries({ status: "stale" }),
        missingFiles: g.missingSummaries({ status: "missing", kind: "file" }).map(m => m.nodeId),
        billingMod: g.missingSummaries({ moduleId: "module:src/billing" }).map(m => m.nodeId),
        chargeFlow: g.missingSummaries({ entryId: "entry:http:GET /charge" }).map(m => [m.nodeId, m.status]),
        chargeFlowMissingFn: g.missingSummaries({ entryId: "entry:http:GET /charge", kind: "function", status: "missing" }).map(m => m.nodeId),
        unknownEntry: g.missingSummaries({ entryId: "entry:http:GET /nope" }),
        unknownMod: g.missingSummaries({ moduleId: "module:src/nope" }),
      })`,
    });
    const parsed = JSON.parse(res.output) as {
      all: Array<[string, string]>;
      staleOnly: Array<{ nodeId: string; kind: string; status: string; currentHash?: string; entry?: unknown }>;
      missingFiles: string[];
      billingMod: string[];
      chargeFlow: Array<[string, string]>;
      chargeFlowMissingFn: string[];
      unknownEntry: unknown[];
      unknownMod: unknown[];
    };

    const expectedAllIds = allIds.filter((id) => id !== "fn:src/billing/service.ts#charge");
    expect(parsed.all.map(([id]) => id)).toEqual(expectedAllIds);
    expect(parsed.staleOnly).toEqual([
      {
        nodeId: "fn:src/math/ops.ts#add",
        kind: "function",
        status: "stale",
        currentHash: hashes["fn:src/math/ops.ts#add"],
        entry: {
          hash: "stale-hash",
          text: "Adds two numbers.",
          source: "llm",
        },
      },
    ]);
    expect(parsed.missingFiles).toEqual([
      "file:src/billing/service.ts",
      "file:src/math/ops.ts",
      "file:src/server.ts",
    ]);
    expect(parsed.billingMod).toEqual([
      "file:src/billing/service.ts",
      "fn:src/billing/service.ts#refund",
    ]);
    expect(parsed.chargeFlow).toEqual([
      ["file:src/billing/service.ts", "missing"],
      ["file:src/math/ops.ts", "missing"],
      ["fn:src/math/ops.ts#add", "stale"],
    ]);
    expect(parsed.chargeFlowMissingFn).toEqual([]);
    expect(parsed.unknownEntry).toEqual([]);
    expect(parsed.unknownMod).toEqual([]);

    // Pre-execution type-checker catches invalid option keys/values.
    await expect(
      runExec({ cwd, code: `g.missingSummaries({ status: "fresh" });` }),
    ).rejects.toThrow(/Type-check failed/);
    await expect(
      runExec({ cwd, code: `g.missingSummaries({ badKey: "x" });` }),
    ).rejects.toThrow(/Type-check failed/);

    // Drift guard: every field declared in FLUMEMAP_DTS compiles and runtime keys match.
    const shapeRes = await runExec({
      cwd,
      code: `JSON.stringify((() => {
        const s = g.summary("fn:src/billing/service.ts#charge");
        const m = g.missingSummaries({ status: "stale" })[0];
        return {
          summaryKeys: Object.keys(s).sort(),
          missingKeys: Object.keys(m).sort(),
          typedCheck: [
            s.status,
            s.currentHash,
            s.entry?.hash,
            s.entry?.text,
            s.entry?.source,
            s.entry?.model,
            s.entry?.updatedAt,
            m.nodeId,
            m.kind,
            m.status,
            m.currentHash,
            m.entry?.hash,
          ],
        };
      })())`,
    });
    const shapes = JSON.parse(shapeRes.output) as {
      summaryKeys: string[];
      missingKeys: string[];
    };
    expect(shapes.summaryKeys).toEqual(["currentHash", "entry", "status"]);
    expect(shapes.missingKeys).toEqual([
      "currentHash",
      "entry",
      "kind",
      "nodeId",
      "status",
    ]);
  });
});
