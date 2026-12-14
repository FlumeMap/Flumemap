import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph, resolveModuleId } from "./index.js";

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-test-"));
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

    expect(graph.edges).toEqual([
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
        "const app = { get: (_p: string, _h: () => void) => {} };",
        'app.get("/health", () => {});',
        "export const svc = 1;",
      ].join("\n"),
    });

    const graph = await buildGraph(repo);

    expect(graph.edges).toEqual([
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
});
