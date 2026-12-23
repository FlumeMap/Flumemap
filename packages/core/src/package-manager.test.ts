import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph } from "./build-graph.js";
import {
  detectMissingNodeModulesWarning,
  detectPackageManager,
} from "./package-manager.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-pm-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("detectPackageManager", () => {
  it("returns null when package.json does not exist", () => {
    const dir = createTempDir();
    expect(detectPackageManager(dir)).toBeNull();
  });

  it("prefers packageManager field over lockfiles", () => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "app", packageManager: "pnpm@9.15.0" }),
      "utf8",
    );
    writeFileSync(join(dir, "package-lock.json"), "{}", "utf8");
    expect(detectPackageManager(dir)).toBe("pnpm");
  });

  it("detects packageManager field for yarn, bun, and npm", () => {
    for (const [pm, value] of [
      ["yarn", "yarn@4.1.0"],
      ["bun", "bun@1.1.0"],
      ["npm", "npm@10.8.0"],
    ] as const) {
      const dir = createTempDir();
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "app", packageManager: value }),
        "utf8",
      );
      expect(detectPackageManager(dir)).toBe(pm);
    }
  });

  it("falls back to lockfiles when packageManager field is absent or malformed", () => {
    const cases: Array<[string, "pnpm" | "bun" | "yarn" | "npm"]> = [
      ["pnpm-lock.yaml", "pnpm"],
      ["bun.lock", "bun"],
      ["bun.lockb", "bun"],
      ["yarn.lock", "yarn"],
      ["package-lock.json", "npm"],
    ];

    for (const [lockfile, expected] of cases) {
      const dir = createTempDir();
      writeFileSync(join(dir, "package.json"), "{invalid json", "utf8");
      writeFileSync(join(dir, lockfile), "", "utf8");
      expect(detectPackageManager(dir)).toBe(expected);
    }
  });

  it("falls back to npm when package.json exists with no lockfile", () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8");
    expect(detectPackageManager(dir)).toBe("npm");
  });
});

describe("detectMissingNodeModulesWarning", () => {
  it("returns null when package.json does not exist", () => {
    const dir = createTempDir();
    expect(detectMissingNodeModulesWarning(dir)).toBeNull();
  });

  it("returns null when node_modules exists", () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8");
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    expect(detectMissingNodeModulesWarning(dir)).toBeNull();
  });

  it("returns warning with detected package manager when node_modules is missing", () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8");
    writeFileSync(join(dir, "pnpm-lock.yaml"), "", "utf8");
    expect(detectMissingNodeModulesWarning(dir)).toBe(
      'node_modules not found — resolution may be incomplete. Run "pnpm install" and re-scan.',
    );
  });
});

describe("buildGraph missing node_modules warning", () => {
  it("sets metadata.warnings when package.json exists without node_modules", async () => {
    const dir = createTempDir();
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "app", packageManager: "yarn@4.0.0" }),
      "utf8",
    );
    writeFileSync(join(dir, "src", "index.ts"), "export const x = 1;\n", "utf8");

    const graph = await buildGraph(dir, { useCache: false });
    expect(graph.metadata.warnings).toEqual([
      'node_modules not found — resolution may be incomplete. Run "yarn install" and re-scan.',
    ]);
  });

  it("omits metadata.warnings when node_modules exists", async () => {
    const dir = createTempDir();
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "app" }),
      "utf8",
    );
    writeFileSync(join(dir, "src", "index.ts"), "export const x = 1;\n", "utf8");

    const graph = await buildGraph(dir, { useCache: false });
    expect(graph.metadata.warnings).toBeUndefined();
  });

  it("omits metadata.warnings when package.json does not exist", async () => {
    const dir = createTempDir();
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "index.ts"), "export const x = 1;\n", "utf8");

    const graph = await buildGraph(dir, { useCache: false });
    expect(graph.metadata.warnings).toBeUndefined();
  });
});
