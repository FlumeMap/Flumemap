import { describe, expect, it } from "vitest";
import { extractScopeBindings } from "./scope-bindings.js";

describe("extractScopeBindings", () => {
  it("groups referenced imports, moduleVars, and globals while ignoring locals and property names", () => {
    const source = [
      'import express from "express";',
      'import { buildGreeting as greet, unusedHelper } from "../lib/greet.js";',
      'import type { Request } from "express";',
      'import * as path from "node:path";',
      "",
      "const PREFIX = \"msg:\";",
      "const unusedModuleVar = 42;",
      "",
      "export function handleHealth(req: Request, label: string): string {",
      "  const localVal = req.headers.host;",
      "  console.log(PREFIX, label, localVal, path.sep);",
      "  const obj = { label, extra: process.env.NODE_ENV };",
      "  const items = [1, 2].map((item) => item + PREFIX.length);",
      "  void obj;",
      "  void items;",
      '  return greet("world");',
      "}",
    ].join("\n");

    const bindings = extractScopeBindings(source, "src/routes/health.ts", 9, 17);

    expect(bindings).toEqual({
      imports: [
        { name: "greet", specifier: "../lib/greet.js" },
        { name: "path", specifier: "node:path" },
      ],
      moduleVars: ["PREFIX"],
      globals: ["console", "process"],
    });
  });

  it("ignores identifiers shadowed by parameters or inner block declarations", () => {
    const source = [
      'import { token } from "./auth.js";',
      "const count = 10;",
      "",
      "export function shadowed(token: string): number {",
      "  const count = 1;",
      "  return token.length + count;",
      "}",
      "",
      "export function outer(): string {",
      "  try {",
      "    return String(count);",
      "  } catch (err) {",
      "    return String(err);",
      "  }",
      "}",
    ].join("\n");

    expect(extractScopeBindings(source, "src/shadow.ts", 4, 7)).toEqual({
      imports: [],
      moduleVars: [],
      globals: [],
    });

    expect(extractScopeBindings(source, "src/shadow.ts", 9, 15)).toEqual({
      imports: [],
      moduleVars: ["count"],
      globals: ["String"],
    });
  });

  it("ignores type-only references and handles TSX files", () => {
    const source = [
      'import React from "react";',
      'import type { FC } from "react";',
      'import { Badge } from "./Badge.js";',
      "const TITLE = \"Status\";",
      "",
      "export const Panel: FC<{ ok: boolean }> = ({ ok }) => {",
      "  return <Badge label={TITLE} active={ok} />;",
      "};",
    ].join("\n");

    expect(extractScopeBindings(source, "src/Panel.tsx", 6, 8)).toEqual({
      imports: [{ name: "Badge", specifier: "./Badge.js" }],
      moduleVars: ["TITLE"],
      globals: [],
    });
  });
});
