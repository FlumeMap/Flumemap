import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCliArgs, runCli } from "./cli.js";

const tempDirs: string[] = [];

function createFixtureRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-cli-bin-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, "src", "index.ts"),
    `export function hello(): string { return "hi"; }\n`,
    "utf8",
  );
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseCliArgs", () => {
  it("defaults to serve on port 4310 with open=true", () => {
    expect(parseCliArgs([])).toEqual({
      command: "serve",
      port: 4310,
      open: true,
      refresh: false,
    });
  });

  it("parses parse command and serve flags", () => {
    expect(parseCliArgs(["parse"]).command).toBe("parse");
    expect(parseCliArgs(["serve", "--port", "0", "--no-open", "--refresh"])).toEqual({
      command: "serve",
      port: 0,
      open: false,
      refresh: true,
    });
    expect(parseCliArgs(["--port=4321", "--no-open"])).toEqual({
      command: "serve",
      port: 4321,
      open: false,
      refresh: false,
    });
  });

  it("parses parse command with --dry-run and help flags/command", () => {
    expect(parseCliArgs(["parse"])).toMatchObject({ command: "parse", dryRun: false });
    expect(parseCliArgs(["parse", "--dry-run"])).toMatchObject({ command: "parse", dryRun: true });
    expect(parseCliArgs(["-h"]).command).toBe("help");
    expect(parseCliArgs(["--help"]).command).toBe("help");
    expect(parseCliArgs(["help"]).command).toBe("help");
    expect(parseCliArgs(["exec", "--help"]).command).toBe("help");
    expect(parseCliArgs(["exec", "-e", "--help"])).toMatchObject({
      command: "exec",
      code: "--help",
    });
  });

  it("rejects invalid port values, unknown commands, and misplaced --dry-run", () => {
    expect(() => parseCliArgs(["--port", "abc"])).toThrow(/port/i);
    expect(() => parseCliArgs(["unknown-cmd"])).toThrow(/unknown command/i);
    expect(() => parseCliArgs(["--dry-run"])).toThrow(/--dry-run/);
    expect(() => parseCliArgs(["serve", "--dry-run"])).toThrow(/--dry-run/);
    expect(() => parseCliArgs(["exec", "--dry-run"])).toThrow(/--dry-run/);
    expect(parseCliArgs(["--dry-run", "--help"]).command).toBe("help");
  });

  it("parses exec command with -e, --timeout, --max-output, and --full", () => {
    expect(parseCliArgs(["exec"])).toMatchObject({
      command: "exec",
      timeoutMs: 2000,
      maxOutput: 4000,
      full: false,
    });
    expect(
      parseCliArgs([
        "exec",
        "-e",
        "console.log(1)",
        "--timeout",
        "500",
        "--max-output=1000",
        "--full",
      ]),
    ).toMatchObject({
      command: "exec",
      code: "console.log(1)",
      timeoutMs: 500,
      maxOutput: 1000,
      full: true,
    });
    expect(parseCliArgs(["exec", "-e=g.entries()"])).toMatchObject({
      command: "exec",
      code: "g.entries()",
    });
  });

  it("rejects command-specific flags on incompatible commands", () => {
    expect(() => parseCliArgs(["parse", "--port", "3000"])).toThrow(/--port/);
    expect(() => parseCliArgs(["exec", "--no-open"])).toThrow(/--no-open/);
    expect(() => parseCliArgs(["serve", "-e", "g.entries()"])).toThrow(/-e/);
    expect(() => parseCliArgs(["parse", "--timeout", "500"])).toThrow(/--timeout/);
    expect(() => parseCliArgs(["--max-output=100"])).toThrow(/--max-output/);
    expect(() => parseCliArgs(["parse", "--full"])).toThrow(/--full/);
    expect(() => parseCliArgs(["parse", "--missing"])).toThrow(/--missing/);
    expect(() => parseCliArgs(["parse", "--apply"])).toThrow(/--apply/);
    expect(() => parseCliArgs(["exec", "--file", "a.json"])).toThrow(/--file/);
    expect(() => parseCliArgs(["serve", "--set", "file:a.ts"])).toThrow(/--set/);
    expect(() => parseCliArgs(["parse", "--hash", "abc"])).toThrow(/--hash/);
    expect(() => parseCliArgs(["parse", "--text", "hi"])).toThrow(/--text/);
  });

  it("parses summarize command flags and enforces mode exclusivity", () => {
    expect(parseCliArgs(["summarize", "--missing"])).toMatchObject({
      command: "summarize",
      missing: true,
      apply: false,
      dryRun: false,
      refresh: false,
    });
    expect(
      parseCliArgs(["summarize", "--apply", "--file", "in.json", "--dry-run"]),
    ).toMatchObject({
      command: "summarize",
      apply: true,
      file: "in.json",
      dryRun: true,
    });
    expect(
      parseCliArgs([
        "summarize",
        "--set=file:src/a.ts",
        "--hash=h1",
        "--text=Exports alpha.",
      ]),
    ).toMatchObject({
      command: "summarize",
      set: "file:src/a.ts",
      hash: "h1",
      text: "Exports alpha.",
    });
    expect(() => parseCliArgs(["summarize"])).toThrow(/--missing/);
    expect(() => parseCliArgs(["summarize", "--missing", "--apply"])).toThrow(/exactly one/);
    expect(() => parseCliArgs(["summarize", "--missing", "--file", "a.json"])).toThrow(/--file/);
    expect(() => parseCliArgs(["summarize", "--apply", "--hash", "h1"])).toThrow(/--hash/);
    expect(() => parseCliArgs(["summarize", "--set", "file:src/a.ts"])).toThrow(/--hash and --text/);
  });
});

describe("runCli", () => {
  it("runs `parse` headlessly and prints output paths", async () => {
    const cwd = createFixtureRepo();
    const lines: string[] = [];

    const result = await runCli(["parse"], {
      cwd,
      log: (msg) => lines.push(msg),
    });

    expect(result.server).toBeUndefined();
    expect(existsSync(join(cwd, ".flumemap", "graph.json"))).toBe(true);
    expect(existsSync(join(cwd, ".flumemap", "flumemap.d.ts"))).toBe(true);
    expect(lines.join("\n")).toContain(".flumemap/graph.json");
    expect(lines.join("\n")).toMatch(/in (?:\d+ms|\d+\.\d{2}s) ->/);
  });

  it("runs `parse --dry-run` with timing and writes nothing to disk", async () => {
    const cwd = createFixtureRepo();
    const lines: string[] = [];

    const result = await runCli(["parse", "--dry-run"], {
      cwd,
      log: (msg) => lines.push(msg),
    });

    expect(result.command).toBe("parse");
    expect(result.server).toBeUndefined();
    expect(existsSync(join(cwd, ".flumemap"))).toBe(false);
    expect(lines.join("\n")).toMatch(
      /Parsed 1\/1 files in (?:\d+ms|\d+\.\d{2}s) \(dry-run, nothing written\)/,
    );
  });

  it("prints metadata warnings to stderr during parse and parse --dry-run", async () => {
    const cwd = createFixtureRepo();
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({ name: "fixture", packageManager: "pnpm@9.0.0" }),
      "utf8",
    );
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await runCli(["parse", "--dry-run"], { cwd, log: () => {} });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenLastCalledWith(
        'node_modules not found — resolution may be incomplete. Run "pnpm install" and re-scan.',
      );

      warnSpy.mockClear();
      await runCli(["parse"], { cwd, log: () => {} });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenLastCalledWith(
        'node_modules not found — resolution may be incomplete. Run "pnpm install" and re-scan.',
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("runs `--help` without starting a server or writing files", async () => {
    const cwd = createFixtureRepo();
    const lines: string[] = [];

    const result = await runCli(["--help"], {
      cwd,
      log: (msg) => lines.push(msg),
    });

    expect(result.command).toBe("help");
    expect(result.server).toBeUndefined();
    expect(existsSync(join(cwd, ".flumemap"))).toBe(false);
    const output = lines.join("\n");
    expect(output).toContain("FlumeMap");
    expect(output).toContain("Usage:");
    expect(output).toContain("--dry-run");
  });

  it("runs default `serve` with --port 0 --no-open and prints the bound port", async () => {
    const cwd = createFixtureRepo();
    const lines: string[] = [];

    const result = await runCli(["--port", "0", "--no-open"], {
      cwd,
      log: (msg) => lines.push(msg),
    });

    try {
      expect(result.server).toBeDefined();
      expect(result.server!.port).toBeGreaterThan(0);
      expect(lines.join("\n")).toContain(`http://localhost:${result.server!.port}`);

      const overviewRes = await fetch(`${result.server!.url}/api/overview`);
      expect(overviewRes.status).toBe(200);
      const uiRes = await fetch(`${result.server!.url}/`);
      expect(uiRes.status).toBe(200);
    } finally {
      await result.server?.close();
    }
  });
});
