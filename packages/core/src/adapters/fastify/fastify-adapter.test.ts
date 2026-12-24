import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildGraph,
  type EntryPointNode,
  type FileNode,
} from "../../index.js";

const tempDirs: string[] = [];

function createFixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-fastify-"));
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

function entryLabels(graph: Awaited<ReturnType<typeof buildGraph>>): string[] {
  return graph.nodes
    .filter((n): n is EntryPointNode => n.kind === "entry_point")
    .map((n) => n.label ?? "")
    .sort();
}

function entryIds(graph: Awaited<ReturnType<typeof buildGraph>>): string[] {
  return graph.nodes
    .filter((n): n is EntryPointNode => n.kind === "entry_point")
    .map((n) => n.id)
    .sort();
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

function fileRole(
  graph: Awaited<ReturnType<typeof buildGraph>>,
  relPath: string,
): string | undefined {
  return graph.nodes.find(
    (n): n is FileNode => n.kind === "file" && n.id === `file:${relPath}`,
  )?.role;
}

function assertNoEntryCollisions(
  graph: Awaited<ReturnType<typeof buildGraph>>,
): void {
  const rootHandlers = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (
      edge.kind !== "handles" ||
      (edge.order ?? 0) !== 0 ||
      !edge.from.startsWith("entry:http:")
    ) {
      continue;
    }
    const list = rootHandlers.get(edge.from) ?? [];
    list.push(edge.to);
    rootHandlers.set(edge.from, list);
  }
  const collisions = [...rootHandlers.entries()].filter(
    ([, targets]) => targets.length > 1,
  );
  expect(collisions).toEqual([]);
}

describe("Fastify adapter", () => {
  it("extracts shorthand methods with direct, 3rd-arg, and 2nd-arg opts.handler", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "src/server.ts": `
        import Fastify from "fastify";
        const app = Fastify({ logger: true });

        function handleGet() { return "ok"; }
        function handlePost() { return "created"; }
        function handlePut() { return "updated"; }
        function handlePatch() { return "patched"; }
        function handleDelete() { return "deleted"; }
        function handleHead() { return null; }
        function handleOptions() { return null; }
        function handleAll() { return "all"; }

        app.get("/a", handleGet);
        app.post("/b", { schema: {} }, handlePost);
        app.put("/c", { schema: {}, handler: handlePut });
        app.patch("/d", { handler: handlePatch });
        app.delete("/e", handleDelete);
        app.head("/f", handleHead);
        app.options("/g", handleOptions);
        app.all("/h", handleAll);
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.metadata.frameworks).toEqual(["fastify"]);
    expect(entryLabels(graph)).toEqual([
      "ALL /h",
      "DELETE /e",
      "GET /a",
      "HEAD /f",
      "OPTIONS /g",
      "PATCH /d",
      "POST /b",
      "PUT /c",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:GET /a")).toEqual([
      "fn:src/server.ts#handleGet",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:POST /b")).toEqual([
      "fn:src/server.ts#handlePost",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:PUT /c")).toEqual([
      "fn:src/server.ts#handlePut",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:PATCH /d")).toEqual([
      "fn:src/server.ts#handlePatch",
    ]);
    expect(fileRole(graph, "src/server.ts")).toBe("api_endpoint");
  });

  it("extracts fastify.route({ method, url, handler }) for string and string[] methods", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "src/server.ts": `
        import fastify from "fastify";
        const server = fastify();

        function singleHandler() { return "single"; }
        function multiHandler() { return "multi"; }

        server.route({
          method: "GET",
          url: "/single",
          handler: singleHandler,
        });

        server.route({
          method: ["POST", "PUT"],
          url: "/multi",
          handler: multiHandler,
        });
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(entryLabels(graph)).toEqual([
      "GET /single",
      "POST /multi",
      "PUT /multi",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:GET /single")).toEqual([
      "fn:src/server.ts#singleHandler",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:POST /multi")).toEqual([
      "fn:src/server.ts#multiHandler",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:PUT /multi")).toEqual([
      "fn:src/server.ts#multiHandler",
    ]);
  });

  it("extracts fastify.route({ method, path, handler }) identically to url", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "src/server.ts": `
        import fastify from "fastify";
        const app = fastify();

        function listItems() { return []; }

        app.route({
          method: "GET",
          path: "/items",
          handler: listItems,
        });
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(entryIds(graph)).toEqual(["entry:http:GET /items"]);
    expect(entryLabels(graph)).toEqual(["GET /items"]);
    expect(handlesTargetsFor(graph, "entry:http:GET /items")).toEqual([
      "fn:src/server.ts#listItems",
    ]);
  });

  it("tracks withTypeProvider aliases and typed FastifyInstance parameters", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "src/typed.ts": `
        import fastify, { type FastifyInstance } from "fastify";
        const app = fastify().withTypeProvider<{}>();
        const alias = app.withTypeProvider<{}>();

        function listHealth() { return { ok: true }; }
        function listMetrics() { return {}; }
        function listInfo() { return {}; }

        app.get("/health", listHealth);
        alias.get("/metrics", listMetrics);

        export async function infoPlugin(instance: FastifyInstance) {
          const typed = instance.withTypeProvider<{}>();
          typed.get("/info", listInfo);
        }
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(entryLabels(graph)).toEqual([
      "GET /health",
      "GET /info",
      "GET /metrics",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:GET /health")).toEqual([
      "fn:src/typed.ts#listHealth",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:GET /metrics")).toEqual([
      "fn:src/typed.ts#listMetrics",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:GET /info")).toEqual([
      "fn:src/typed.ts#listInfo",
    ]);
  });

  it("propagates prefixes across local, cross-file, and dynamic import() register() calls with slash normalization", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "src/plugins/items.ts": `
        function listItems() { return []; }
        function createItem() { return {}; }

        export default async function itemsPlugin(instance: any) {
          instance.get("/", listItems);
          instance.post("/create", createItem);
        }
      `,
      "src/plugins/admin.ts": `
        function getStats() { return {}; }

        export default async function adminPlugin(srv: any) {
          srv.get("/stats", getStats);
        }
      `,
      "src/server.ts": `
        import fastify from "fastify";
        import itemsPlugin from "./plugins/items.js";

        const app = fastify();

        async function localHealth(customName: any) {
          customName.get("/health", function check() { return true; });
        }

        app.register(localHealth, { prefix: "/api/" });
        app.register(itemsPlugin, { prefix: "/v1/items" });
        app.register(itemsPlugin, { prefix: "/v2/items/" });
        app.register(import("./plugins/admin.js"), { prefix: "/admin/" });
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(entryLabels(graph)).toEqual([
      "GET /admin/stats",
      "GET /api/health",
      "GET /v1/items",
      "GET /v2/items",
      "POST /v1/items/create",
      "POST /v2/items/create",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:GET /v1/items")).toEqual([
      "fn:src/plugins/items.ts#listItems",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:GET /v2/items")).toEqual([
      "fn:src/plugins/items.ts#listItems",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:GET /admin/stats")).toEqual([
      "fn:src/plugins/admin.ts#getStats",
    ]);
  });

  it("unwraps fp(...) to inspect its body and nested register() without applying caller prefix to fp plugin itself", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        dependencies: { fastify: "^5.0.0", "fastify-plugin": "^5.0.0" },
      }),
      "src/plugins/nested.ts": `
        function getNested() { return "nested"; }
        export default async function nestedRoutes(f: any) {
          f.get("/data", getNested);
        }
      `,
      "src/plugins/shared.ts": `
        import fp from "fastify-plugin";
        import nestedRoutes from "./nested.js";

        function getRoot() { return "root"; }

        export default fp(async function sharedPlugin(srv: any) {
          srv.get("/global", getRoot);
          srv.register(nestedRoutes, { prefix: "/nested" });
        });
      `,
      "src/plugins/setup.ts": `
        import fp from "fastify-plugin";
        export default fp(async function setupOnly(srv: any) {
          srv.decorate("version", "1.0");
        });
      `,
      "src/server.ts": `
        import fastify from "fastify";
        import sharedPlugin from "./plugins/shared.js";
        import setupPlugin from "./plugins/setup.js";

        const app = fastify();
        app.register(sharedPlugin, { prefix: "/ignored" });
        app.register(setupPlugin, { prefix: "/also-ignored" });
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(entryLabels(graph)).toEqual(["GET /global", "GET /nested/data"]);
    expect(handlesTargetsFor(graph, "entry:http:GET /global")).toEqual([
      "fn:src/plugins/shared.ts#getRoot",
    ]);
    expect(handlesTargetsFor(graph, "entry:http:GET /nested/data")).toEqual([
      "fn:src/plugins/nested.ts#getNested",
    ]);
    expect(fileRole(graph, "src/plugins/shared.ts")).toBe("api_endpoint");
    expect(fileRole(graph, "src/plugins/setup.ts")).toBe("plugin");
  });

  it("records dynamic/non-literal URLs and prefixes as unresolved route references", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "src/server.ts": `
        import fastify from "fastify";
        const app = fastify();
        const dynamicPath = "/dyn";
        const dynamicPrefix = "/pre";

        function handler() { return "ok"; }
        async function sub(f: any) { f.get("/x", handler); }

        app.get(dynamicPath, handler);
        app.route({ method: "GET", url: dynamicPath, handler });
        app.register(sub, { prefix: dynamicPrefix });
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const dynamicRoutes = (graph.unresolved ?? []).filter(
      (u) => u.kind === "route" && u.reason === "dynamic",
    );
    expect(dynamicRoutes).toHaveLength(3);
  });

  it("resolves barrel re-exported Fastify plugins and records unresolvable register() targets", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        dependencies: { fastify: "^5.0.0", "fastify-plugin": "^5.0.0" },
      }),
      "src/plugins/impl.ts": `
        function ping() { return "pong"; }
        export default async function implPlugin(f: any) {
          f.get("/ping", ping);
        }
      `,
      "src/plugins/index.ts": `
        export { default } from "./impl.js";
      `,
      "src/plugins/fp-shared.ts": `
        import fp from "fastify-plugin";
        function shared() { return "ok"; }
        export default fp(async function fpShared(f: any) {
          f.get("/shared", shared);
        });
      `,
      "src/server.ts": `
        import fastify from "fastify";
        import fpShared from "./plugins/fp-shared.js";
        import unknownPlugin from "./plugins/missing.js";

        const app = fastify();
        const dynamicPrefix = "/dyn";

        app.register(import("./plugins/index.js"), { prefix: "/barrel" });
        app.register(fpShared, { prefix: dynamicPrefix });
        app.register(unknownPlugin, { prefix: "/broken" });
        app.register(import(dynamicPrefix), { prefix: "/dyn-import" });
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(entryLabels(graph)).toEqual(["GET /barrel/ping", "GET /shared"]);
    const routeUnresolved = (graph.unresolved ?? []).filter(
      (u) => u.kind === "route",
    );
    expect(routeUnresolved.map((u) => u.reason).sort()).toEqual([
      "dynamic",
      "unresolvable",
    ]);
  });

  it("supports a multi-workspace next + fastify monorepo with prefixed EntryPointIds and end-to-end flows", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        private: true,
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "@repo/web",
        dependencies: { next: "^15.0.0" },
      }),
      "apps/web/app/settings/page.tsx": `
        export default function SettingsPage() {
          return "settings";
        }
      `,
      "apps/api/package.json": JSON.stringify({
        name: "@repo/api",
        dependencies: { fastify: "^5.0.0" },
      }),
      "apps/api/src/repo.ts": `
        export function queryHealth() {
          return { db: "ok" };
        }
      `,
      "apps/api/src/server.ts": `
        import fastify from "fastify";
        import { queryHealth } from "./repo.js";

        const app = fastify();
        function getHealth() {
          return queryHealth();
        }
        app.get("/health", getHealth);
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });

    expect(graph.metadata.frameworks).toEqual(["fastify", "next"]);
    expect(entryIds(graph)).toEqual([
      "entry:http:apps/api:GET /health",
      "entry:page:apps/web:/settings",
    ]);
    expect(
      handlesTargetsFor(graph, "entry:http:apps/api:GET /health"),
    ).toEqual(["fn:apps/api/src/server.ts#getHealth"]);
    expect(
      handlesTargetsFor(graph, "entry:page:apps/web:/settings"),
    ).toEqual(["fn:apps/web/app/settings/page.tsx#SettingsPage"]);
    expect(
      graph.edges.some(
        (e) =>
          e.kind === "calls" &&
          e.from === "fn:apps/api/src/server.ts#getHealth" &&
          e.to === "fn:apps/api/src/repo.ts#queryHealth",
      ),
    ).toBe(true);
  });

  it("resolves member-expression register() calls via namespace imports and export * as barrels", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        dependencies: { fastify: "^5.0.0", "fastify-plugin": "^5.0.0" },
      }),
      "src/http/plugins/ctx.ts": `
        import fp from "fastify-plugin";
        export const requestCtx = fp(async (instance) => {
          instance.get("/ctx-ping", () => "pong");
        });
      `,
      "src/http/plugins/index.ts": `
        export * from "./ctx.js";
      `,
      "src/http/routes/cdn/index.ts": `
        import type { FastifyInstance } from "fastify";
        function purgeBucket() { return "purged"; }
        export default async function cdnRoutes(fastify: FastifyInstance) {
          fastify.delete("/:bucketName", purgeBucket);
        }
      `,
      "src/http/routes/object/index.ts": `
        import type { FastifyInstance } from "fastify";
        function deleteObjects() { return "deleted"; }
        export default async function objectRoutes(fastify: FastifyInstance) {
          fastify.delete("/:bucketName", deleteObjects);
        }
      `,
      "src/http/routes/index.ts": `
        export { default as cdn } from "./cdn/index.js";
        export { default as object } from "./object/index.js";
      `,
      "src/http/index.ts": `
        export * as plugins from "./plugins/index.js";
        export * as routes from "./routes/index.js";
      `,
      "src/app.ts": `
        import fastify from "fastify";
        import { plugins, routes } from "./http/index.js";
        import * as directRoutes from "./http/routes/index.js";

        const app = fastify();
        app.register(plugins.requestCtx, { prefix: "ignored" });
        app.register(routes.cdn, { prefix: "cdn" });
        app.register(directRoutes.object, { prefix: "object" });
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });

    expect(entryIds(graph)).toEqual([
      "entry:http:DELETE /cdn/:bucketName",
      "entry:http:DELETE /object/:bucketName",
      "entry:http:GET /ctx-ping",
    ]);
    expect(
      handlesTargetsFor(graph, "entry:http:DELETE /cdn/:bucketName"),
    ).toEqual(["fn:src/http/routes/cdn/index.ts#purgeBucket"]);
    expect(
      handlesTargetsFor(graph, "entry:http:DELETE /object/:bucketName"),
    ).toEqual(["fn:src/http/routes/object/index.ts#deleteObjects"]);
    expect((graph.unresolved ?? []).filter((u) => u.kind === "route")).toEqual([]);
    assertNoEntryCollisions(graph);
  });

  it("disambiguates colliding routes defined on separate Fastify server files", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "src/app.ts": `
        import fastify from "fastify";
        const app = fastify();
        function publicStatus() { return "ok"; }
        function uniqueRoute() { return "unique"; }
        app.get("/status", publicStatus);
        app.get("/unique", uniqueRoute);
      `,
      "src/admin-app.ts": `
        import fastify from "fastify";
        const app = fastify();
        function adminStatus() { return "ok"; }
        app.get("/status", adminStatus);
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });

    expect(entryIds(graph)).toEqual([
      "entry:http:GET /unique",
      "entry:http:src/admin-app.ts:GET /status",
      "entry:http:src/app.ts:GET /status",
    ]);
    expect(
      handlesTargetsFor(graph, "entry:http:src/app.ts:GET /status"),
    ).toEqual(["fn:src/app.ts#publicStatus"]);
    expect(
      handlesTargetsFor(graph, "entry:http:src/admin-app.ts:GET /status"),
    ).toEqual(["fn:src/admin-app.ts#adminStatus"]);
    assertNoEntryCollisions(graph);
  });

  it("emits ordered handles edges for shorthand route hooks (preHooks -> handler -> postHooks)", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "src/server.ts": `
        import fastify from "fastify";
        const app = fastify();
        function authHook() {}
        function validateA() {}
        function validateB() {}
        function getUser() { return {}; }
        function addHeaders() {}

        app.get(
          "/users",
          {
            onRequest: authHook,
            preHandler: [validateA, validateB],
            onSend: addHeaders,
          },
          getUser,
        );
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(handlesTargetsFor(graph, "entry:http:GET /users")).toEqual([
      "fn:src/server.ts#authHook",
      "fn:src/server.ts#validateA",
      "fn:src/server.ts#validateB",
      "fn:src/server.ts#getUser",
      "fn:src/server.ts#addHeaders",
    ]);
  });

  it("emits ordered handles edges for .route() hooks and handler", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({ dependencies: { fastify: "^5.0.0" } }),
      "src/server.ts": `
        import fastify from "fastify";
        const app = fastify();
        function requireRole() {}
        function updateItem() { return {}; }

        app.route({
          method: "POST",
          path: "/items",
          preHandler: requireRole,
          handler: updateItem,
        });
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(handlesTargetsFor(graph, "entry:http:POST /items")).toEqual([
      "fn:src/server.ts#requireRole",
      "fn:src/server.ts#updateItem",
    ]);
  });

  it("records unresolved external route hooks without dropping the resolved handler", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        dependencies: { fastify: "^5.0.0", "some-auth-pkg": "^1.0.0" },
      }),
      "node_modules/some-auth-pkg/package.json": JSON.stringify({
        name: "some-auth-pkg",
        main: "index.js",
      }),
      "node_modules/some-auth-pkg/index.js": `export function externalAuth() {}`,
      "src/server.ts": `
        import fastify from "fastify";
        import { externalAuth } from "some-auth-pkg";
        const app = fastify();
        function getSecret() { return "secret"; }

        app.get("/secret", { onRequest: externalAuth }, getSecret);
      `,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(handlesTargetsFor(graph, "entry:http:GET /secret")).toEqual([
      "fn:src/server.ts#getSecret",
    ]);
    const routeUnresolved = (graph.unresolved ?? []).filter(
      (u) => u.kind === "route",
    );
    expect(routeUnresolved).toHaveLength(1);
    expect(routeUnresolved[0]?.reason).toBe("external");
    expect(routeUnresolved[0]?.codeSnippet).toContain("[externalAuth]");
  });
});
