import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs, runCli } from "./cli.js";

const tempDirs: string[] = [];

function createFixtureRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-cli-bin-"));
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

  it("rejects invalid port values and unknown commands", () => {
    expect(() => parseCliArgs(["--port", "abc"])).toThrow(/port/i);
    expect(() => parseCliArgs(["unknown-cmd"])).toThrow(/unknown command/i);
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
    expect(existsSync(join(cwd, ".traceflow", "graph.json"))).toBe(true);
    expect(existsSync(join(cwd, ".traceflow", "traceflow.d.ts"))).toBe(true);
    expect(lines.join("\n")).toContain(".traceflow/graph.json");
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
      expect(lines.join("\n")).toContain(`http://127.0.0.1:${result.server!.port}`);

      const overviewRes = await fetch(`${result.server!.url}/api/overview`);
      expect(overviewRes.status).toBe(200);
      const uiRes = await fetch(`${result.server!.url}/`);
      expect(uiRes.status).toBe(200);
    } finally {
      await result.server?.close();
    }
  });
});
