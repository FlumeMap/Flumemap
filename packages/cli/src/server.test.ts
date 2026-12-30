import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "./server.js";

const tempDirs: string[] = [];
const runningServers: RunningServer[] = [];

function createExpressFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-cli-server-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "src", "routes"), { recursive: true });
  mkdirSync(join(dir, "src", "lib"), { recursive: true });

  writeFileSync(
    join(dir, "src", "lib", "greet.ts"),
    `/** Build a greeting message. */
export function buildGreeting(name: string): string {
  return \`Hello, \${name}\`;
}
`,
    "utf8",
  );

  writeFileSync(
    join(dir, "src", "routes", "health.ts"),
    `import express from "express";
import { buildGreeting } from "../lib/greet.js";

const app = express();

/** Handle GET /health requests. */
export function handleHealth(): string {
  return buildGreeting("world");
}

app.get("/health", handleHealth);
`,
    "utf8",
  );

  return dir;
}

afterEach(async () => {
  await Promise.all(runningServers.splice(0).map((s) => s.close()));
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("startServer", () => {
  it("auto-parses missing graph, serves static UI, and exposes lazy /api/* endpoints", async () => {
    const repoDir = createExpressFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    expect(server.port).toBeGreaterThan(0);
    expect(existsSync(join(repoDir, ".flumemap", "graph.json"))).toBe(true);
    expect(existsSync(join(repoDir, ".flumemap", "flumemap.d.ts"))).toBe(true);

    const uiRes = await fetch(`${server.url}/`);
    expect(uiRes.status).toBe(200);
    expect(uiRes.headers.get("content-type")).toContain("text/html");
    const html = await uiRes.text();
    expect(html.toLowerCase()).toContain("<!doctype html");

    const overviewRes = await fetch(`${server.url}/api/overview`);
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      repoName: string;
      metadata: {
        resolutionStats: { totalImports: number; resolvedImports: number };
        filesFound?: number;
        filesParsed?: number;
        filesSkipped?: unknown[];
      };
      modules: Array<{ id: string; fileCount: number; entryPointCount: number }>;
      files: Array<{ id: string; kind: string; role: string; parentId?: string }>;
      functions: Array<{ id: string; kind: string; parentId?: string; jsdoc?: string }>;
      importEdges: Array<{ kind: string; from: string; to: string; order?: number }>;
      handlesEdges: Array<{ kind: string; from: string; to: string; order?: number }>;
      moduleEdges: Array<{ from: string; to: string; kind: string; count: number }>;
      fileRoles: Record<string, number>;
      hubs: { imports: unknown[]; calls: unknown[] };
      cycles: { imports: unknown[]; calls: unknown[] };
      unresolved: { total: number; items: unknown[] };
    };
    expect(overview.repoName).toBeTruthy();
    expect(overview.metadata.filesFound).toBe(2);
    expect(overview.metadata.filesParsed).toBe(2);
    expect(overview.metadata.resolutionStats.totalImports).toBeGreaterThanOrEqual(1);
    expect(overview.modules.length).toBeGreaterThanOrEqual(1);
    expect(overview.files.length).toBe(2);
    expect(overview.functions.map((f) => f.id)).toEqual([
      "fn:src/lib/greet.ts#buildGreeting",
      "fn:src/routes/health.ts#handleHealth",
    ]);
    expect(overview.importEdges).toEqual([
      {
        kind: "imports",
        from: "file:src/routes/health.ts",
        to: "file:src/lib/greet.ts",
      },
    ]);
    expect(overview.handlesEdges).toEqual([
      {
        kind: "handles",
        from: "entry:http:GET /health",
        to: "fn:src/routes/health.ts#handleHealth",
        order: 0,
      },
    ]);
    expect(overview.moduleEdges.length).toBeGreaterThanOrEqual(1);
    expect(Object.keys(overview.fileRoles).length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(overview.hubs.imports)).toBe(true);
    expect(Array.isArray(overview.cycles.imports)).toBe(true);
    expect(typeof overview.unresolved.total).toBe("number");

    const entriesRes = await fetch(`${server.url}/api/entries`);
    expect(entriesRes.status).toBe(200);
    const entriesBody = (await entriesRes.json()) as {
      entries: Array<{ id: string; label?: string; tag: string; fileId?: string; moduleId?: string }>;
    };
    expect(entriesBody.entries.some((e) => e.id === "entry:http:GET /health")).toBe(true);
    const healthEntry = entriesBody.entries.find((e) => e.id === "entry:http:GET /health")!;
    expect(healthEntry.tag).toBe("http");

    const flowRes = await fetch(
      `${server.url}/api/flow?entry=${encodeURIComponent(healthEntry.id)}`,
    );
    expect(flowRes.status).toBe(200);
    const flow = (await flowRes.json()) as {
      entryPointId: string;
      nodes: Array<{ id: string; kind: string; signature?: string; jsdoc?: string }>;
      edges: Array<{ from: string; to: string; kind: string }>;
      unresolved: unknown[];
    };
    expect(flow.entryPointId).toBe("entry:http:GET /health");
    const greetNode = flow.nodes.find((n) => n.id === "fn:src/lib/greet.ts#buildGreeting");
    expect(greetNode).toMatchObject({
      kind: "function",
      jsdoc: "Build a greeting message.",
      signature: "function buildGreeting(name: string): string",
    });

    const missingParamRes = await fetch(`${server.url}/api/flow`);
    expect(missingParamRes.status).toBe(400);

    const unknownEntryRes = await fetch(`${server.url}/api/flow?entry=entry:http:GET%20/missing`);
    expect(unknownEntryRes.status).toBe(404);
  });

  it("caches /api/overview and /api/entries responses per loaded graph instance", async () => {
    const repoDir = createExpressFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    const [overview1, overview2] = await Promise.all([
      fetch(`${server.url}/api/overview`).then((r) => r.text()),
      fetch(`${server.url}/api/overview`).then((r) => r.text()),
    ]);
    expect(overview1).toBe(overview2);

    const [entries1, entries2] = await Promise.all([
      fetch(`${server.url}/api/entries`).then((r) => r.text()),
      fetch(`${server.url}/api/entries`).then((r) => r.text()),
    ]);
    expect(entries1).toBe(entries2);
  });

  it("reuses existing .flumemap/graph.json unless refresh is true", async () => {
    const repoDir = createExpressFixture();
    const first = await startServer({ cwd: repoDir, port: 0, open: false });
    await first.close();

    const graphPath = join(repoDir, ".flumemap", "graph.json");
    const before = readFileSync(graphPath, "utf8");

    const second = await startServer({ cwd: repoDir, port: 0, open: false });
    await second.close();
    expect(readFileSync(graphPath, "utf8")).toBe(before);

    const third = await startServer({ cwd: repoDir, port: 0, open: false, refresh: true });
    await third.close();
    expect(existsSync(graphPath)).toBe(true);
  });

  it("falls back to the next free port when the requested port is busy", async () => {
    const repoDir = createExpressFixture();
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()));
    const address = blocker.address();
    const busyPort = typeof address === "object" && address ? address.port : 0;

    try {
      const server = await startServer({ cwd: repoDir, port: busyPort, open: false });
      runningServers.push(server);
      expect(server.port).toBeGreaterThan(busyPort);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it("returns 404 for missing static asset extensions, JSON 500 on malformed /api/* errors, and closes keep-alive connections cleanly", async () => {
    const repoDir = createExpressFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    for (const missingAsset of ["/assets/missing.js", "/styles/missing.css", "/logo.svg"]) {
      const res = await fetch(`${server.url}${missingAsset}`);
      expect(res.status).toBe(404);
    }

    // Malformed absolute-form /api/* request triggers URL parse error -> JSON 500.
    const raw500 = await new Promise<string>((resolve, reject) => {
      const socket = connect(server.port, "127.0.0.1", () => {
        socket.write(
          "GET http://[invalid]/api/overview HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
        );
      });
      let data = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        data += chunk;
      });
      socket.on("end", () => resolve(data));
      socket.on("error", reject);
    });
    expect(raw500).toContain("HTTP/1.1 500");
    expect(raw500).toContain("application/json");
    const [, body500 = ""] = raw500.split("\r\n\r\n");
    expect(() => JSON.parse(body500) as { error: string }).not.toThrow();

    // Open an idle HTTP/1.1 keep-alive socket and verify server.close() resolves promptly.
    const keepAliveSocket = connect(server.port, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      keepAliveSocket.once("connect", () => {
        keepAliveSocket.write(
          "GET /api/entries HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n",
        );
      });
      keepAliveSocket.once("data", () => resolve());
      keepAliveSocket.once("error", reject);
    });

    const closePromise = server.close();
    const race = await Promise.race([
      closePromise.then(() => "closed"),
      new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 500)),
    ]);
    keepAliveSocket.destroy();
    expect(race).toBe("closed");
  });

  it("exposes empty summaries and missing freshness when .flumemap/summaries.json is absent or corrupt", async () => {
    const repoDir = createExpressFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    await server.close();

    const overviewMissing = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(overviewMissing);
    const missingBody = (await fetch(`${overviewMissing.url}/api/overview`).then((r) =>
      r.json(),
    )) as {
      summaries: { version: number; entries: Record<string, unknown> };
      summaryFreshness: Record<string, string>;
    };
    expect(missingBody.summaries).toEqual({ version: 1, entries: {} });
    expect(missingBody.summaryFreshness["file:src/lib/greet.ts"]).toBe("missing");
    expect(missingBody.summaryFreshness["fn:src/lib/greet.ts#buildGreeting"]).toBe("missing");
    await overviewMissing.close();
    runningServers.pop();

    const summariesPath = join(repoDir, ".flumemap", "summaries.json");
    writeFileSync(summariesPath, "{ not valid json", "utf8");

    const serverCorrupt = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(serverCorrupt);
    const corruptBody = (await fetch(`${serverCorrupt.url}/api/overview`).then((r) =>
      r.json(),
    )) as {
      summaries: { version: number; entries: Record<string, unknown> };
      summaryFreshness: Record<string, string>;
    };
    expect(corruptBody.summaries).toEqual({ version: 1, entries: {} });
    expect(corruptBody.summaryFreshness["file:src/lib/greet.ts"]).toBe("missing");
  });

  it("loads .flumemap/summaries.json and reports fresh, stale, and missing status on /api/overview", async () => {
    const repoDir = createExpressFixture();
    const initial = await startServer({ cwd: repoDir, port: 0, open: false });
    await initial.close();

    const graph = JSON.parse(
      readFileSync(join(repoDir, ".flumemap", "graph.json"), "utf8"),
    ) as { nodes: Array<{ id: string; kind: string; hash?: string }> };
    const greetFile = graph.nodes.find((n) => n.id === "file:src/lib/greet.ts")!;
    const greetFn = graph.nodes.find((n) => n.id === "fn:src/lib/greet.ts#buildGreeting")!;
    expect(greetFile.hash).toBeTruthy();
    expect(greetFn.hash).toBeTruthy();

    writeFileSync(
      join(repoDir, ".flumemap", "summaries.json"),
      JSON.stringify(
        {
          version: 1,
          entries: {
            "file:src/lib/greet.ts": {
              hash: greetFile.hash,
              text: "Provides a small greeting helper.",
              source: "llm",
            },
            "fn:src/lib/greet.ts#buildGreeting": {
              hash: "outdated-hash",
              text: "Old cached greeting explanation.",
              source: "agent",
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);
    const body = (await fetch(`${server.url}/api/overview`).then((r) => r.json())) as {
      summaries: { version: number; entries: Record<string, { text: string; hash: string }> };
      summaryFreshness: Record<string, string>;
    };

    expect(body.summaries.version).toBe(1);
    expect(body.summaries.entries["file:src/lib/greet.ts"]?.text).toBe(
      "Provides a small greeting helper.",
    );
    expect(body.summaryFreshness["file:src/lib/greet.ts"]).toBe("fresh");
    expect(body.summaryFreshness["fn:src/lib/greet.ts#buildGreeting"]).toBe("stale");
    expect(body.summaryFreshness["file:src/routes/health.ts"]).toBe("missing");
  });

  it("returns an empty v1 FocusStore from GET /api/focus when .flumemap/focus.json is missing", async () => {
    const repoDir = createExpressFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    const res = await fetch(`${server.url}/api/focus`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({
      version: 1,
      active: null,
      history: [],
      maxHistory: 20,
    });
  });

  it("supports push, clear, restore, and setMaxHistory actions on POST /api/focus and persists to .flumemap/focus.json", async () => {
    const repoDir = createExpressFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    const postFocus = (payload: unknown) =>
      fetch(`${server.url}/api/focus`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });

    const entry1 = {
      id: "focus-1",
      items: [{ id: "file:src/lib/greet.ts", tone: "info" }],
      label: "Greet helper",
      source: "ui",
      createdAt: "2026-12-28T07:00:00.000Z",
    };
    const entry2 = {
      id: "focus-2",
      items: [{ id: "fn:src/lib/greet.ts#buildGreeting", tone: "warn" }],
      note: "Check signature",
      entryPointId: "entry:http:GET /health",
      view: "flow",
      source: "cli",
      createdAt: "2026-12-28T07:01:00.000Z",
    };

    const push1 = await postFocus({ action: "push", entry: entry1 });
    expect(push1.status).toBe(200);
    expect(await push1.json()).toEqual({
      version: 1,
      active: entry1,
      history: [],
      maxHistory: 20,
    });

    const push2 = await postFocus({ action: "push", entry: entry2 });
    expect(push2.status).toBe(200);
    expect(await push2.json()).toEqual({
      version: 1,
      active: entry2,
      history: [entry1],
      maxHistory: 20,
    });

    const focusPath = join(repoDir, ".flumemap", "focus.json");
    expect(existsSync(focusPath)).toBe(true);
    expect(JSON.parse(readFileSync(focusPath, "utf8"))).toEqual({
      version: 1,
      active: entry2,
      history: [entry1],
      maxHistory: 20,
    });

    const clearRes = await postFocus({ action: "clear" });
    expect(clearRes.status).toBe(200);
    expect(await clearRes.json()).toEqual({
      version: 1,
      active: null,
      history: [entry2, entry1],
      maxHistory: 20,
    });

    const restoreRes = await postFocus({ action: "restore", entryId: "focus-1" });
    expect(restoreRes.status).toBe(200);
    expect(await restoreRes.json()).toEqual({
      version: 1,
      active: entry1,
      history: [entry2],
      maxHistory: 20,
    });

    // Push two more so history has 2 entries, then lower maxHistory to 1.
    await postFocus({ action: "push", entry: entry2 });
    const entry3 = {
      id: "focus-3",
      items: [{ id: "file:src/routes/health.ts", tone: "danger" }],
      source: "exec",
      createdAt: "2026-12-28T07:02:00.000Z",
    };
    await postFocus({ action: "push", entry: entry3 });

    const maxRes = await postFocus({ action: "setMaxHistory", maxHistory: 1 });
    expect(maxRes.status).toBe(200);
    const maxBody = await maxRes.json();
    expect(maxBody).toEqual({
      version: 1,
      active: entry3,
      history: [entry2],
      maxHistory: 1,
    });

    const getAfter = await fetch(`${server.url}/api/focus`);
    expect(getAfter.status).toBe(200);
    expect(await getAfter.json()).toEqual(maxBody);
  });

  it("rejects invalid POST /api/focus payloads with 400 and preserves 405 on read-only endpoints", async () => {
    const repoDir = createExpressFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    const invalidCases: Array<{ label: string; rawBody: string; match: RegExp }> = [
      { label: "malformed JSON", rawBody: "{ broken", match: /invalid json/i },
      { label: "non-object JSON", rawBody: "[]", match: /json object/i },
      { label: "unknown action", rawBody: JSON.stringify({ action: "nope" }), match: /invalid focus action/i },
      {
        label: "invalid push entry",
        rawBody: JSON.stringify({ action: "push", entry: { id: "bad", items: [] } }),
        match: /invalid focus entry/i,
      },
      {
        label: "invalid restore entryId",
        rawBody: JSON.stringify({ action: "restore", entryId: "" }),
        match: /entryId/i,
      },
      {
        label: "invalid setMaxHistory",
        rawBody: JSON.stringify({ action: "setMaxHistory", maxHistory: 0 }),
        match: /maxHistory/i,
      },
    ];

    for (const tc of invalidCases) {
      const res = await fetch(`${server.url}/api/focus`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: tc.rawBody,
      });
      expect(res.status, tc.label).toBe(400);
      const body = (await res.json()) as { error: string };
      expect(body.error, tc.label).toMatch(tc.match);
    }

    for (const path of ["/api/overview", "/api/entries", "/api/flow"]) {
      const res = await fetch(`${server.url}${path}`, { method: "POST" });
      expect(res.status, path).toBe(405);
      expect(await res.json()).toEqual({ error: "Method not allowed" });
    }

    const deleteFocus = await fetch(`${server.url}/api/focus`, { method: "DELETE" });
    expect(deleteFocus.status).toBe(405);
    expect(await deleteFocus.json()).toEqual({ error: "Method not allowed" });
  });

  it("handles corrupt focus.json, unknown restore entryId, oversized bodies, and concurrent POST /api/focus writes", async () => {
    const repoDir = createExpressFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    const focusPath = join(repoDir, ".flumemap", "focus.json");
    writeFileSync(focusPath, "{ corrupt", "utf8");
    const corruptGet = await fetch(`${server.url}/api/focus`);
    expect(corruptGet.status).toBe(200);
    expect(await corruptGet.json()).toEqual({
      version: 1,
      active: null,
      history: [],
      maxHistory: 20,
    });

    const restoreUnknown = await fetch(`${server.url}/api/focus`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "restore", entryId: "does-not-exist" }),
    });
    expect(restoreUnknown.status).toBe(200);
    expect(await restoreUnknown.json()).toEqual({
      version: 1,
      active: null,
      history: [],
      maxHistory: 20,
    });

    const oversized = await fetch(`${server.url}/api/focus`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "push", pad: "x".repeat(1024 * 1024 + 16) }),
    });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual({ error: "Request body exceeds 1 MiB limit" });

    const entryA = {
      id: "concurrent-a",
      items: [{ id: "file:src/lib/greet.ts", tone: "info" }],
      source: "ui",
      createdAt: "2026-12-28T07:05:00.000Z",
    };
    const entryB = {
      id: "concurrent-b",
      items: [{ id: "file:src/routes/health.ts", tone: "warn" }],
      source: "cli",
      createdAt: "2026-12-28T07:05:01.000Z",
    };
    const [resA, resB] = await Promise.all([
      fetch(`${server.url}/api/focus`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "push", entry: entryA }),
      }),
      fetch(`${server.url}/api/focus`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "push", entry: entryB }),
      }),
    ]);
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    const finalStore = (await fetch(`${server.url}/api/focus`).then((r) => r.json())) as {
      active: { id: string } | null;
      history: Array<{ id: string }>;
    };
    const allIds = [finalStore.active?.id, ...finalStore.history.map((e) => e.id)].sort();
    expect(allIds).toEqual(["concurrent-a", "concurrent-b"]);
  });
});
