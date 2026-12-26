import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { parseGraph, readSummaries, writeSummaries } from "@flumemap/core";
import { runCli } from "./cli.js";
import {
  applySummariesPayload,
  buildMissingSummariesReport,
  parseSummariesInput,
  setSummaryEntry,
  type MissingSummariesReport,
} from "./summarize.js";

const tempDirs: string[] = [];

function createFixtureRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-cli-summarize-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, "src", "b.ts"),
    `export function beta(): number { return 2; }\n`,
    "utf8",
  );
  writeFileSync(
    join(dir, "src", "a.ts"),
    `export function alpha(): number { return 1; }\n`,
    "utf8",
  );
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("summarize --missing", () => {
  it("prints deterministic ASCII-sorted missing and stale File/Function items without modifying files", async () => {
    const cwd = createFixtureRepo();
    const lines: string[] = [];

    await runCli(["summarize", "--missing"], {
      cwd,
      log: (msg) => lines.push(msg),
    });

    expect(existsSync(join(cwd, ".flumemap"))).toBe(false);

    const report = JSON.parse(lines.join("\n")) as MissingSummariesReport;
    expect(report.total).toBe(report.items.length);
    expect(report.missing).toBe(report.total);
    expect(report.stale).toBe(0);
    expect(report.items.map((item) => item.nodeId)).toEqual([
      "file:src/a.ts",
      "file:src/b.ts",
      "fn:src/a.ts#alpha",
      "fn:src/b.ts#beta",
    ]);
    for (const item of report.items) {
      expect(item.status).toBe("missing");
      expect(item.hash).toBeTruthy();
      expect(item.path).toBeTruthy();
    }
    const alphaFn = report.items.find((item) => item.nodeId === "fn:src/a.ts#alpha");
    expect(alphaFn?.kind).toBe("function");
    expect(alphaFn?.startLine).toBe(1);
    expect(alphaFn?.endLine).toBe(1);
    expect(alphaFn?.signature).toBeDefined();
  });

  it("classifies fresh, stale, and missing entries and updates status after --refresh", async () => {
    const cwd = createFixtureRepo();
    await runCli(["parse"], { cwd, log: () => {} });
    const graph = parseGraph(
      JSON.parse(readFileSync(join(cwd, ".flumemap", "graph.json"), "utf8")),
    );
    const fileA = graph.nodes.find((n) => n.kind === "file" && n.id === "file:src/a.ts");
    const fnAlpha = graph.nodes.find((n) => n.kind === "function" && n.id === "fn:src/a.ts#alpha");
    if (!fileA || fileA.kind !== "file" || !fnAlpha || fnAlpha.kind !== "function") {
      throw new Error("Expected file:src/a.ts and fn:src/a.ts#alpha in graph");
    }

    writeSummaries(join(cwd, ".flumemap", "summaries.json"), {
      version: 1,
      entries: {
        [fileA.id]: { hash: fileA.hash!, text: "Module A exports alpha.", source: "agent" },
        [fnAlpha.id]: { hash: "old-hash", text: "Returns 1.", source: "agent" },
      },
    });

    const beforeLines: string[] = [];
    await runCli(["summarize", "--missing"], {
      cwd,
      log: (msg) => beforeLines.push(msg),
    });
    const before = JSON.parse(beforeLines.join("\n")) as MissingSummariesReport;
    expect(before.stale).toBe(1);
    expect(before.missing).toBe(2);
    expect(before.items.find((i) => i.nodeId === "file:src/a.ts")).toBeUndefined();
    expect(before.items.find((i) => i.nodeId === "fn:src/a.ts#alpha")?.status).toBe("stale");

    // Modify src/a.ts on disk; without --refresh it still uses cached graph.json.
    writeFileSync(
      join(cwd, "src", "a.ts"),
      `export function alpha(): number { return 10; }\n`,
      "utf8",
    );
    const refreshedLines: string[] = [];
    await runCli(["summarize", "--missing", "--refresh"], {
      cwd,
      log: (msg) => refreshedLines.push(msg),
    });
    const refreshed = JSON.parse(refreshedLines.join("\n")) as MissingSummariesReport;
    expect(refreshed.items.find((i) => i.nodeId === "file:src/a.ts")?.status).toBe("stale");
  });
});

describe("summarize helpers and --apply / --set", () => {
  it("parses both versioned store envelopes and flat Record<NodeId, SummaryEntry> payloads", () => {
    const versioned = parseSummariesInput(
      JSON.stringify({
        version: 1,
        entries: {
          "file:src/a.ts": { hash: "h1", text: "File A.", source: "agent" },
        },
      }),
    );
    expect(versioned["file:src/a.ts"]?.hash).toBe("h1");

    const flat = parseSummariesInput(
      JSON.stringify({
        "fn:src/a.ts#alpha": { hash: "h2", text: "Alpha.", source: "llm", model: "qwen" },
      }),
    );
    expect(flat["fn:src/a.ts#alpha"]?.source).toBe("llm");
  });

  it("applies summaries from --file without deleting the input file", async () => {
    const cwd = createFixtureRepo();
    const inputPath = join(cwd, "agent-summaries.json");
    writeFileSync(
      inputPath,
      JSON.stringify({
        "file:src/a.ts": { hash: "h1", text: "Exports alpha helper.", source: "agent" },
      }),
      "utf8",
    );

    const lines: string[] = [];
    await runCli(["summarize", "--apply", "--file", inputPath], {
      cwd,
      log: (msg) => lines.push(msg),
    });

    expect(existsSync(inputPath)).toBe(true);
    const store = readSummaries(join(cwd, ".flumemap", "summaries.json"));
    expect(store.entries["file:src/a.ts"]).toMatchObject({
      hash: "h1",
      text: "Exports alpha helper.",
      source: "agent",
    });
    expect(JSON.parse(lines.join("\n"))).toMatchObject({
      applied: 1,
      dryRun: false,
    });
  });

  it("applies summaries from piped stdin when --file is omitted", async () => {
    const cwd = createFixtureRepo();
    const payload = JSON.stringify({
      version: 1,
      entries: {
        "file:src/b.ts": { hash: "hb", text: "Exports beta helper.", source: "agent" },
      },
    });
    const stdin = Readable.from([payload]);
    const lines: string[] = [];

    await runCli(["summarize", "--apply"], {
      cwd,
      stdin,
      log: (msg) => lines.push(msg),
    });

    const store = readSummaries(join(cwd, ".flumemap", "summaries.json"));
    expect(store.entries["file:src/b.ts"]).toMatchObject({
      hash: "hb",
      text: "Exports beta helper.",
      source: "agent",
    });
  });

  it("sets a single source=agent entry with --set and clears stale status when updated with new hash", async () => {
    const cwd = createFixtureRepo();
    const missingLines: string[] = [];
    await runCli(["summarize", "--missing"], { cwd, log: (m) => missingLines.push(m) });
    const initial = JSON.parse(missingLines.join("\n")) as MissingSummariesReport;
    const alphaItem = initial.items.find((i) => i.nodeId === "fn:src/a.ts#alpha")!;

    // Seed stale entry first.
    await runCli(
      [
        "summarize",
        "--set",
        "fn:src/a.ts#alpha",
        "--hash",
        "stale-hash",
        "--text",
        "Returns constant 1.",
      ],
      { cwd, log: () => {} },
    );
    const staleReport = await buildMissingSummariesReport(cwd);
    expect(staleReport.items.find((i) => i.nodeId === "fn:src/a.ts#alpha")?.status).toBe("stale");

    // Re-set with the new hash and existing text.
    await runCli(
      [
        "summarize",
        "--set",
        "fn:src/a.ts#alpha",
        "--hash",
        alphaItem.hash!,
        "--text",
        "Returns constant 1.",
      ],
      { cwd, log: () => {} },
    );
    const freshStore = readSummaries(join(cwd, ".flumemap", "summaries.json"));
    expect(freshStore.entries["fn:src/a.ts#alpha"]).toMatchObject({
      hash: alphaItem.hash,
      text: "Returns constant 1.",
      source: "agent",
    });
    const afterReport = await buildMissingSummariesReport(cwd);
    expect(afterReport.items.find((i) => i.nodeId === "fn:src/a.ts#alpha")).toBeUndefined();
  });

  it("reports target counts without writing summaries.json when --dry-run is set", async () => {
    const cwd = createFixtureRepo();
    const inputPath = join(cwd, "in.json");
    writeFileSync(
      inputPath,
      JSON.stringify({
        "file:src/a.ts": { hash: "h1", text: "A.", source: "agent" },
        "file:src/b.ts": { hash: "h2", text: "B.", source: "agent" },
      }),
      "utf8",
    );

    const applyLines: string[] = [];
    await runCli(["summarize", "--apply", "--file", inputPath, "--dry-run"], {
      cwd,
      log: (m) => applyLines.push(m),
    });
    expect(existsSync(join(cwd, ".flumemap", "summaries.json"))).toBe(false);
    expect(JSON.parse(applyLines.join("\n"))).toMatchObject({
      applied: 2,
      dryRun: true,
    });

    const setLines: string[] = [];
    await runCli(
      ["summarize", "--set", "file:src/a.ts", "--hash", "h1", "--text", "A.", "--dry-run"],
      { cwd, log: (m) => setLines.push(m) },
    );
    expect(existsSync(join(cwd, ".flumemap", "summaries.json"))).toBe(false);
    expect(JSON.parse(setLines.join("\n"))).toMatchObject({
      applied: 1,
      dryRun: true,
    });
  });

  it("rejects invalid JSON, bad schema, wrong version, invalid nodeId, and empty input", async () => {
    const cwd = createFixtureRepo();
    expect(() => parseSummariesInput("{not json")).toThrow(/Invalid JSON/i);
    expect(() => parseSummariesInput("[]")).toThrow(/Expected JSON object/i);
    expect(() => parseSummariesInput(JSON.stringify({ version: 2, entries: {} }))).toThrow(
      /version/i,
    );
    expect(() => parseSummariesInput(JSON.stringify({ version: 1 }))).toThrow(
      /entries/i,
    );
    expect(() => parseSummariesInput(JSON.stringify({ entries: {} }))).toThrow(
      /version/i,
    );
    expect(() =>
      parseSummariesInput(
        JSON.stringify({
          "module:src": { hash: "h1", text: "Not allowed.", source: "agent" },
        }),
      ),
    ).toThrow();
    expect(() =>
      parseSummariesInput(
        JSON.stringify({
          "file:src/a.ts": { hash: "", text: "Missing hash.", source: "agent" },
        }),
      ),
    ).toThrow();
    expect(() =>
      applySummariesPayload(cwd, JSON.stringify({ "file:src/a.ts": { hash: "h1", text: "   ", source: "agent" } })),
    ).toThrow(/empty/i);
    expect(() => setSummaryEntry(cwd, "module:src", "h1", "Invalid node.")).toThrow();
    expect(() => setSummaryEntry(cwd, "file:src/a.ts", "", "Missing hash.")).toThrow();
    expect(() => setSummaryEntry(cwd, "file:src/a.ts", "h1", "   ")).toThrow(/empty/i);

    await expect(
      runCli(["summarize", "--apply"], { cwd, stdin: Readable.from([""]), log: () => {} }),
    ).rejects.toThrow(/No JSON input/i);
  });
});

describe("summarize --model (Ollama runner)", () => {
  it("skips fresh entries with 0 LLM calls even when --model differs, and refreshes missing/stale nodes", async () => {
    const cwd = createFixtureRepo();
    await runCli(["parse"], { cwd, log: () => {} });
    const graph = parseGraph(
      JSON.parse(readFileSync(join(cwd, ".flumemap", "graph.json"), "utf8")),
    );
    const fileA = graph.nodes.find((n) => n.kind === "file" && n.id === "file:src/a.ts");
    const fileB = graph.nodes.find((n) => n.kind === "file" && n.id === "file:src/b.ts");
    const fnAlpha = graph.nodes.find((n) => n.kind === "function" && n.id === "fn:src/a.ts#alpha");
    if (
      !fileA ||
      fileA.kind !== "file" ||
      !fileB ||
      fileB.kind !== "file" ||
      !fnAlpha ||
      fnAlpha.kind !== "function"
    ) {
      throw new Error("Expected fixture nodes in graph");
    }

    writeSummaries(join(cwd, ".flumemap", "summaries.json"), {
      version: 1,
      entries: {
        [fileA.id]: {
          hash: fileA.hash!,
          text: "Cached summary for A.",
          source: "llm",
          model: "old-model",
        },
        [fileB.id]: {
          hash: fileB.hash!,
          text: "Cached summary for B.",
          source: "agent",
        },
        [fnAlpha.id]: {
          hash: "stale-hash",
          text: "Outdated alpha summary.",
          source: "llm",
          model: "old-model",
        },
      },
    });

    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ url, body });
      return new Response(
        JSON.stringify({ response: "```\nReturns a generated summary.\n```" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const lines: string[] = [];
    await runCli(["summarize", "--model", "qwen2.5-coder:7b"], {
      cwd,
      fetch: fakeFetch,
      log: (m) => lines.push(m),
    });

    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.url === "http://localhost:11434/api/generate")).toBe(true);
    expect(calls.every((c) => c.body.model === "qwen2.5-coder:7b" && c.body.stream === false)).toBe(
      true,
    );

    const store = readSummaries(join(cwd, ".flumemap", "summaries.json"));
    expect(store.entries["file:src/a.ts"]).toMatchObject({
      hash: fileA.hash,
      text: "Cached summary for A.",
      source: "llm",
      model: "old-model",
    });
    expect(store.entries["file:src/b.ts"]).toMatchObject({
      hash: fileB.hash,
      text: "Cached summary for B.",
      source: "agent",
    });
    expect(store.entries["fn:src/a.ts#alpha"]).toMatchObject({
      hash: fnAlpha.hash,
      text: "Returns a generated summary.",
      source: "llm",
      model: "qwen2.5-coder:7b",
    });
    expect(store.entries["fn:src/a.ts#alpha"]?.updatedAt).toBeTruthy();
    expect(store.entries["fn:src/b.ts#beta"]?.source).toBe("llm");

    // Re-running with another model skips everything with 0 LLM calls.
    calls.length = 0;
    await runCli(["summarize", "--model", "other-model"], {
      cwd,
      fetch: fakeFetch,
      log: () => {},
    });
    expect(calls).toHaveLength(0);
  });

  it("re-summarizes fresh entries with a different model under --refresh-model and all nodes under --force", async () => {
    const cwd = createFixtureRepo();
    await runCli(["parse"], { cwd, log: () => {} });
    const graph = parseGraph(
      JSON.parse(readFileSync(join(cwd, ".flumemap", "graph.json"), "utf8")),
    );
    const entries: Record<string, { hash: string; text: string; source: "llm" | "agent"; model?: string }> = {};
    for (const node of graph.nodes) {
      if (node.kind !== "file" && node.kind !== "function") continue;
      entries[node.id] = {
        hash: node.hash!,
        text: `Existing summary for ${node.id}.`,
        source: node.id === "file:src/b.ts" ? "agent" : "llm",
        ...(node.id === "file:src/b.ts"
          ? {}
          : { model: node.id === "file:src/a.ts" ? "qwen2.5-coder:7b" : "old-model" }),
      };
    }
    writeSummaries(join(cwd, ".flumemap", "summaries.json"), { version: 1, entries });

    const seenModels: string[] = [];
    const fakeFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { model: string };
      seenModels.push(body.model);
      return new Response(JSON.stringify({ response: "Updated summary." }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const refreshOut: string[] = [];
    await runCli(["summarize", "--model", "qwen2.5-coder:7b", "--refresh-model"], {
      cwd,
      fetch: fakeFetch,
      log: (m) => refreshOut.push(m),
    });
    const refreshResult = JSON.parse(refreshOut.join("\n")) as {
      skipped: number;
      targeted: number;
      summarized: number;
      nodeIds: string[];
    };
    expect(refreshResult.skipped).toBe(2);
    expect(refreshResult.targeted).toBe(2);
    expect(refreshResult.summarized).toBe(2);
    expect(refreshResult.nodeIds).toEqual(["fn:src/a.ts#alpha", "fn:src/b.ts#beta"]);
    expect(seenModels).toHaveLength(2);

    const forceOut: string[] = [];
    seenModels.length = 0;
    await runCli(["summarize", "--model", "qwen2.5-coder:7b", "--force"], {
      cwd,
      fetch: fakeFetch,
      log: (m) => forceOut.push(m),
    });
    const forceResult = JSON.parse(forceOut.join("\n")) as {
      skipped: number;
      targeted: number;
      summarized: number;
    };
    expect(forceResult.skipped).toBe(0);
    expect(forceResult.targeted).toBe(4);
    expect(forceResult.summarized).toBe(4);
    expect(seenModels).toHaveLength(4);
  });

  it("supports --dry-run, custom --base-url, and --concurrency without writing files on dry-run", async () => {
    const cwd = createFixtureRepo();
    let fetchCalls = 0;
    const urls: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const fakeFetch: typeof fetch = async (input) => {
      fetchCalls++;
      urls.push(String(input));
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      return new Response(JSON.stringify({ response: "Summarized node." }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const dryOut: string[] = [];
    await runCli(
      ["summarize", "--model", "qwen2.5-coder:7b", "--base-url", "http://127.0.0.1:11435/", "--dry-run"],
      { cwd, fetch: fakeFetch, log: (m) => dryOut.push(m) },
    );
    expect(fetchCalls).toBe(0);
    expect(existsSync(join(cwd, ".flumemap", "summaries.json"))).toBe(false);
    expect(JSON.parse(dryOut.join("\n"))).toMatchObject({
      dryRun: true,
      targeted: 4,
      summarized: 0,
    });

    await runCli(
      [
        "summarize",
        "--model",
        "qwen2.5-coder:7b",
        "--base-url",
        "http://127.0.0.1:11435/",
        "--concurrency",
        "2",
      ],
      { cwd, fetch: fakeFetch, log: () => {} },
    );
    expect(fetchCalls).toBe(4);
    expect(urls.every((u) => u === "http://127.0.0.1:11435/api/generate")).toBe(true);
    expect(maxInFlight).toBe(2);
  });

  it("produces actionable errors when Ollama is unreachable or returns malformed output", async () => {
    const cwd = createFixtureRepo();

    const unreachableFetch: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(
      runCli(["summarize", "--model", "qwen2.5-coder:7b"], {
        cwd,
        fetch: unreachableFetch,
        log: () => {},
      }),
    ).rejects.toThrow(/Failed to reach Ollama.*ollama serve/i);

    const notFoundFetch: typeof fetch = async () =>
      new Response("model not found", { status: 404 });
    await expect(
      runCli(["summarize", "--model", "missing-model"], {
        cwd,
        fetch: notFoundFetch,
        log: () => {},
      }),
    ).rejects.toThrow(/404.*ollama pull missing-model/i);

    const badJsonFetch: typeof fetch = async () =>
      new Response("{not json", { status: 200 });
    await expect(
      runCli(["summarize", "--model", "qwen2.5-coder:7b"], {
        cwd,
        fetch: badJsonFetch,
        log: () => {},
      }),
    ).rejects.toThrow(/Malformed JSON/i);

    const missingFieldFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ done: true }), { status: 200 });
    await expect(
      runCli(["summarize", "--model", "qwen2.5-coder:7b"], {
        cwd,
        fetch: missingFieldFetch,
        log: () => {},
      }),
    ).rejects.toThrow(/response/i);

    const emptyTextFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ response: "   " }), { status: 200 });
    await expect(
      runCli(["summarize", "--model", "qwen2.5-coder:7b"], {
        cwd,
        fetch: emptyTextFetch,
        log: () => {},
      }),
    ).rejects.toThrow(/empty/i);
  });

  it("validates --concurrency and flag combinations for summarize --model", async () => {
    const cwd = createFixtureRepo();
    await expect(
      runCli(["summarize", "--model", "qwen", "--concurrency", "0"], { cwd, log: () => {} }),
    ).rejects.toThrow(/--concurrency/i);
    await expect(
      runCli(["summarize", "--model", "qwen", "--concurrency", "abc"], { cwd, log: () => {} }),
    ).rejects.toThrow(/--concurrency/i);
    await expect(
      runCli(["summarize", "--missing", "--base-url", "http://localhost:11434"], {
        cwd,
        log: () => {},
      }),
    ).rejects.toThrow(/--model/i);
    await expect(
      runCli(["summarize", "--missing", "--model", "qwen"], { cwd, log: () => {} }),
    ).rejects.toThrow(/exactly one/i);
  });
});
