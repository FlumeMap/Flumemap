import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph, type EntryPointNode } from "../../index.js";

const tempDirs: string[] = [];

function createFixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-fastify-adv-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(dir, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function entryPoints(graph: Awaited<ReturnType<typeof buildGraph>>): EntryPointNode[] {
  return graph.nodes
    .filter((n): n is EntryPointNode => n.kind === "entry_point")
    .sort((a, b) => a.id.localeCompare(b.id));
}

function handlesTargetsFor(
  graph: Awaited<ReturnType<typeof buildGraph>>,
  entryId: string,
): string[] {
  return graph.edges
    .filter((e) => e.kind === "handles" && e.from === entryId)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((e) => e.to);
}

describe("Fastify adapter lifecycle hooks & handlers", () => {
  it("emits entry points and handles edges for addHook, setErrorHandler, and setNotFoundHandler", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "src/hooks.ts": `
        export function onReqHook() {}
        export function customNotFound() {}
      `,
      "src/server.ts": `
        import Fastify from "fastify";
        import { onReqHook, customNotFound } from "./hooks";
        const app = Fastify();
        function handleErr() {}
        app.addHook("onRequest", onReqHook);
        app.setErrorHandler(handleErr);
        app.setNotFoundHandler({ preHandler: onReqHook }, customNotFound);
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const entries = entryPoints(graph);

    const hookEntry = entries.find((e) => e.id.startsWith("entry:hook:src/server.ts#onRequest:"));
    const errEntry = entries.find((e) => e.id.startsWith("entry:error_handler:src/server.ts:"));
    const nfEntry = entries.find((e) => e.id.startsWith("entry:not_found:src/server.ts:"));

    expect(hookEntry?.label).toBe("HOOK onRequest");
    expect(errEntry?.label).toBe("ERROR_HANDLER src/server.ts");
    expect(nfEntry?.label).toBe("NOT_FOUND_HANDLER src/server.ts");

    expect(handlesTargetsFor(graph, hookEntry!.id)).toEqual(["fn:src/hooks.ts#onReqHook"]);
    expect(handlesTargetsFor(graph, errEntry!.id)).toEqual(["fn:src/server.ts#handleErr"]);
    expect(handlesTargetsFor(graph, nfEntry!.id)).toEqual(["fn:src/hooks.ts#customNotFound"]);
  });

  it("records unresolved entries for external or missing lifecycle handlers", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "node_modules/some-ext-plugin/package.json": JSON.stringify({
        name: "some-ext-plugin",
        type: "module",
        main: "index.js",
      }),
      "node_modules/some-ext-plugin/index.js": `export function externalHook() {}`,
      "src/server.ts": `
        import Fastify from "fastify";
        import { externalHook } from "some-ext-plugin";
        const app = Fastify();
        app.addHook("preHandler", externalHook);
        app.setErrorHandler(missingHandler);
        app.setNotFoundHandler(externalHook);
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const entries = entryPoints(graph);
    expect(entries.some((e) => e.label === "HOOK preHandler")).toBe(true);
    expect(entries.some((e) => e.label === "ERROR_HANDLER src/server.ts")).toBe(true);
    expect(entries.some((e) => e.label === "NOT_FOUND_HANDLER src/server.ts")).toBe(true);

    const routeUnresolved = (graph.unresolved ?? []).filter((u) => u.kind === "route");
    expect(routeUnresolved.some((u) => u.reason === "external" && u.codeSnippet.includes("externalHook"))).toBe(true);
    expect(routeUnresolved.some((u) => u.reason === "unresolvable" && u.codeSnippet.includes("missingHandler"))).toBe(true);
  });
});

describe("Fastify adapter @fastify/autoload", () => {
  it("loads default-exported plugins and appends subdir prefixes by default", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        dependencies: { fastify: "^5.0.0", "@fastify/autoload": "^6.0.0" },
      }),
      "src/server.ts": `
        import path from "node:path";
        import Fastify from "fastify";
        import AutoLoad from "@fastify/autoload";
        const app = Fastify();
        app.register(AutoLoad, { dir: path.join(__dirname, "routes") });
      `,
      "src/routes/users/index.ts": `
        function listUsers() { return []; }
        export default async function usersPlugin(fastify) {
          fastify.get("/list", listUsers);
        }
      `,
      "src/routes/health.ts": `
        function checkHealth() { return { ok: true }; }
        export default async function healthPlugin(app) {
          app.get("/health", checkHealth);
        }
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const labels = entryPoints(graph).map((e) => e.label);
    expect(labels).toContain("GET /health");
    expect(labels).toContain("GET /users/list");
  });

  it("supports explicit options.prefix with default dirNameRoutePrefix", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        dependencies: { fastify: "^5.0.0", "@fastify/autoload": "^6.0.0" },
      }),
      "src/server.ts": `
        import Fastify from "fastify";
        import AutoLoad from "@fastify/autoload";
        const app = Fastify();
        app.register(AutoLoad, { dir: "./routes", options: { prefix: "/api" } });
      `,
      "src/routes/orders/index.ts": `
        function listOrders() { return []; }
        export default async function ordersPlugin(fastify) {
          fastify.get("/", listOrders);
        }
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const labels = entryPoints(graph).map((e) => e.label);
    expect(labels).toContain("GET /api/orders");
  });

  it("respects dirNameRoutePrefix: false with explicit options.prefix and fp() bypass", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        dependencies: {
          fastify: "^5.0.0",
          "fastify-autoload": "^3.0.0",
          "fastify-plugin": "^5.0.0",
        },
      }),
      "src/server.ts": `
        import Fastify from "fastify";
        import AutoLoad from "fastify-autoload";
        const app = Fastify();
        app.register(AutoLoad, { dir: "./routes", dirNameRoutePrefix: false, options: { prefix: "/api" } });
      `,
      "src/routes/billing/invoices.ts": `
        function listInvoices() { return []; }
        export default async function invoicesPlugin(fastify) {
          fastify.get("/invoices", listInvoices);
        }
      `,
      "src/routes/shared/meta.ts": `
        import fp from "fastify-plugin";
        function getMeta() { return {}; }
        export default fp(async function metaPlugin(fastify) {
          fastify.get("/meta", getMeta);
        });
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const labels = entryPoints(graph).map((e) => e.label);
    expect(labels).toContain("GET /api/invoices");
    expect(labels).toContain("GET /meta");
  });

  it("supports import.meta.dirname, new URL(..., import.meta.url), fileURLToPath, and multiline dirNameRoutePrefix: false", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        dependencies: { fastify: "^5.0.0", "@fastify/autoload": "^6.0.0" },
      }),
      "src/server.ts": `
        import path from "node:path";
        import { fileURLToPath } from "node:url";
        import Fastify from "fastify";
        import AutoLoad from "@fastify/autoload";
        const app = Fastify();
        app.register(AutoLoad, {
          dir: path.join(import.meta.dirname, "esm-join"),
          dirNameRoutePrefix: false,
          options: { prefix: "/v1" },
        });
        app.register(AutoLoad, {
          dir: new URL("./esm-url", import.meta.url),
        });
        app.register(AutoLoad, {
          dir: fileURLToPath(new URL("./esm-file-url", import.meta.url)),
        });
      `,
      "src/esm-join/admin/stats.ts": `
        function getStats() { return {}; }
        export default async function statsPlugin(fastify) {
          fastify.get("/stats", getStats);
        }
      `,
      "src/esm-url/ping/index.ts": `
        function ping() { return "pong"; }
        export default async function pingPlugin(fastify) {
          fastify.get("/ping", ping);
        }
      `,
      "src/esm-file-url/status.ts": `
        function status() { return "ok"; }
        export default async function statusPlugin(fastify) {
          fastify.get("/status", status);
        }
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const labels = entryPoints(graph).map((e) => e.label);
    expect(labels).toContain("GET /v1/stats");
    expect(labels).toContain("GET /ping/ping");
    expect(labels).toContain("GET /status");
  });

  it("bypasses route prefix encapsulation for Symbol.for('skip-override') = true only", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "src/shared.ts": `
        function getHealth() { return { ok: true }; }
        export async function unencapsulated(fastify) {
          fastify.get("/health", getHealth);
        }
        unencapsulated[Symbol.for("skip-override")] = true;

        function getScoped() { return { ok: true }; }
        export async function encapsulated(fastify) {
          fastify.get("/scoped", getScoped);
        }
        encapsulated[Symbol.for("skip-override")] = false;
      `,
      "src/server.ts": `
        import Fastify from "fastify";
        import { unencapsulated, encapsulated } from "./shared";
        const app = Fastify();
        app.register(unencapsulated, { prefix: "/api" });
        app.register(encapsulated, { prefix: "/api" });
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const labels = entryPoints(graph).map((e) => e.label);
    expect(labels).toContain("GET /health");
    expect(labels).toContain("GET /api/scoped");
  });
});
