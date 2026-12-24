import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph } from "../../build-graph.js";

const tempDirs: string[] = [];

function createFixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-next-pages-"));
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

describe("nextjsPagesRouterAdapter", () => {
  it("emits page Entry Points for pages/ and src/pages/", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-pages-app",
        dependencies: { next: "15.0.0" },
      }),
      "pages/index.tsx": `export default function HomePage() { return null; }\n`,
      "pages/about.tsx": `export default function AboutPage() { return null; }\n`,
      "pages/blog/[slug].tsx": `export default function BlogPost() { return null; }\n`,
      "src/pages/dashboard/index.tsx": `export default function DashboardPage() { return null; }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.metadata.frameworks).toEqual(["next"]);
    expect(
      graph.nodes
        .filter((n) => n.kind === "entry_point")
        .map((n) => ({ id: n.id, label: n.label })),
    ).toEqual([
      { id: "entry:page:/", label: "PAGE /" },
      { id: "entry:page:/about", label: "PAGE /about" },
      { id: "entry:page:/blog/[slug]", label: "PAGE /blog/[slug]" },
      { id: "entry:page:/dashboard", label: "PAGE /dashboard" },
    ]);

    const handles = graph.edges.filter((e) => e.kind === "handles");
    expect(handles).toEqual([
      {
        kind: "handles",
        from: "entry:page:/",
        to: "fn:pages/index.tsx#HomePage",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:page:/about",
        to: "fn:pages/about.tsx#AboutPage",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:page:/blog/[slug]",
        to: "fn:pages/blog/[slug].tsx#BlogPost",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:page:/dashboard",
        to: "fn:src/pages/dashboard/index.tsx#DashboardPage",
        order: 0,
      },
    ]);
  });

  it("emits ALL Entry Points for pages/api/ routes", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-pages-api",
        dependencies: { next: "15.0.0" },
      }),
      "pages/api/users.ts": `export default function usersHandler(req: any, res: any) { res.end(); }\n`,
      "pages/api/users/[id].ts": `export default function userByIdHandler(req: any, res: any) { res.end(); }\n`,
      "pages/api/health/index.ts": `export default function healthHandler(req: any, res: any) { res.end(); }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.metadata.frameworks).toEqual(["next"]);
    expect(
      graph.nodes
        .filter((n) => n.kind === "entry_point")
        .map((n) => ({ id: n.id, label: n.label })),
    ).toEqual([
      { id: "entry:http:ALL /api/health", label: "ALL /api/health" },
      { id: "entry:http:ALL /api/users", label: "ALL /api/users" },
      { id: "entry:http:ALL /api/users/[id]", label: "ALL /api/users/[id]" },
    ]);

    expect(
      graph.nodes
        .filter((n) => n.kind === "file")
        .map((n) => ({ id: n.id, role: n.role })),
    ).toEqual([
      { id: "file:pages/api/health/index.ts", role: "api_endpoint" },
      { id: "file:pages/api/users.ts", role: "api_endpoint" },
      { id: "file:pages/api/users/[id].ts", role: "api_endpoint" },
    ]);

    const handles = graph.edges.filter((e) => e.kind === "handles");
    expect(handles).toEqual([
      {
        kind: "handles",
        from: "entry:http:ALL /api/health",
        to: "fn:pages/api/health/index.ts#healthHandler",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:ALL /api/users",
        to: "fn:pages/api/users.ts#usersHandler",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:ALL /api/users/[id]",
        to: "fn:pages/api/users/[id].ts#userByIdHandler",
        order: 0,
      },
    ]);
  });

  it("classifies special pages/ files without emitting entry:page: nodes", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-pages-special",
        dependencies: { next: "15.0.0" },
      }),
      "pages/_app.tsx": `export default function App() { return null; }\n`,
      "pages/_document.tsx": `export default function Document() { return null; }\n`,
      "pages/_error.tsx": `export default function ErrorPage() { return null; }\n`,
      "pages/404.tsx": `export default function NotFound() { return null; }\n`,
      "pages/500.tsx": `export default function ServerError() { return null; }\n`,
      "pages/index.tsx": `export default function HomePage() { return null; }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    const roles = Object.fromEntries(
      graph.nodes
        .filter((n) => n.kind === "file")
        .map((n) => [n.id, n.role]),
    );
    expect(roles).toEqual({
      "file:pages/404.tsx": "not_found",
      "file:pages/500.tsx": "error",
      "file:pages/_app.tsx": "layout",
      "file:pages/_document.tsx": "layout",
      "file:pages/_error.tsx": "error",
      "file:pages/index.tsx": "page_route",
    });

    const entryPoints = graph.nodes
      .filter((n) => n.kind === "entry_point")
      .map((n) => n.id);
    expect(entryPoints).toEqual(["entry:page:/"]);
  });

  it("links getServerSideProps, getStaticProps, and getStaticPaths alongside default export", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-pages-data",
        dependencies: { next: "15.0.0" },
      }),
      "pages/ssr.tsx": [
        `export default function SsrPage() { return null; }`,
        `export async function getServerSideProps() { return { props: {} }; }`,
      ].join("\n"),
      "pages/ssg/[id].tsx": [
        `export default function SsgPage() { return null; }`,
        `export async function getStaticProps() { return { props: {} }; }`,
        `export async function getStaticPaths() { return { paths: [], fallback: false }; }`,
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const handles = graph.edges.filter((e) => e.kind === "handles");
    expect(handles).toEqual([
      {
        kind: "handles",
        from: "entry:page:/ssg/[id]",
        to: "fn:pages/ssg/[id].tsx#SsgPage",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:page:/ssg/[id]",
        to: "fn:pages/ssg/[id].tsx#getStaticPaths",
        order: 2,
      },
      {
        kind: "handles",
        from: "entry:page:/ssg/[id]",
        to: "fn:pages/ssg/[id].tsx#getStaticProps",
        order: 1,
      },
      {
        kind: "handles",
        from: "entry:page:/ssr",
        to: "fn:pages/ssr.tsx#SsrPage",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:page:/ssr",
        to: "fn:pages/ssr.tsx#getServerSideProps",
        order: 1,
      },
    ]);
  });

  it("does not detect non-Next repos that only have src/pages/Home.tsx", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "vite-react-app",
        dependencies: { react: "19.0.0", vite: "6.0.0" },
      }),
      "src/pages/Home.tsx": `export default function Home() { return null; }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.metadata.frameworks).toBeUndefined();
    expect(graph.nodes.filter((n) => n.kind === "entry_point")).toEqual([]);
  });

  it("deduplicates framework ID when both App Router and Pages Router files exist", async () => {
    const repo = createFixture({
      "package.json": JSON.stringify({
        name: "next-hybrid",
        dependencies: { next: "15.0.0" },
      }),
      "app/page.tsx": `export default function AppHome() { return null; }\n`,
      "pages/legacy.tsx": `export default function LegacyPage() { return null; }\n`,
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.metadata.frameworks).toEqual(["next"]);
    expect(
      graph.nodes
        .filter((n) => n.kind === "entry_point")
        .map((n) => n.id),
    ).toEqual(["entry:page:/", "entry:page:/legacy"]);
  });
});
