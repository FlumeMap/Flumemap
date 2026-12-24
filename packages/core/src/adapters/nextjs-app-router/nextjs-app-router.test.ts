import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph } from "../../build-graph.js";

const tempDirs: string[] = [];

function createFixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-next-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(dir, relPath);
    mkdirSync(join(absPath, ".."), { recursive: true });
    writeFileSync(absPath, content, "utf8");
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

describe("nextjsAppRouterAdapter", () => {
  it("detects Next.js and emits page Entry Points for app/ and src/app/", async () => {
    const rootApp = createFixture({
      "package.json": JSON.stringify({
        name: "next-app-dir",
        dependencies: { next: "15.0.0" },
      }),
      "app/page.tsx": `export default function HomePage() { return null; }\n`,
      "app/about/page.tsx": `export default function AboutPage() { return null; }\n`,
    });

    const g1 = await buildGraph(rootApp, { useCache: false });
    expect(g1.metadata.frameworks).toEqual(["next"]);
    expect(
      g1.nodes.filter((n) => n.kind === "entry_point").map((n) => ({
        id: n.id,
        label: n.label,
        parentId: n.parentId,
      })),
    ).toEqual([
      {
        id: "entry:page:/",
        label: "PAGE /",
        parentId: "file:app/page.tsx",
      },
      {
        id: "entry:page:/about",
        label: "PAGE /about",
        parentId: "file:app/about/page.tsx",
      },
    ]);
    expect(
      g1.edges.filter((e) => e.kind === "handles"),
    ).toEqual([
      {
        kind: "handles",
        from: "entry:page:/",
        to: "fn:app/page.tsx#HomePage",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:page:/about",
        to: "fn:app/about/page.tsx#AboutPage",
        order: 0,
      },
    ]);

    const srcApp = createFixture({
      "package.json": JSON.stringify({
        name: "next-src-app-dir",
        dependencies: { next: "15.0.0" },
      }),
      "src/app/dashboard/page.tsx": `export default function DashboardPage() { return null; }\n`,
    });

    const g2 = await buildGraph(srcApp, { useCache: false });
    expect(g2.metadata.frameworks).toEqual(["next"]);
    expect(
      g2.nodes.filter((n) => n.kind === "entry_point").map((n) => ({
        id: n.id,
        label: n.label,
        parentId: n.parentId,
      })),
    ).toEqual([
      {
        id: "entry:page:/dashboard",
        label: "PAGE /dashboard",
        parentId: "file:src/app/dashboard/page.tsx",
      },
    ]);
  });

  it("strips (group) segments, ignores _-prefixed private folders, and disambiguates @slot parallel routes", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-conventions",
        dependencies: { next: "15.0.0" },
      }),
      "app/page.tsx": `export default function RootPage() { return null; }\n`,
      "app/@analytics/page.tsx": `export default function AnalyticsSlot() { return null; }\n`,
      "app/@modal/(.)photo/[id]/page.tsx": `export default function PhotoModal() { return null; }\n`,
      "app/(marketing)/pricing/page.tsx": `export default function PricingPage() { return null; }\n`,
      "app/(shop)/(checkout)/cart/page.tsx": `export default function CartPage() { return null; }\n`,
      "app/_components/page.tsx": `export default function IgnoredPrivatePage() { return null; }\n`,
      "app/blog/[slug]/_helpers/page.tsx": `export default function IgnoredNestedPrivate() { return null; }\n`,
      "app/blog/[slug]/page.tsx": `export default function BlogPost() { return null; }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const entries = graph.nodes
      .filter((n) => n.kind === "entry_point")
      .map((n) => ({
        id: n.id,
        label: n.label,
        parentId: n.parentId,
      }));

    expect(entries).toEqual([
      {
        id: "entry:page:/",
        label: "PAGE /",
        parentId: "file:app/page.tsx",
      },
      {
        id: "entry:page:/blog/[slug]",
        label: "PAGE /blog/[slug]",
        parentId: "file:app/blog/[slug]/page.tsx",
      },
      {
        id: "entry:page:/cart",
        label: "PAGE /cart",
        parentId: "file:app/(shop)/(checkout)/cart/page.tsx",
      },
      {
        id: "entry:page:/pricing",
        label: "PAGE /pricing",
        parentId: "file:app/(marketing)/pricing/page.tsx",
      },
      {
        id: "entry:page:@analytics:/",
        label: "PAGE / (@analytics)",
        parentId: "file:app/@analytics/page.tsx",
      },
      {
        id: "entry:page:@modal:/(.)photo/[id]",
        label: "PAGE /(.)photo/[id] (@modal)",
        parentId: "file:app/@modal/(.)photo/[id]/page.tsx",
      },
    ]);

    const privateFile = graph.nodes.find(
      (n) => n.id === "file:app/_components/page.tsx",
    );
    expect(privateFile?.kind === "file" ? privateFile.role : undefined).not.toBe(
      "page_route",
    );
  });

  it("emits HTTP Entry Points for route.* handlers including HOF wrappers and re-exports while ignoring segment configs", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-route-handlers",
        dependencies: { next: "15.0.0" },
      }),
      "lib/with-auth.ts": `export function withAuth<T>(fn: T): T { return fn; }\n`,
      "lib/user-handlers.ts": [
        `export function patchUser() { return new Response("patched"); }`,
        `export function deleteUser() { return new Response("deleted"); }`,
        `export function optionsUser() { return new Response(null); }`,
      ].join("\n"),
      "app/api/users/route.ts": [
        `import { withAuth } from "../../../lib/with-auth";`,
        `import { patchUser } from "../../../lib/user-handlers";`,
        `export const dynamic = "force-dynamic";`,
        `export const runtime = "edge";`,
        `export const revalidate = 60;`,
        `export const fetchCache = "force-no-store";`,
        `export async function GET() { return new Response("ok"); }`,
        `export function POST() { return new Response("created"); }`,
        `export const PUT = withAuth(async () => new Response("updated"));`,
        `export const PATCH = withAuth(patchUser);`,
        `export { deleteUser as DELETE, optionsUser as OPTIONS } from "../../../lib/user-handlers";`,
        `export function HEAD() { return new Response(null); }`,
      ].join("\n"),
      "app/api/(v1)/health/route.ts": `export function GET() { return new Response("healthy"); }\n`,
      "app/api/_internal/route.ts": `export function GET() { return new Response("hidden"); }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const entries = graph.nodes
      .filter((n) => n.kind === "entry_point")
      .map((n) => ({
        id: n.id,
        label: n.label,
        parentId: n.parentId,
      }));

    expect(entries).toEqual([
      {
        id: "entry:http:DELETE /api/users",
        label: "DELETE /api/users",
        parentId: "file:app/api/users/route.ts",
      },
      {
        id: "entry:http:GET /api/health",
        label: "GET /api/health",
        parentId: "file:app/api/(v1)/health/route.ts",
      },
      {
        id: "entry:http:GET /api/users",
        label: "GET /api/users",
        parentId: "file:app/api/users/route.ts",
      },
      {
        id: "entry:http:HEAD /api/users",
        label: "HEAD /api/users",
        parentId: "file:app/api/users/route.ts",
      },
      {
        id: "entry:http:OPTIONS /api/users",
        label: "OPTIONS /api/users",
        parentId: "file:app/api/users/route.ts",
      },
      {
        id: "entry:http:PATCH /api/users",
        label: "PATCH /api/users",
        parentId: "file:app/api/users/route.ts",
      },
      {
        id: "entry:http:POST /api/users",
        label: "POST /api/users",
        parentId: "file:app/api/users/route.ts",
      },
      {
        id: "entry:http:PUT /api/users",
        label: "PUT /api/users",
        parentId: "file:app/api/users/route.ts",
      },
    ]);

    const handles = graph.edges
      .filter((e) => e.kind === "handles")
      .map((e) => ({ from: e.from, to: e.to }));

    expect(handles).toEqual([
      {
        from: "entry:http:DELETE /api/users",
        to: "fn:lib/user-handlers.ts#deleteUser",
      },
      {
        from: "entry:http:GET /api/health",
        to: "fn:app/api/(v1)/health/route.ts#GET",
      },
      {
        from: "entry:http:GET /api/users",
        to: "fn:app/api/users/route.ts#GET",
      },
      {
        from: "entry:http:HEAD /api/users",
        to: "fn:app/api/users/route.ts#HEAD",
      },
      {
        from: "entry:http:OPTIONS /api/users",
        to: "fn:lib/user-handlers.ts#optionsUser",
      },
      {
        from: "entry:http:PATCH /api/users",
        to: "fn:lib/user-handlers.ts#patchUser",
      },
      {
        from: "entry:http:POST /api/users",
        to: "fn:app/api/users/route.ts#POST",
      },
      {
        from: "entry:http:PUT /api/users",
        to: "fn:app/api/users/route.ts#PUT",
      },
    ]);

    const routeFile = graph.nodes.find(
      (n) => n.id === "file:app/api/users/route.ts",
    );
    expect(routeFile?.kind === "file" ? routeFile.role : undefined).toBe(
      "api_endpoint",
    );
  });

  it("classifies convention files as regular Files without implicit layout -> page Edges", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-16-conventions",
        dependencies: { next: "16.0.0" },
      }),
      "middleware.ts": `export function middleware() { return null; }\n`,
      "proxy.ts": `export function proxy() { return null; }\n`,
      "app/layout.tsx": `export default function RootLayout() { return null; }\n`,
      "app/loading.tsx": `export default function Loading() { return null; }\n`,
      "app/error.tsx": `export default function ErrorView() { return null; }\n`,
      "app/template.tsx": `export default function Template() { return null; }\n`,
      "app/not-found.tsx": `export default function NotFound() { return null; }\n`,
      "app/page.tsx": `export default function HomePage() { return null; }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });

    const roleOf = (relPath: string): string | undefined => {
      const node = graph.nodes.find((n) => n.id === `file:${relPath}`);
      return node?.kind === "file" ? node.role : undefined;
    };

    expect(roleOf("app/page.tsx")).toBe("page_route");
    expect(roleOf("app/layout.tsx")).toBe("layout");
    expect(roleOf("app/template.tsx")).toBe("layout");
    expect(roleOf("app/loading.tsx")).toBe("loading");
    expect(roleOf("app/error.tsx")).toBe("error");
    expect(roleOf("app/not-found.tsx")).toBe("not_found");
    expect(roleOf("middleware.ts")).toBe("middleware");
    expect(roleOf("proxy.ts")).toBe("middleware");

    expect(graph.nodes.filter((n) => n.kind === "entry_point").map((n) => n.id)).toEqual([
      "entry:middleware:middleware.ts",
      "entry:middleware:proxy.ts",
      "entry:page:/",
    ]);

    expect(
      graph.edges.filter(
        (e) =>
          e.from === "file:app/layout.tsx" && e.to === "file:app/page.tsx",
      ),
    ).toEqual([]);
  });

  it("supports monorepo workspace subdirs (apps/web/app/ and apps/admin/src/app/)", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "mono",
        private: true,
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "web",
        dependencies: { next: "15.0.0" },
      }),
      "apps/web/app/settings/page.tsx": `export default function Settings() { return null; }\n`,
      "apps/admin/package.json": JSON.stringify({
        name: "admin",
        dependencies: { next: "16.0.0" },
      }),
      "apps/admin/src/app/dashboard/page.tsx": `export default function Dashboard() { return null; }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.metadata.frameworks).toEqual(["next"]);
    expect(
      graph.nodes.filter((n) => n.kind === "entry_point").map((n) => n.id),
    ).toEqual([
      "entry:page:apps/admin:/dashboard",
      "entry:page:apps/web:/settings",
    ]);
  });

  it("detects Next.js from App Router files or next.config.* without package.json dependency", async () => {
    const repo = createFixture({
      "next.config.ts": `export default {};\n`,
      "app/page.tsx": `export default function Home() { return null; }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.metadata.frameworks).toEqual(["next"]);
    expect(
      graph.nodes.filter((n) => n.kind === "entry_point").map((n) => n.id),
    ).toEqual(["entry:page:/"]);
  });

  it("records an unresolved route reference when page.tsx default export cannot be resolved", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-unresolved-page",
        dependencies: { next: "15.0.0" },
      }),
      "app/broken/page.tsx": `export { default } from "./missing";\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.unresolved).toContainEqual({
      kind: "route",
      from: "file:app/broken/page.tsx",
      codeSnippet: "export default",
      reason: "unresolvable",
    });
  });

  it("unwraps .bind() call sites back to the target function", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-bind-unwrap",
        dependencies: { next: "15.0.0" },
      }),
      "app/actions.ts": [
        `"use server";`,
        `export async function updateCart(id: string) { return id; }`,
      ].join("\n"),
      "app/cart.tsx": [
        `"use client";`,
        `import { updateCart } from "./actions";`,
        `import * as actions from "./actions";`,
        `const boundModule = updateCart.bind(null, "m1");`,
        `export function CartButton({ id }: { id: string }) {`,
        `  const boundLocal = updateCart.bind(null, id);`,
        `  actions.updateCart.bind(null, id);`,
        `  return boundLocal;`,
        `}`,
        `export async function submitModuleBound() {`,
        `  return boundModule();`,
        `}`,
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const callsToUpdateCart = graph.edges.filter(
      (e) => e.kind === "calls" && e.to === "fn:app/actions.ts#updateCart",
    );
    expect(callsToUpdateCart).toEqual([
      {
        kind: "calls",
        from: "file:app/cart.tsx",
        to: "fn:app/actions.ts#updateCart",
      },
      {
        kind: "calls",
        from: "fn:app/cart.tsx#CartButton",
        to: "fn:app/actions.ts#updateCart",
      },
      {
        kind: "calls",
        from: "fn:app/cart.tsx#submitModuleBound",
        to: "fn:app/actions.ts#updateCart",
      },
    ]);
  });

  it("emits entry:action for file-level 'use server' exported functions only and classifies file as server_action", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-file-server-actions",
        dependencies: { next: "15.0.0" },
      }),
      "lib/with-auth.ts": `export function withAuth<T>(fn: T): T { return fn; }\n`,
      "app/_actions/cart.ts": [
        `"use server";`,
        `import { withAuth } from "../../lib/with-auth";`,
        `export const MAX_ITEMS = 10;`,
        `function validateItem(id: string) { return id.length > 0; }`,
        `export async function addToCart(id: string) {`,
        `  return validateItem(id);`,
        `}`,
        `export const removeFromCart = withAuth(async (id: string) => id);`,
      ].join("\n"),
      "app/cart-client.tsx": [
        `"use client";`,
        `import { addToCart } from "./_actions/cart";`,
        `export function CartClient() {`,
        `  async function onAdd() {`,
        `    await addToCart("sku-1");`,
        `  }`,
        `  return onAdd;`,
        `}`,
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const actionsFile = graph.nodes.find(
      (n) => n.id === "file:app/_actions/cart.ts",
    );
    expect(actionsFile?.kind === "file" ? actionsFile.role : undefined).toBe(
      "server_action",
    );

    const actionEntries = graph.nodes
      .filter((n) => n.kind === "entry_point")
      .filter((n) => n.id.startsWith("entry:action:"))
      .map((n) => ({ id: n.id, label: n.label, parentId: n.parentId }));

    expect(actionEntries).toEqual([
      {
        id: "entry:action:app/_actions/cart.ts#addToCart",
        label: "ACTION addToCart",
        parentId: "file:app/_actions/cart.ts",
      },
      {
        id: "entry:action:app/_actions/cart.ts#removeFromCart",
        label: "ACTION removeFromCart",
        parentId: "file:app/_actions/cart.ts",
      },
    ]);

    expect(
      graph.edges.filter(
        (e) =>
          e.kind === "handles" &&
          e.from.startsWith("entry:action:"),
      ),
    ).toEqual([
      {
        kind: "handles",
        from: "entry:action:app/_actions/cart.ts#addToCart",
        to: "fn:app/_actions/cart.ts#addToCart",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:action:app/_actions/cart.ts#removeFromCart",
        to: "fn:app/_actions/cart.ts#removeFromCart",
        order: 0,
      },
    ]);

    // Client Component importing and calling a Server Action emits both handles and calls Edges.
    expect(
      graph.edges.filter(
        (e) =>
          e.kind === "calls" &&
          e.from === "fn:app/cart-client.tsx#onAdd" &&
          e.to === "fn:app/_actions/cart.ts#addToCart",
      ),
    ).toEqual([
      {
        kind: "calls",
        from: "fn:app/cart-client.tsx#onAdd",
        to: "fn:app/_actions/cart.ts#addToCart",
      },
    ]);
  });

  it("emits entry:action for function-level 'use server' on async named and inline anonymous functions only", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-fn-server-actions",
        dependencies: { next: "15.0.0" },
      }),
      "app/page.tsx": [
        `export default function HomePage() {`,
        `  async function namedAction() {`,
        `    "use server";`,
        `    return "ok";`,
        `  }`,
        `  function syncNotAction() {`,
        `    "use server";`,
        `    return "nope";`,
        `  }`,
        `  async function lateLiteral() {`,
        `    const x = 1;`,
        `    "use server";`,
        `    return x;`,
        `  }`,
        `  const submit = (async () => {`,
        `    "use server";`,
        `    return namedAction();`,
        `  });`,
        `  const list = [async () => {`,
        `    "use server";`,
        `    return "anon";`,
        `  }];`,
        `  return { syncNotAction, lateLiteral, submit, list };`,
        `}`,
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const pageFile = graph.nodes.find((n) => n.id === "file:app/page.tsx");
    expect(pageFile?.kind === "file" ? pageFile.role : undefined).toBe(
      "page_route",
    );

    const actionEntries = graph.nodes
      .filter((n) => n.kind === "entry_point")
      .filter((n) => n.id.startsWith("entry:action:"))
      .map((n) => ({ id: n.id, label: n.label, parentId: n.parentId }));

    expect(actionEntries).toEqual([
      {
        id: "entry:action:app/page.tsx#<anon>@19",
        label: "ACTION <anon>@19",
        parentId: "file:app/page.tsx",
      },
      {
        id: "entry:action:app/page.tsx#namedAction",
        label: "ACTION namedAction",
        parentId: "file:app/page.tsx",
      },
      {
        id: "entry:action:app/page.tsx#submit",
        label: "ACTION submit",
        parentId: "file:app/page.tsx",
      },
    ]);

    const anonHandle = graph.edges.find(
      (e) =>
        e.kind === "handles" &&
        e.from === "entry:action:app/page.tsx#<anon>@19",
    );
    expect(anonHandle?.to).toMatch(/^fn:app\/page\.tsx#anonymous@L19:C/);
  });

  it("emits entry:middleware for src/proxy.ts default export and middleware.ts named export", async () => {
    const proxyRepo = createFixture({
      "package.json": JSON.stringify({
        name: "next-proxy-entry",
        dependencies: { next: "16.0.0" },
      }),
      "src/proxy.ts": `export default function proxy() { return null; }\n`,
    });

    const proxyGraph = await buildGraph(proxyRepo, { useCache: false });
    expect(
      proxyGraph.nodes
        .filter((n) => n.kind === "entry_point")
        .map((n) => ({ id: n.id, kind: n.kind, label: n.label, parentId: n.parentId })),
    ).toEqual([
      {
        id: "entry:middleware:src/proxy.ts",
        kind: "entry_point",
        label: "MIDDLEWARE src/proxy.ts",
        parentId: "file:src/proxy.ts",
      },
    ]);
    expect(proxyGraph.edges.filter((e) => e.kind === "handles")).toEqual([
      {
        kind: "handles",
        from: "entry:middleware:src/proxy.ts",
        to: "fn:src/proxy.ts#proxy",
        order: 0,
      },
    ]);

    const middlewareRepo = createFixture({
      "package.json": JSON.stringify({
        name: "next-middleware-entry",
        dependencies: { next: "15.0.0" },
      }),
      "middleware.ts": `export function middleware() { return null; }\n`,
    });

    const middlewareGraph = await buildGraph(middlewareRepo, { useCache: false });
    expect(
      middlewareGraph.nodes
        .filter((n) => n.kind === "entry_point")
        .map((n) => ({ id: n.id, kind: n.kind, label: n.label, parentId: n.parentId })),
    ).toEqual([
      {
        id: "entry:middleware:middleware.ts",
        kind: "entry_point",
        label: "MIDDLEWARE middleware.ts",
        parentId: "file:middleware.ts",
      },
    ]);
    expect(middlewareGraph.edges.filter((e) => e.kind === "handles")).toEqual([
      {
        kind: "handles",
        from: "entry:middleware:middleware.ts",
        to: "fn:middleware.ts#middleware",
        order: 0,
      },
    ]);
  });

  it("guards against mutual .bind() cycles and unwraps parenthesized/typed .bind() receivers", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-bind-edge-cases",
        dependencies: { next: "15.0.0" },
      }),
      "app/actions.ts": [
        `"use server";`,
        `export async function updateCart(id: string) { return id; }`,
      ].join("\n"),
      "app/edge-cases.tsx": [
        `"use client";`,
        `import { updateCart } from "./actions";`,
        `const a = b.bind(null);`,
        `const b = a.bind(null);`,
        `export function run() {`,
        `  a();`,
        `  (updateCart as typeof updateCart).bind(null, "1");`,
        `}`,
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.edges).toContainEqual({
      kind: "calls",
      from: "fn:app/edge-cases.tsx#run",
      to: "fn:app/actions.ts#updateCart",
    });
  });

  it("anchors middleware/proxy files to workspace root in monorepos", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "mono-middleware",
        private: true,
        workspaces: ["apps/*", "packages/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "web",
        dependencies: { next: "15.0.0" },
      }),
      "apps/web/middleware.ts": `export function middleware() { return null; }\n`,
      "apps/web/lib/middleware.ts": `export function helper() { return null; }\n`,
      "apps/admin/package.json": JSON.stringify({
        name: "admin",
        dependencies: { next: "16.0.0" },
      }),
      "apps/admin/src/proxy.ts": `export default function proxy() { return null; }\n`,
      "packages/utils/package.json": JSON.stringify({
        name: "@mono/utils",
        peerDependencies: { next: "15.0.0" },
      }),
      "packages/utils/src/constants/middleware.ts": `export const RESERVED_PATHS = ["/api"];\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const roleOf = (relPath: string): string | undefined => {
      const node = graph.nodes.find((n) => n.id === `file:${relPath}`);
      return node?.kind === "file" ? node.role : undefined;
    };

    expect(roleOf("apps/web/middleware.ts")).toBe("middleware");
    expect(roleOf("apps/admin/src/proxy.ts")).toBe("middleware");
    expect(roleOf("apps/web/lib/middleware.ts")).not.toBe("middleware");
    expect(roleOf("packages/utils/src/constants/middleware.ts")).not.toBe(
      "middleware",
    );

    expect(
      graph.nodes
        .filter((n) => n.kind === "entry_point" && n.id.startsWith("entry:middleware:"))
        .map((n) => n.id),
    ).toEqual([
      "entry:middleware:apps/admin/src/proxy.ts",
      "entry:middleware:apps/web/middleware.ts",
    ]);
  });

  it("classifies default, forbidden, unauthorized, and global-not-found roles without emitting entry:page", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-new-roles",
        dependencies: { next: "15.0.0" },
      }),
      "app/default.tsx": `export default function DefaultFallback() { return null; }\n`,
      "app/forbidden.tsx": `export default function Forbidden() { return null; }\n`,
      "app/unauthorized.tsx": `export default function Unauthorized() { return null; }\n`,
      "app/global-not-found.tsx": `export default function GlobalNotFound() { return null; }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const roleOf = (relPath: string): string | undefined => {
      const node = graph.nodes.find((n) => n.id === `file:${relPath}`);
      return node?.kind === "file" ? node.role : undefined;
    };

    expect(roleOf("app/default.tsx")).toBe("default_fallback");
    expect(roleOf("app/forbidden.tsx")).toBe("forbidden");
    expect(roleOf("app/unauthorized.tsx")).toBe("unauthorized");
    expect(roleOf("app/global-not-found.tsx")).toBe("not_found");
    expect(
      graph.nodes.filter((n) => n.kind === "entry_point" && n.id.startsWith("entry:page:")),
    ).toEqual([]);
  });

  it("emits instrumentation entry points for root and src instrumentation files", async () => {
    const rootRepo = createFixture({
      "package.json": JSON.stringify({
        name: "next-instrumentation-root",
        dependencies: { next: "15.0.0" },
      }),
      "instrumentation.ts": [
        `export async function register() {}`,
        `export function onRequestError() {}`,
      ].join("\n"),
    });

    const rootGraph = await buildGraph(rootRepo, { useCache: false });
    const rootFile = rootGraph.nodes.find((n) => n.id === "file:instrumentation.ts");
    expect(rootFile?.kind === "file" ? rootFile.role : undefined).toBe("instrumentation");
    expect(
      rootGraph.nodes
        .filter((n) => n.kind === "entry_point")
        .map((n) => ({ id: n.id, label: n.label, parentId: n.parentId })),
    ).toEqual([
      {
        id: "entry:instrumentation:instrumentation.ts#onRequestError",
        label: "INSTRUMENTATION onRequestError",
        parentId: "file:instrumentation.ts",
      },
      {
        id: "entry:instrumentation:instrumentation.ts#register",
        label: "INSTRUMENTATION register",
        parentId: "file:instrumentation.ts",
      },
    ]);
    expect(rootGraph.edges.filter((e) => e.kind === "handles")).toEqual([
      {
        kind: "handles",
        from: "entry:instrumentation:instrumentation.ts#onRequestError",
        to: "fn:instrumentation.ts#onRequestError",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:instrumentation:instrumentation.ts#register",
        to: "fn:instrumentation.ts#register",
        order: 0,
      },
    ]);

    const srcRepo = createFixture({
      "package.json": JSON.stringify({
        name: "next-instrumentation-src",
        dependencies: { next: "15.0.0" },
      }),
      "src/instrumentation.ts": [
        `export async function register() {}`,
        `export function onRequestError() {}`,
      ].join("\n"),
    });

    const srcGraph = await buildGraph(srcRepo, { useCache: false });
    const srcFile = srcGraph.nodes.find((n) => n.id === "file:src/instrumentation.ts");
    expect(srcFile?.kind === "file" ? srcFile.role : undefined).toBe("instrumentation");
    expect(
      srcGraph.nodes
        .filter((n) => n.kind === "entry_point")
        .map((n) => ({ id: n.id, label: n.label, parentId: n.parentId })),
    ).toEqual([
      {
        id: "entry:instrumentation:src/instrumentation.ts#onRequestError",
        label: "INSTRUMENTATION onRequestError",
        parentId: "file:src/instrumentation.ts",
      },
      {
        id: "entry:instrumentation:src/instrumentation.ts#register",
        label: "INSTRUMENTATION register",
        parentId: "file:src/instrumentation.ts",
      },
    ]);
    expect(srcGraph.edges.filter((e) => e.kind === "handles")).toEqual([
      {
        kind: "handles",
        from: "entry:instrumentation:src/instrumentation.ts#onRequestError",
        to: "fn:src/instrumentation.ts#onRequestError",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:instrumentation:src/instrumentation.ts#register",
        to: "fn:src/instrumentation.ts#register",
        order: 0,
      },
    ]);
  });

  it("emits GET HTTP entry points and api_endpoint role for metadata route files", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-metadata-routes",
        dependencies: { next: "15.0.0" },
      }),
      "app/sitemap.ts": `export default function sitemap() { return []; }\n`,
      "app/robots.ts": `export default function robots() { return {}; }\n`,
      "app/manifest.ts": `export default function manifest() { return {}; }\n`,
      "app/blog/[slug]/opengraph-image.tsx": `export default function Image() { return null; }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const roleOf = (relPath: string): string | undefined => {
      const node = graph.nodes.find((n) => n.id === `file:${relPath}`);
      return node?.kind === "file" ? node.role : undefined;
    };

    expect(roleOf("app/sitemap.ts")).toBe("api_endpoint");
    expect(roleOf("app/robots.ts")).toBe("api_endpoint");
    expect(roleOf("app/manifest.ts")).toBe("api_endpoint");
    expect(roleOf("app/blog/[slug]/opengraph-image.tsx")).toBe("api_endpoint");

    expect(
      graph.nodes
        .filter((n) => n.kind === "entry_point")
        .map((n) => ({ id: n.id, label: n.label, parentId: n.parentId })),
    ).toEqual([
      {
        id: "entry:http:GET /blog/[slug]/opengraph-image",
        label: "GET /blog/[slug]/opengraph-image",
        parentId: "file:app/blog/[slug]/opengraph-image.tsx",
      },
      {
        id: "entry:http:GET /manifest",
        label: "GET /manifest",
        parentId: "file:app/manifest.ts",
      },
      {
        id: "entry:http:GET /robots",
        label: "GET /robots",
        parentId: "file:app/robots.ts",
      },
      {
        id: "entry:http:GET /sitemap",
        label: "GET /sitemap",
        parentId: "file:app/sitemap.ts",
      },
    ]);

    expect(graph.edges.filter((e) => e.kind === "handles")).toEqual([
      {
        kind: "handles",
        from: "entry:http:GET /blog/[slug]/opengraph-image",
        to: "fn:app/blog/[slug]/opengraph-image.tsx#Image",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /manifest",
        to: "fn:app/manifest.ts#manifest",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /robots",
        to: "fn:app/robots.ts#robots",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /sitemap",
        to: "fn:app/sitemap.ts#sitemap",
        order: 0,
      },
    ]);
  });

  it("emits entry:action for async re-exports in file-level 'use server' modules and skips non-async ones", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-action-reexports",
        dependencies: { next: "15.0.0" },
      }),
      "app/actions/impl.ts": [
        `export async function createItem(name: string) { return name; }`,
        `export function formatName(name: string) { return name.trim(); }`,
      ].join("\n"),
      "app/actions/index.ts": [
        `"use server";`,
        `export { createItem, formatName } from "./impl";`,
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const actionEntries = graph.nodes
      .filter((n) => n.kind === "entry_point")
      .filter((n) => n.id.startsWith("entry:action:"))
      .map((n) => ({ id: n.id, label: n.label, parentId: n.parentId }));

    expect(actionEntries).toEqual([
      {
        id: "entry:action:app/actions/index.ts#createItem",
        label: "ACTION createItem",
        parentId: "file:app/actions/index.ts",
      },
    ]);

    expect(
      graph.edges.filter((e) => e.kind === "handles" && e.from.startsWith("entry:action:")),
    ).toEqual([
      {
        kind: "handles",
        from: "entry:action:app/actions/index.ts#createItem",
        to: "fn:app/actions/impl.ts#createItem",
        order: 0,
      },
    ]);
  });

  it("classifies src/instrumentation-client.ts as instrumentation", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-instrumentation-client",
        dependencies: { next: "15.3.0" },
      }),
      "src/instrumentation-client.ts": `export function onRouterTransitionStart() {}\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const fileNode = graph.nodes.find(
      (n) => n.id === "file:src/instrumentation-client.ts",
    );
    expect(fileNode?.kind === "file" ? fileNode.role : undefined).toBe(
      "instrumentation",
    );
  });

  it("emits entry:instrumentation and records external unresolved for wrapped onRequestError", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-instrumentation-external",
        dependencies: { next: "15.0.0", "@example/logger": "1.0.0" },
      }),
      "instrumentation.ts": [
        `import { createOnRequestError } from "@example/logger";`,
        `const logger = { error: () => {} };`,
        `export const onRequestError = createOnRequestError(logger);`,
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(
      graph.nodes
        .filter((n) => n.kind === "entry_point")
        .map((n) => ({ id: n.id, label: n.label, parentId: n.parentId })),
    ).toEqual([
      {
        id: "entry:instrumentation:instrumentation.ts#onRequestError",
        label: "INSTRUMENTATION onRequestError",
        parentId: "file:instrumentation.ts",
      },
    ]);
    expect(graph.unresolved).toContainEqual({
      kind: "route",
      from: "file:instrumentation.ts",
      codeSnippet: "onRequestError",
      reason: "external",
    });
  });
});
