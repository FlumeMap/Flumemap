import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "./server.js";

const tempDirs: string[] = [];
const runningServers: RunningServer[] = [];

function createFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-source-api-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "src", "lib"), { recursive: true });
  mkdirSync(join(dir, "src", "routes"), { recursive: true });

  writeFileSync(
    join(dir, "src", "lib", "greet.ts"),
    [
      "export function buildGreeting(name: string): string {",
      "  return `Hello, ${name}`;",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  writeFileSync(
    join(dir, "src", "routes", "health.ts"),
    [
      'import { buildGreeting } from "../lib/greet.js";',
      "",
      'const DEFAULT_NAME = "world";',
      "",
      "export function handleHealth(): string {",
      "  console.log(DEFAULT_NAME);",
      "  return buildGreeting(DEFAULT_NAME);",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  // Create a >1 MB generated file to verify the size cap.
  writeFileSync(
    join(dir, "src", "huge.ts"),
    `export const BIG = "${"a".repeat(1024 * 1024 + 64)}";\n`,
    "utf8",
  );

  return dir;
}

afterEach(async () => {
  await Promise.all(runningServers.splice(0).map((s) => s.close()));
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("GET /api/source", () => {
  it("returns the full file content and lineCount when start/end are omitted", async () => {
    const repoDir = createFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    const res = await fetch(`${server.url}/api/source?file=src/lib/greet.ts`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      file: string;
      startLine: number;
      endLine: number;
      content: string;
      lineCount: number;
      scopeBindings?: unknown;
    };
    expect(body.file).toBe("src/lib/greet.ts");
    expect(body.startLine).toBe(1);
    expect(body.lineCount).toBe(4);
    expect(body.endLine).toBe(4);
    expect(body.content).toContain("export function buildGreeting");
    expect(body.scopeBindings).toBeUndefined();
  });

  it("returns a function line slice with AST scopeBindings when start/end are provided", async () => {
    const repoDir = createFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    const res = await fetch(
      `${server.url}/api/source?file=src/routes/health.ts&start=5&end=8`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      file: string;
      startLine: number;
      endLine: number;
      content: string;
      lineCount: number;
      scopeBindings: {
        imports: Array<{ name: string; specifier: string }>;
        moduleVars: string[];
        globals: string[];
      };
    };
    expect(body.file).toBe("src/routes/health.ts");
    expect(body.startLine).toBe(5);
    expect(body.endLine).toBe(8);
    expect(body.lineCount).toBe(9);
    expect(body.content).toBe(
      [
        "export function handleHealth(): string {",
        "  console.log(DEFAULT_NAME);",
        "  return buildGreeting(DEFAULT_NAME);",
        "}",
      ].join("\n"),
    );
    expect(body.scopeBindings).toEqual({
      imports: [{ name: "buildGreeting", specifier: "../lib/greet.js" }],
      moduleVars: ["DEFAULT_NAME"],
      globals: ["console"],
    });
  });

  it("rejects missing file param, path traversal, absolute escapes, and symlink escapes", async () => {
    const repoDir = createFixture();
    const outsideDir = mkdtempSync(join(tmpdir(), "flumemap-outside-"));
    tempDirs.push(outsideDir);
    const secretFile = join(outsideDir, "secret.ts");
    writeFileSync(secretFile, "export const secret = 1;\n", "utf8");
    symlinkSync(secretFile, join(repoDir, "src", "escape-link.ts"));

    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    const missingParam = await fetch(`${server.url}/api/source`);
    expect(missingParam.status).toBe(400);

    const traversal = await fetch(
      `${server.url}/api/source?file=${encodeURIComponent("../outside.ts")}`,
    );
    expect([400, 403]).toContain(traversal.status);

    const absolute = await fetch(
      `${server.url}/api/source?file=${encodeURIComponent(secretFile)}`,
    );
    expect([400, 403]).toContain(absolute.status);

    const symlinkEscape = await fetch(
      `${server.url}/api/source?file=src/escape-link.ts`,
    );
    expect(symlinkEscape.status).toBe(403);
  });

  it("returns 404 for missing files and 413 for files exceeding 1 MB", async () => {
    const repoDir = createFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    const missing = await fetch(`${server.url}/api/source?file=src/does-not-exist.ts`);
    expect(missing.status).toBe(404);

    const tooLarge = await fetch(`${server.url}/api/source?file=src/huge.ts`);
    expect(tooLarge.status).toBe(413);
    const errBody = (await tooLarge.json()) as { error: string };
    expect(errBody.error.toLowerCase()).toContain("1 mb");
  });

  it("invalidates cache when a file is modified on disk", async () => {
    const repoDir = createFixture();
    const server = await startServer({ cwd: repoDir, port: 0, open: false });
    runningServers.push(server);

    const first = await fetch(`${server.url}/api/source?file=src/lib/greet.ts`);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { content: string };
    expect(firstBody.content).toContain("Hello");

    writeFileSync(
      join(repoDir, "src", "lib", "greet.ts"),
      "export function buildGreeting(): string { return 'Hi!'; }\n",
      "utf8",
    );

    const second = await fetch(`${server.url}/api/source?file=src/lib/greet.ts`);
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { content: string };
    expect(secondBody.content).toContain("Hi!");
  });
});
