import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildGraph,
  classifyFileRole,
  OxcLanguageParser,
  resolveModuleId,
  type LanguageParser,
} from "./index.js";

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-test-"));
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

describe("resolveModuleId", () => {
  it("groups nested files under their immediate parent folder and root files under module:.", () => {
    expect(resolveModuleId("index.ts")).toBe("module:.");
    expect(resolveModuleId("./index.ts")).toBe("module:.");
    expect(resolveModuleId("src/index.ts")).toBe("module:src");
    expect(resolveModuleId("src/routes/users.ts")).toBe("module:src/routes");
  });
});

describe("classifyFileRole", () => {
  it("falls through to the real role for non-endpoint files inside top-level api/", () => {
    expect(classifyFileRole("api/src/utils/format.ts", false)).toBe("utility");
    expect(classifyFileRole("api/src/services/user.ts", false)).toBe("service");
    expect(classifyFileRole("api/src/models/user.ts", false)).toBe("model");
    expect(classifyFileRole("api/src/config/env.ts", false)).toBe("config");
    expect(classifyFileRole("api/src/setup.ts", false)).toBe("unknown");
    expect(classifyFileRole("api/src/constants.ts", false)).toBe("unknown");
  });

  it("classifies framework-conventional api paths, route dirs, and route-signal files as api_endpoint", () => {
    expect(classifyFileRole("pages/api/users.ts", false)).toBe("api_endpoint");
    expect(classifyFileRole("apps/web/pages/api/auth.ts", false)).toBe("api_endpoint");
    expect(classifyFileRole("app/api/health/route.ts", false)).toBe("api_endpoint");
    expect(classifyFileRole("src/api/client.ts", false)).toBe("api_endpoint");
    expect(classifyFileRole("web/src/api/users.ts", false)).toBe("api_endpoint");
    expect(classifyFileRole("api/src/routes/users.ts", false)).toBe("api_endpoint");
    expect(classifyFileRole("api/src/controllers/users.ts", false)).toBe("api_endpoint");
    expect(classifyFileRole("api/src/endpoints/users.ts", false)).toBe("api_endpoint");
    expect(classifyFileRole("api/src/utils/router.ts", true)).toBe("api_endpoint");
  });
});

describe("buildGraph", () => {
  it("discovers .ts/.tsx/.js files, groups into Modules, classifies roles, and extracts imports", async () => {
    const repo = createTempRepo({
      "src/routes/users.ts": [
        'import { UserService } from "../services/user.service.js";',
        'import { Button } from "../components/Button.tsx";',
        'import { helper } from "../utils/helper.js";',
        "export function getUsers() { return [UserService, Button, helper]; }",
      ].join("\n"),
      "src/services/user.service.ts": "export const UserService = {};",
      "src/components/Button.tsx": "export function Button() { return null; }",
      "src/utils/helper.js": "export const helper = () => 1;",
      "src/config.ts": "export const port = 3000;",
      "index.ts": 'import "./src/routes/users.js";',
    });

    const graph = await buildGraph(repo);

    expect(graph.metadata.schemaVersion).toBe(1);
    expect(graph.metadata.resolutionStats).toEqual({
      totalImports: 4,
      resolvedImports: 4,
    });

    const moduleIds = graph.nodes
      .filter((n) => n.kind === "module")
      .map((n) => n.id);
    expect(moduleIds).toEqual([
      "module:.",
      "module:src",
      "module:src/components",
      "module:src/routes",
      "module:src/services",
      "module:src/utils",
    ]);

    const fileRoles = Object.fromEntries(
      graph.nodes
        .filter((n) => n.kind === "file")
        .map((n) => [n.id, { role: n.role, parentId: n.parentId, hasHash: Boolean(n.hash) }]),
    );
    expect(fileRoles).toEqual({
      "file:index.ts": { role: "unknown", parentId: "module:.", hasHash: true },
      "file:src/components/Button.tsx": {
        role: "component",
        parentId: "module:src/components",
        hasHash: true,
      },
      "file:src/routes/users.ts": {
        role: "api_endpoint",
        parentId: "module:src/routes",
        hasHash: true,
      },
      "file:src/services/user.service.ts": {
        role: "service",
        parentId: "module:src/services",
        hasHash: true,
      },
      "file:src/utils/helper.js": {
        role: "utility",
        parentId: "module:src/utils",
        hasHash: true,
      },
      "file:src/config.ts": {
        role: "config",
        parentId: "module:src",
        hasHash: true,
      },
    });

    expect(graph.edges.filter((e) => e.kind === "imports")).toEqual([
      {
        kind: "imports",
        from: "file:index.ts",
        to: "file:src/routes/users.ts",
      },
      {
        kind: "imports",
        from: "file:src/routes/users.ts",
        to: "file:src/components/Button.tsx",
      },
      {
        kind: "imports",
        from: "file:src/routes/users.ts",
        to: "file:src/services/user.service.ts",
      },
      {
        kind: "imports",
        from: "file:src/routes/users.ts",
        to: "file:src/utils/helper.js",
      },
    ]);
    expect(graph.unresolved).toEqual([]);
  });

  it("respects .gitignore, skips artifacts and .d.ts, and excludes tests unless includeTests is true", async () => {
    const repo = createTempRepo({
      ".gitignore": "ignored-dir/\n*.generated.ts\n",
      "src/app.ts": "export const app = 1;",
      "src/app.test.ts": 'import { app } from "./app.js"; export { app };',
      "src/app.spec.ts": "export const spec = 1;",
      "src/__tests__/helper.ts": "export const h = 1;",
      "src/types.d.ts": "export type T = string;",
      "src/schema.generated.ts": "export const gen = 1;",
      "ignored-dir/secret.ts": "export const s = 1;",
      "dist/app.js": "export const app = 1;",
      "node_modules/pkg/index.js": "export const p = 1;",
    });

    const defaultGraph = await buildGraph(repo);
    const defaultFiles = defaultGraph.nodes
      .filter((n) => n.kind === "file")
      .map((n) => n.id);
    expect(defaultFiles).toEqual(["file:src/app.ts"]);

    const withTestsGraph = await buildGraph(repo, { includeTests: true });
    const withTestsFiles = withTestsGraph.nodes
      .filter((n) => n.kind === "file")
      .map((n) => n.id);
    expect(withTestsFiles).toEqual([
      "file:src/__tests__/helper.ts",
      "file:src/app.spec.ts",
      "file:src/app.test.ts",
      "file:src/app.ts",
    ]);
  });

  it("excludes test directories, fixtures, setup, mocks, and suffixed test files unless includeTests is true", async () => {
    const repo = createTempRepo({
      "src/contest.ts": "export const contest = 1;",
      "src/testing-helpers.ts": "export const testingHelpers = 1;",
      "src/specification.ts": "export const specification = 1;",
      "tests/api.ts": "export const t1 = 1;",
      "src/test/helper.ts": "export const t2 = 1;",
      "e2e/flow.ts": "export const t3 = 1;",
      "src/__fixtures__/sample.ts": "export const t4 = 1;",
      "src/__setup__/db.ts": "export const t5 = 1;",
      "src/__mocks__/client.ts": "export const t6 = 1;",
      "src/types.test-d.ts": "export const t7 = 1;",
      "src/types.spec-d.ts": "export const t8 = 1;",
      "src/helpers.test-utils.ts": "export const t9 = 1;",
      "src/helpers.spec-helper.ts": "export const t10 = 1;",
    });

    const defaultGraph = await buildGraph(repo);
    const defaultFiles = defaultGraph.nodes
      .filter((n) => n.kind === "file")
      .map((n) => n.id);
    expect(defaultFiles).toEqual([
      "file:src/contest.ts",
      "file:src/specification.ts",
      "file:src/testing-helpers.ts",
    ]);

    const withTestsGraph = await buildGraph(repo, { includeTests: true });
    const withTestsFiles = withTestsGraph.nodes
      .filter((n) => n.kind === "file")
      .map((n) => n.id);
    expect(withTestsFiles).toEqual([
      "file:e2e/flow.ts",
      "file:src/__fixtures__/sample.ts",
      "file:src/__mocks__/client.ts",
      "file:src/__setup__/db.ts",
      "file:src/contest.ts",
      "file:src/helpers.spec-helper.ts",
      "file:src/helpers.test-utils.ts",
      "file:src/specification.ts",
      "file:src/test/helper.ts",
      "file:src/testing-helpers.ts",
      "file:src/types.spec-d.ts",
      "file:src/types.test-d.ts",
      "file:tests/api.ts",
    ]);
  });

  it("resolves tsconfig path aliases and records external, dynamic, and unresolvable imports", async () => {
    const repo = createTempRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "@app/*": ["src/*"],
          },
        },
      }),
      "src/entry.ts": [
        'import { z } from "zod";',
        'import { svc } from "@app/domain/svc.js";',
        'import { missing } from "./missing.js";',
        'export async function load(name: string) { return import(name); }',
        "export { z, svc, missing };",
      ].join("\n"),
      "src/domain/svc.ts": [
        "const app = express();",
        'app.get("/health", () => {});',
        "export const svc = 1;",
      ].join("\n"),
    });

    const graph = await buildGraph(repo);

    expect(graph.edges.filter((e) => e.kind === "imports")).toEqual([
      {
        kind: "imports",
        from: "file:src/entry.ts",
        to: "file:src/domain/svc.ts",
      },
    ]);

    const svcFile = graph.nodes.find((n) => n.id === "file:src/domain/svc.ts");
    expect(svcFile).toMatchObject({ kind: "file", role: "api_endpoint" });

    expect(graph.metadata.resolutionStats).toEqual({
      totalImports: 4,
      resolvedImports: 1,
    });

    expect(graph.unresolved).toEqual([
      {
        kind: "call",
        from: "file:src/domain/svc.ts",
        codeSnippet: "express()",
        reason: "dynamic",
        line: 1,
      },
      {
        kind: "import",
        from: "file:src/entry.ts",
        codeSnippet: 'import { z } from "zod";',
        reason: "external",
        line: 1,
      },
      {
        kind: "import",
        from: "file:src/entry.ts",
        codeSnippet: 'import { missing } from "./missing.js";',
        reason: "unresolvable",
        line: 3,
      },
      {
        kind: "import",
        from: "file:src/entry.ts",
        codeSnippet: "import(name)",
        reason: "dynamic",
        line: 4,
      },
    ]);
  });

  it("extracts Function nodes with hashes/lines, emits same-file and this.fn() calls edges, and records dynamic/interface calls as unresolved", async () => {
    const repo = createTempRepo({
      "src/service.ts": [
        "interface Repo { save(x: string): void; }",
        "function formatName(name: string) {",
        "  return name.trim();",
        "}",
        "export class UserService {",
        "  constructor(private repo: Repo) {}",
        "  private validate(name: string) {",
        "    return formatName(name);",
        "  }",
        "  create(name: string, onDone: (v: string) => void) {",
        "    const clean = this.validate(name);",
        "    this.repo.save(clean);",
        "    onDone(clean);",
        "  }",
        "}",
        "export const run = (svc: UserService) => {",
        "  svc.create('a', () => {});",
        "};",
      ].join("\n"),
    });

    const graph = await buildGraph(repo);
    const fnNodes = graph.nodes.filter((n) => n.kind === "function");

    const byId = new Map(fnNodes.map((n) => [n.id, n]));
    expect(byId.get("file:src/service.ts")).toBeUndefined();
    expect(byId.get("fn:src/service.ts#formatName")).toMatchObject({
      kind: "function",
      parentId: "file:src/service.ts",
      startLine: 2,
      endLine: 4,
    });
    expect(byId.get("fn:src/service.ts#formatName")?.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(byId.get("fn:src/service.ts#UserService.validate")).toMatchObject({
      kind: "function",
      parentId: "file:src/service.ts",
      startLine: 7,
      endLine: 9,
    });
    expect(byId.get("fn:src/service.ts#UserService.create")).toMatchObject({
      kind: "function",
      parentId: "file:src/service.ts",
      startLine: 10,
      endLine: 14,
    });
    expect(byId.get("fn:src/service.ts#run")).toMatchObject({
      kind: "function",
      parentId: "file:src/service.ts",
      startLine: 16,
      endLine: 18,
    });
    // Anonymous arrow callback on line 17: `svc.create('a', () => {});` -> col 19 (1-based)
    const anonFn = fnNodes.find((n) => n.isAnonymous === true);
    expect(anonFn).toMatchObject({
      id: "fn:src/service.ts#anonymous@L17:C19",
      kind: "function",
      parentId: "file:src/service.ts",
      startLine: 17,
      endLine: 17,
      isAnonymous: true,
    });

    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/service.ts#UserService.create",
        to: "fn:src/service.ts#UserService.validate",
      },
      {
        kind: "calls",
        from: "fn:src/service.ts#UserService.validate",
        to: "fn:src/service.ts#formatName",
      },
    ]);

    expect(graph.unresolved).toEqual([
      {
        kind: "call",
        from: "fn:src/service.ts#UserService.create",
        codeSnippet: "this.repo.save(clean)",
        reason: "dynamic",
        line: 12,
      },
      {
        kind: "call",
        from: "fn:src/service.ts#UserService.create",
        codeSnippet: "onDone(clean)",
        reason: "dynamic",
        line: 13,
      },
      {
        kind: "call",
        from: "fn:src/service.ts#run",
        codeSnippet: "svc.create('a', () => {})",
        reason: "dynamic",
        line: 17,
      },
    ]);
  });

  it("detects Express Entry Points, stitches cross-file app.use mounts, orders handles edges, and records non-literal routes", async () => {
    const repo = createTempRepo({
      "src/app.ts": [
        'import express from "express";',
        'import { usersRouter } from "./routes/users.js";',
        'import healthRouter from "./routes/health.js";',
        "const app = express();",
        'const dynamicPrefix = "/dyn";',
        'app.use("/api/users", usersRouter);',
        'app.use("/health", healthRouter);',
        "app.use(dynamicPrefix, usersRouter);",
        "export { app };",
      ].join("\n"),
      "src/routes/users.ts": [
        'import { Router } from "express";',
        'import { authMiddleware } from "../middleware/auth.js";',
        'import { listUsers } from "../services/user.service.js";',
        "export const usersRouter = Router();",
        "function createUser() { return listUsers(); }",
        'const dynamicRoute = "/bad";',
        'usersRouter.get("/", authMiddleware, () => { listUsers(); });',
        'usersRouter.post("/:id", createUser);',
        "usersRouter.get(dynamicRoute, createUser);",
      ].join("\n"),
      "src/routes/health.ts": [
        'import { Router } from "express";',
        "const router = Router();",
        "function ping() { return 'pong'; }",
        'router.get("/", ping);',
        "export default router;",
      ].join("\n"),
      "src/middleware/auth.ts": [
        "export function authMiddleware() { return true; }",
      ].join("\n"),
      "src/services/user.service.ts": [
        "function helper() { return 1; }",
        "export function listUsers() { return helper(); }",
      ].join("\n"),
    });

    const graph = await buildGraph(repo);

    const entryPoints = graph.nodes.filter((n) => n.kind === "entry_point");
    expect(entryPoints).toEqual([
      {
        id: "entry:http:GET /api/users",
        kind: "entry_point",
        parentId: "file:src/routes/users.ts",
        label: "GET /api/users",
      },
      {
        id: "entry:http:GET /health",
        kind: "entry_point",
        parentId: "file:src/routes/health.ts",
        label: "GET /health",
      },
      {
        id: "entry:http:POST /api/users/:id",
        kind: "entry_point",
        parentId: "file:src/routes/users.ts",
        label: "POST /api/users/:id",
      },
    ]);

    const appFile = graph.nodes.find((n) => n.id === "file:src/app.ts");
    expect(appFile).toMatchObject({ kind: "file", role: "api_endpoint" });

    const handlesEdges = graph.edges.filter((e) => e.kind === "handles");
    expect(handlesEdges).toEqual([
      {
        kind: "handles",
        from: "entry:http:GET /api/users",
        to: "fn:src/middleware/auth.ts#authMiddleware",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /api/users",
        to: "fn:src/routes/users.ts#anonymous@L7:C38",
        order: 1,
      },
      {
        kind: "handles",
        from: "entry:http:GET /health",
        to: "fn:src/routes/health.ts#ping",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:POST /api/users/:id",
        to: "fn:src/routes/users.ts#createUser",
        order: 0,
      },
    ]);

    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/routes/users.ts#anonymous@L7:C38",
        to: "fn:src/services/user.service.ts#listUsers",
      },
      {
        kind: "calls",
        from: "fn:src/routes/users.ts#createUser",
        to: "fn:src/services/user.service.ts#listUsers",
      },
      {
        kind: "calls",
        from: "fn:src/services/user.service.ts#listUsers",
        to: "fn:src/services/user.service.ts#helper",
      },
    ]);

    const routeUnresolved = (graph.unresolved ?? []).filter(
      (u) => u.kind === "route",
    );
    expect(routeUnresolved).toEqual([
      {
        kind: "route",
        from: "file:src/app.ts",
        codeSnippet: "app.use(dynamicPrefix, usersRouter)",
        reason: "dynamic",
        line: 8,
      },
      {
        kind: "route",
        from: "file:src/routes/users.ts",
        codeSnippet: "usersRouter.get(dynamicRoute, createUser)",
        reason: "dynamic",
        line: 9,
      },
    ]);
  });

  it("caches per-file hashes/fragments in .flumemap/cache.json, skips unchanged files, evicts deleted files, and re-links cross-file edges", async () => {
    const repo = createTempRepo({
      "src/a.ts": [
        'import { foo } from "./b.js";',
        "export function run() { return foo(); }",
      ].join("\n"),
      "src/b.ts": "export function foo() { return 1; }",
      "src/c.ts": "export const unused = 1;",
    });

    const parsedPaths: string[] = [];
    const inner = new OxcLanguageParser();
    const countingParser: LanguageParser = {
      extensions: inner.extensions,
      parseFile(filePath, source) {
        parsedPaths.push(filePath);
        return inner.parseFile(filePath, source);
      },
    };

    const g1 = await buildGraph(repo, { parsers: [countingParser] });
    expect(parsedPaths).toHaveLength(3);
    expect(existsSync(join(repo, ".flumemap", "cache.json"))).toBe(true);
    expect(existsSync(join(repo, ".flumemap", "graph.json"))).toBe(false);
    expect(g1.edges.filter((e) => e.kind === "calls")).toEqual([
      { kind: "calls", from: "fn:src/a.ts#run", to: "fn:src/b.ts#foo" },
    ]);

    // Warm-cache run with no changes: 0 files re-parsed.
    parsedPaths.length = 0;
    const g2 = await buildGraph(repo, { parsers: [countingParser] });
    expect(parsedPaths).toHaveLength(0);
    expect(g2.edges).toEqual(g1.edges);

    // Modify src/b.ts (rename foo -> bar) and delete src/c.ts; src/a.ts is untouched.
    writeFileSync(
      join(repo, "src/b.ts"),
      "export function bar() { return 2; }",
      "utf8",
    );
    rmSync(join(repo, "src/c.ts"));

    parsedPaths.length = 0;
    const g3 = await buildGraph(repo, { parsers: [countingParser] });
    expect(parsedPaths).toEqual([join(repo, "src/b.ts")]);

    const cacheJson = JSON.parse(
      readFileSync(join(repo, ".flumemap", "cache.json"), "utf8"),
    ) as { files: Record<string, unknown> };
    expect(Object.keys(cacheJson.files).sort()).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);

    expect(g3.nodes.some((n) => n.id === "file:src/c.ts")).toBe(false);
    expect(g3.edges.filter((e) => e.kind === "calls")).toEqual([]);
    expect(g3.unresolved).toEqual([
      {
        kind: "call",
        from: "fn:src/a.ts#run",
        codeSnippet: "foo()",
        reason: "dynamic",
        line: 2,
      },
    ]);
  });

  it("extracts deterministic signature and jsdoc onto FunctionNodes", async () => {
    const repo = createTempRepo({
      "src/service.ts": [
        "/**",
        " * Fetch a user by ID.",
        " * @param id - User identifier",
        " */",
        "export async function getUser(id: string): Promise<string> {",
        "  return id;",
        "}",
        "",
        "/** Format a display name. */",
        "export const formatName = (first: string, last: string): string => {",
        "  return `${first} ${last}`;",
        "};",
        "",
        "export class UserRepo {",
        "  /** Persist user record. */",
        "  async save(name: string): Promise<void> {",
        "    void name;",
        "  }",
        "}",
        "",
        "function helper(x: number): number {",
        "  return x * 2;",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const fns = new Map(
      graph.nodes
        .filter((n) => n.kind === "function")
        .map((n) => [n.id, n]),
    );

    expect(fns.get("fn:src/service.ts#getUser")).toMatchObject({
      signature: "async function getUser(id: string): Promise<string>",
      jsdoc: "Fetch a user by ID.\n@param id - User identifier",
      exported: true,
    });
    expect(fns.get("fn:src/service.ts#formatName")).toMatchObject({
      signature: "(first: string, last: string): string",
      jsdoc: "Format a display name.",
      exported: true,
    });
    expect(fns.get("fn:src/service.ts#UserRepo.save")).toMatchObject({
      signature: "async save(name: string): Promise<void>",
      jsdoc: "Persist user record.",
    });
    expect(fns.get("fn:src/service.ts#helper")?.signature).toBe(
      "function helper(x: number): number",
    );
    expect(fns.get("fn:src/service.ts#helper")?.jsdoc).toBeUndefined();
    expect(fns.get("fn:src/service.ts#helper")?.exported).toBeUndefined();
  });

  it("records file coverage stats and fails soft on syntax errors", async () => {
    const repo = createTempRepo({
      "src/ok.ts": "export function ok(): number { return 1; }",
      "src/broken.ts": "export function broken( { return 123;",
    });

    const graph = await buildGraph(repo, { useCache: false });

    expect(graph.metadata.filesFound).toBe(2);
    expect(graph.metadata.filesParsed).toBe(1);
    expect(graph.metadata.filesSkipped).toHaveLength(1);
    expect(graph.metadata.filesSkipped?.[0]?.path).toBe("src/broken.ts");
    expect(graph.metadata.filesSkipped?.[0]?.reason).toMatch(/parse_error/);
    expect(graph.nodes.some((n) => n.id === "file:src/ok.ts")).toBe(true);
    expect(graph.nodes.some((n) => n.id === "file:src/broken.ts")).toBe(false);
  });

  it("handles barrel re-exports (index.ts) and Next.js conventions without crashing and reports unresolved imports", async () => {
    const repo = createTempRepo({
      "src/lib/format.ts":
        "export function formatId(id: string): string { return id.trim(); }",
      "src/lib/math.ts":
        "export function add(a: number, b: number): number { return a + b; }",
      "src/lib/index.ts": [
        'export { formatId } from "./format.js";',
        'export * from "./math.js";',
        'export { missing } from "./missing.js";',
      ].join("\n"),
      "src/app/page.tsx": [
        '"use client";',
        'import { formatId, add } from "../lib/index.js";',
        'import { Missing } from "@/components/Missing";',
        "export default function HomePage() {",
        "  const id = formatId('abc');",
        "  const sum = add(1, 2);",
        "  return `${id}:${sum}:${String(Missing)}`;",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });

    expect(graph.metadata.filesFound).toBe(4);
    expect(graph.metadata.filesParsed).toBe(4);
    expect(graph.metadata.filesSkipped).toEqual([]);

    const importEdges = graph.edges.filter((e) => e.kind === "imports");
    expect(importEdges).toContainEqual({
      kind: "imports",
      from: "file:src/lib/index.ts",
      to: "file:src/lib/format.ts",
    });
    expect(importEdges).toContainEqual({
      kind: "imports",
      from: "file:src/lib/index.ts",
      to: "file:src/lib/math.ts",
    });

    const callEdges = graph.edges.filter((e) => e.kind === "calls");
    expect(callEdges).toContainEqual({
      kind: "calls",
      from: "fn:src/app/page.tsx#HomePage",
      to: "fn:src/lib/format.ts#formatId",
    });
    expect(callEdges).toContainEqual({
      kind: "calls",
      from: "fn:src/app/page.tsx#HomePage",
      to: "fn:src/lib/math.ts#add",
    });

    const unresolvedImports = (graph.unresolved ?? []).filter(
      (u) => u.kind === "import",
    );
    expect(unresolvedImports).toEqual([
      {
        kind: "import",
        from: "file:src/app/page.tsx",
        codeSnippet: 'import { Missing } from "@/components/Missing";',
        reason: "unresolvable",
        line: 3,
      },
      {
        kind: "import",
        from: "file:src/lib/index.ts",
        codeSnippet: 'export { missing } from "./missing.js";',
        reason: "unresolvable",
        line: 3,
      },
    ]);
  });

  it("classifies bare imports using package.json dependencies (including subpaths, nested dirs, and tsconfig aliases)", async () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({
        dependencies: {
          zod: "^4.0.0",
        },
        devDependencies: {
          "@scope/pkg": "^1.0.0",
        },
      }),
      "packages/api/package.json": JSON.stringify({
        peerDependencies: {
          express: "^5.0.0",
        },
        optionalDependencies: {
          pino: "^9.0.0",
        },
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "#app/*": ["src/*"],
          },
        },
      }),
      "packages/api/src/index.ts": [
        'import { z } from "zod";',
        'import { v4 } from "zod/v4";',
        'import { sub } from "@scope/pkg/sub";',
        'import express from "express";',
        'import pino from "pino";',
        'import { nope } from "nonexistent-pkg";',
        'import { aliasMiss } from "#app/missing";',
        "export { z, v4, sub, express, pino, nope, aliasMiss };",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const unresolvedImports = (graph.unresolved ?? [])
      .filter((u) => u.kind === "import")
      .map((u) => ({ line: u.line, reason: u.reason }));

    expect(unresolvedImports).toEqual([
      { line: 1, reason: "external" },
      { line: 2, reason: "external" },
      { line: 3, reason: "external" },
      { line: 4, reason: "external" },
      { line: 5, reason: "external" },
      { line: 6, reason: "unresolvable" },
      { line: 7, reason: "unresolvable" },
    ]);
  });

  it("falls back to external for bare imports when no package.json exists up to repoRoot", async () => {
    const repo = createTempRepo({
      "scripts/run.ts": [
        'import { something } from "some-pkg";',
        'import { sub } from "@scope/pkg/sub";',
        "export { something, sub };",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const unresolvedImports = (graph.unresolved ?? [])
      .filter((u) => u.kind === "import")
      .map((u) => ({ line: u.line, reason: u.reason }));

    expect(unresolvedImports).toEqual([
      { line: 1, reason: "external" },
      { line: 2, reason: "external" },
    ]);
  });

  it("ignores local imports whose target exists in repo but was skipped by includeTests: false", async () => {
    const repo = createTempRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "@/*": ["apps/web/*"],
          },
        },
      }),
      "apps/web/lib/e2e/test-ids.ts": `export const TEST_IDS = { submit: "submit" };\n`,
      "apps/web/components/form.tsx": [
        `import { TEST_IDS } from "@/lib/e2e/test-ids";`,
        `import { missing } from "./missing";`,
        `export function Form() { return { TEST_IDS, missing }; }`,
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.metadata.resolutionStats).toEqual({
      totalImports: 1,
      resolvedImports: 0,
    });
    expect(graph.unresolved?.filter((u) => u.kind === "import")).toEqual([
      {
        kind: "import",
        from: "file:apps/web/components/form.tsx",
        codeSnippet: 'import { missing } from "./missing";',
        reason: "unresolvable",
        line: 2,
      },
    ]);

    const withTests = await buildGraph(repo, {
      useCache: false,
      includeTests: true,
    });
    expect(withTests.metadata.resolutionStats).toEqual({
      totalImports: 2,
      resolvedImports: 1,
    });
  });
});
