import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph, OxcLanguageParser, type LanguageParser } from "./index.js";

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-tsmorph-test-"));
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

describe('buildGraph with resolveAmbiguous: "ts-morph"', () => {
  it("leaves class-instance and interface-typed calls unresolved by default, and resolves them when ts-morph is enabled", async () => {
    const repo = createTempRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
        },
      }),
      "src/services/user.service.ts": [
        "export interface Greeter {",
        "  greet(name: string): string;",
        "}",
        "export class ConsoleGreeter implements Greeter {",
        "  greet(name: string): string {",
        "    return `Hello ${name}`;",
        "  }",
        "}",
        "export class UserService {",
        "  getUser(): string {",
        '    return "alice";',
        "  }",
        "}",
      ].join("\n"),
      "src/handler.ts": [
        'import { ConsoleGreeter, type Greeter, UserService } from "./services/user.service.js";',
        "export function handleRequest(greeter: Greeter) {",
        "  const svc = new UserService();",
        "  const user = svc.getUser();",
        "  return greeter.greet(user);",
        "}",
        "export function boot() {",
        "  return handleRequest(new ConsoleGreeter());",
        "}",
      ].join("\n"),
      "src/unrelated.ts": "export const answer = 42;",
    });

    const defaultGraph = await buildGraph(repo, { useCache: false });
    expect(
      defaultGraph.unresolved?.filter((u) => u.kind === "call"),
    ).toEqual([
      {
        kind: "call",
        from: "fn:src/handler.ts#handleRequest",
        codeSnippet: "svc.getUser()",
        reason: "dynamic",
        line: 4,
      },
      {
        kind: "call",
        from: "fn:src/handler.ts#handleRequest",
        codeSnippet: "greeter.greet(user)",
        reason: "dynamic",
        line: 5,
      },
    ]);

    const resolvedGraph = await buildGraph(repo, {
      useCache: false,
      resolveAmbiguous: "ts-morph",
    });

    const callsEdges = resolvedGraph.edges.filter((e) => e.kind === "calls");
    expect(callsEdges).toContainEqual({
      kind: "calls",
      from: "fn:src/handler.ts#handleRequest",
      to: "fn:src/services/user.service.ts#UserService.getUser",
    });
    expect(callsEdges).toContainEqual({
      kind: "calls",
      from: "fn:src/handler.ts#handleRequest",
      to: "fn:src/services/user.service.ts#ConsoleGreeter.greet",
    });

    expect(
      resolvedGraph.unresolved?.filter((u) => u.kind === "call"),
    ).toEqual([]);
  });

  it("populates missing FunctionNode signature and jsdoc via ts-morph fallback", async () => {
    const repo = createTempRepo({
      "src/math.ts": [
        "/** Add two numbers. */",
        "export function add(a: number, b: number): number {",
        "  return a + b;",
        "}",
      ].join("\n"),
    });

    const oxc = new OxcLanguageParser();
    const parserWithoutMetadata: LanguageParser = {
      extensions: oxc.extensions,
      parseFile(filePath, source) {
        const frag = oxc.parseFile(filePath, source);
        return {
          ...frag,
          functions: frag.functions.map(({ signature: _s, jsdoc: _j, ...rest }) => rest),
        };
      },
    };

    const graph = await buildGraph(repo, {
      useCache: false,
      parsers: [parserWithoutMetadata],
      resolveAmbiguous: "ts-morph",
    });

    const addFn = graph.nodes.find((n) => n.id === "fn:src/math.ts#add");
    expect(addFn).toMatchObject({
      signature: "function add(a: number, b: number): number",
      jsdoc: "Add two numbers.",
    });
  });
});
