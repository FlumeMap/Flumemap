import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseGraph } from "@traceflow/core/schema";
import { afterEach, describe, expect, it } from "vitest";
import { parseRepo } from "./parse.js";

const tempDirs: string[] = [];

function createFixtureRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-cli-parse-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, "src", "math.ts"),
    `/** Add two numbers together. */
export function add(a: number, b: number): number {
  return a + b;
}
`,
    "utf8",
  );
  writeFileSync(
    join(dir, "src", "app.ts"),
    `import { add } from "./math.js";

export function run(): number {
  return add(1, 2);
}
`,
    "utf8",
  );
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseRepo", () => {
  it("writes .traceflow/graph.json and .traceflow/traceflow.d.ts headlessly", async () => {
    const repoDir = createFixtureRepo();

    const result = await parseRepo(repoDir);

    const graphPath = join(repoDir, ".traceflow", "graph.json");
    const dtsPath = join(repoDir, ".traceflow", "traceflow.d.ts");

    expect(result.graphPath).toBe(graphPath);
    expect(result.dtsPath).toBe(dtsPath);
    expect(existsSync(graphPath)).toBe(true);
    expect(existsSync(dtsPath)).toBe(true);

    const parsed = parseGraph(JSON.parse(readFileSync(graphPath, "utf8")));
    expect(parsed.metadata.filesFound).toBe(2);
    expect(parsed.metadata.filesParsed).toBe(2);

    const addFn = parsed.nodes.find(
      (n) => n.kind === "function" && n.id === "fn:src/math.ts#add",
    );
    expect(addFn).toMatchObject({
      kind: "function",
      jsdoc: "Add two numbers together.",
      signature: "function add(a: number, b: number): number",
    });

    const dts = readFileSync(dtsPath, "utf8");
    expect(dts).toContain("declare const g:");
    for (const method of [
      "entries",
      "find",
      "callers",
      "deps",
      "paths",
      "cycles",
      "blastRadius",
      "hubs",
    ]) {
      expect(dts).toContain(`${method}(`);
    }
  });
});
