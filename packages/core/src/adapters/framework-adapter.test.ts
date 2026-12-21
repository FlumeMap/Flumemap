import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildGraph,
  expressAdapter,
  OxcLanguageParser,
  type FrameworkAdapter,
} from "../index.js";

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-adapter-test-"));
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

describe("ParsedFileFragment normalization", () => {
  it("omits framework-specific fields and emits file-level and function-level directive prologues", () => {
    const parser = new OxcLanguageParser();
    const fileLevel = parser.parseFile(
      "actions.ts",
      ['"use server";', "export async function createItem() {}"].join("\n"),
    );

    expect("expressRoutes" in fileLevel).toBe(false);
    expect("expressMounts" in fileLevel).toBe(false);
    expect("fastifyPlugins" in fileLevel).toBe(false);
    expect("nextActions" in fileLevel).toBe(false);
    expect("hasRouteSignals" in fileLevel).toBe(false);
    expect(fileLevel.directives).toEqual([{ value: "use server", symbol: null }]);

    const fnLevel = parser.parseFile(
      "inline.ts",
      [
        "export async function submit() {",
        '  "use server";',
        "  return true;",
        "}",
        "export function helper() {",
        "  const x = 1;",
        '  "use server";',
        "  return x;",
        "}",
      ].join("\n"),
    );

    expect(fnLevel.directives).toEqual([
      { value: "use server", symbol: "submit" },
    ]);
    expect(fnLevel.functions.find((f) => f.symbol === "submit")?.isAsync).toBe(
      true,
    );
    expect(
      fnLevel.functions.find((f) => f.symbol === "helper")?.isAsync,
    ).toBeUndefined();

    const parenLiteral = parser.parseFile(
      "paren.ts",
      [
        '("use server");',
        "export async function notAction() {",
        '  ("use server");',
        "  return true;",
        "}",
      ].join("\n"),
    );
    expect(parenLiteral.directives).toBeUndefined();
  });
});

describe("FrameworkAdapter contract & role precedence", () => {
  it("applies user > adapter > generic fallback precedence for File Roles", async () => {
    const repo = createTempRepo({
      "src/override.ts": "export function a() {}",
      "src/adapter-owned.ts": "export function b() {}",
      "src/utils/helper.ts": "export function c() {}",
    });

    const customAdapter: FrameworkAdapter = {
      id: "custom",
      detect: () => true,
      classifyRole: (file) => {
        if (file.relPath === "src/override.ts") return "adapter_role";
        if (file.relPath === "src/adapter-owned.ts") return "server_action";
        return undefined;
      },
      emit: () => {},
    };

    const graph = await buildGraph(repo, {
      useCache: false,
      adapters: [customAdapter],
      fileRoles: { "src/override.ts": "user_role" },
    });

    const roleByPath = Object.fromEntries(
      graph.nodes
        .filter((n) => n.kind === "file")
        .map((n) => [n.id.slice("file:".length), n.role]),
    );

    expect(roleByPath).toEqual({
      "src/override.ts": "user_role",
      "src/adapter-owned.ts": "server_action",
      "src/utils/helper.ts": "utility",
    });
    expect(graph.metadata.frameworks).toEqual(["custom"]);
  });

  it("reports canonical framework ID 'express' when Express is detected", async () => {
    const repo = createTempRepo({
      "src/app.ts": [
        'import express from "express";',
        "const app = express();",
        "export function health() {}",
        'app.get("/health", health);',
      ].join("\n"),
    });

    expect(expressAdapter.id).toBe("express");
    const graph = await buildGraph(repo, { useCache: false });
    expect(graph.metadata.frameworks).toEqual(["express"]);
    expect(
      graph.nodes.find((n) => n.id === "file:src/app.ts"),
    ).toMatchObject({ role: "api_endpoint" });
  });
});
