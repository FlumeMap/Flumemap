import { describe, expect, it } from "vitest";
import { tokenizeCode, type CodeToken } from "./code-tokenizer.js";

function findTokens(lines: CodeToken[][], kind: CodeToken["kind"]): CodeToken[] {
  return lines.flat().filter((t) => t.kind === kind);
}

describe("tokenizeCode", () => {
  it("tokenizes keywords, strings, numbers, and line comments without dropping text", () => {
    const src = `export function add(a: number) {\n  // return sum\n  const msg = "hi";\n  return a + 42;\n}`;
    const lines = tokenizeCode(src);

    expect(lines.length).toBe(5);
    expect(lines.map((l) => l.map((t) => t.text).join("")).join("\n")).toBe(src);

    const keywords = findTokens(lines, "keyword").map((t) => t.text);
    expect(keywords).toContain("export");
    expect(keywords).toContain("function");
    expect(keywords).toContain("const");
    expect(keywords).toContain("return");

    expect(findTokens(lines, "comment").map((t) => t.text)).toEqual(["// return sum"]);
    expect(findTokens(lines, "string").map((t) => t.text)).toEqual(['"hi"']);
    expect(findTokens(lines, "number").map((t) => t.text)).toEqual(["42"]);
  });

  it("handles multi-line block comments across line boundaries", () => {
    const src = `/**\n * Summary line\n */\nconst x = 1;`;
    const lines = tokenizeCode(src);

    expect(findTokens(lines, "comment").map((t) => t.text)).toEqual([
      "/**",
      " * Summary line",
      " */",
    ]);
    expect(findTokens(lines, "keyword").map((t) => t.text)).toEqual(["const"]);
    expect(findTokens(lines, "number").map((t) => t.text)).toEqual(["1"]);
  });

  it("tags call tokens matching outgoing calls map with targetId", () => {
    const src = `const res = loadUser(id);\nconst other = helperFn(res);\nif (loadUser) { return loadUser; }`;
    const callTargets = new Map<string, string>([
      ["loadUser", "fn:src/users.ts#loadUser"],
    ]);
    const lines = tokenizeCode(src, callTargets);

    const calls = findTokens(lines, "call");
    expect(calls).toEqual([
      { kind: "call", text: "loadUser", targetId: "fn:src/users.ts#loadUser" },
    ]);
  });

  it("does not tag keywords, declarations, or member calls as call tokens", () => {
    const src = `function foo() {}\nif (cond) { obj.foo(); return foo(); }`;
    const callTargets = new Map<string, string>([
      ["if", "fn:bad.ts#if"],
      ["foo", "fn:ok.ts#foo"],
    ]);
    const lines = tokenizeCode(src, callTargets);

    expect(findTokens(lines, "call")).toEqual([
      { kind: "call", text: "foo", targetId: "fn:ok.ts#foo" },
    ]);
  });
});
