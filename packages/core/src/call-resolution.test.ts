import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph } from "./index.js";

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-call-test-"));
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

describe("JS/TS singleton call & external-chain resolution", () => {
  it("resolves named/default imported singletons and static class method calls into calls edges", async () => {
    const repo = createTempRepo({
      "src/services/user.service.ts": [
        "export class UserService {",
        "  findAll() { return []; }",
        "}",
        "export const userService = new UserService();",
      ].join("\n"),
      "src/services/auth.service.ts": [
        "class AuthService {",
        "  verify() { return true; }",
        "}",
        "export default new AuthService();",
      ].join("\n"),
      "src/utils/response.ts": [
        "export class ServiceResponse {",
        "  static success(data: unknown) { return data; }",
        "}",
      ].join("\n"),
      "src/controller.ts": [
        'import { userService } from "./services/user.service.js";',
        'import authService from "./services/auth.service.js";',
        'import { ServiceResponse } from "./utils/response.js";',
        "export function getUsers() {",
        "  authService.verify();",
        "  const users = userService.findAll();",
        "  return ServiceResponse.success(users);",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter((e) => e.kind === "calls");

    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/controller.ts#getUsers",
        to: "fn:src/services/auth.service.ts#AuthService.verify",
      },
      {
        kind: "calls",
        from: "fn:src/controller.ts#getUsers",
        to: "fn:src/services/user.service.ts#UserService.findAll",
      },
      {
        kind: "calls",
        from: "fn:src/controller.ts#getUsers",
        to: "fn:src/utils/response.ts#ServiceResponse.success",
      },
    ]);
    expect((graph.unresolved ?? []).filter((u) => u.kind === "call")).toEqual([]);
  });

  it("resolves this.prop.method() calls from class property initializers, constructor parameter types, and imported singletons", async () => {
    const repo = createTempRepo({
      "src/services/user.service.ts": [
        "export class UserService {",
        "  findAll() { return []; }",
        "}",
      ].join("\n"),
      "src/services/auth.service.ts": [
        "export class AuthService {",
        "  verify() { return true; }",
        "}",
      ].join("\n"),
      "src/services/ping.service.ts": [
        "class PingService {",
        "  ping() { return 'pong'; }",
        "}",
        "export const pingService = new PingService();",
      ].join("\n"),
      "src/controller.ts": [
        'import { UserService } from "./services/user.service.js";',
        'import { AuthService } from "./services/auth.service.js";',
        'import { pingService } from "./services/ping.service.js";',
        "export class UserController {",
        "  private userService = new UserService();",
        "  private pingSvc = pingService;",
        "  constructor(private readonly authService: AuthService) {}",
        "  getUsers() {",
        "    this.authService.verify();",
        "    this.pingSvc.ping();",
        "    return this.userService.findAll();",
        "  }",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter((e) => e.kind === "calls");

    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/controller.ts#UserController.getUsers",
        to: "fn:src/services/auth.service.ts#AuthService.verify",
      },
      {
        kind: "calls",
        from: "fn:src/controller.ts#UserController.getUsers",
        to: "fn:src/services/ping.service.ts#PingService.ping",
      },
      {
        kind: "calls",
        from: "fn:src/controller.ts#UserController.getUsers",
        to: "fn:src/services/user.service.ts#UserService.findAll",
      },
    ]);
    expect((graph.unresolved ?? []).filter((u) => u.kind === "call")).toEqual([]);
  });

  it("resolves destructured local object bindings (with and without aliases) into cross-file calls edges", async () => {
    const repo = createTempRepo({
      "src/controllers/user.controller.ts": [
        "class UserController {",
        "  getUsers() { return []; }",
        "  createUser() { return {}; }",
        "}",
        "export const userController = new UserController();",
      ].join("\n"),
      "src/routes.ts": [
        'import { userController } from "./controllers/user.controller.js";',
        "const { getUsers, createUser: create } = userController;",
        "export function run() {",
        "  getUsers();",
        "  create();",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter((e) => e.kind === "calls");

    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/routes.ts#run",
        to: "fn:src/controllers/user.controller.ts#UserController.createUser",
      },
      {
        kind: "calls",
        from: "fn:src/routes.ts#run",
        to: "fn:src/controllers/user.controller.ts#UserController.getUsers",
      },
    ]);
    expect((graph.unresolved ?? []).filter((u) => u.kind === "call")).toEqual([]);
  });

  it("maps anonymous export default function declarations and arrow functions so cross-file default imports resolve", async () => {
    const repo = createTempRepo({
      "src/handlers/ping.ts": "export default function () { return 'pong'; }",
      "src/handlers/health.ts": "export default () => 'ok';",
      "src/entry.ts": [
        'import ping from "./handlers/ping.js";',
        'import health from "./handlers/health.js";',
        "export function run() {",
        "  ping();",
        "  return health();",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const callEdges = graph.edges.filter((e) => e.kind === "calls");

    expect(callEdges).toEqual([
      {
        kind: "calls",
        from: "fn:src/entry.ts#run",
        to: "fn:src/handlers/health.ts#anonymous@L1:C16",
      },
      {
        kind: "calls",
        from: "fn:src/entry.ts#run",
        to: "fn:src/handlers/ping.ts#anonymous@L1:C16",
      },
    ]);
    expect((graph.unresolved ?? []).filter((u) => u.kind === "call")).toEqual([]);
  });

  it("classifies chained calls rooted on external packages or built-in globals as external instead of dynamic", async () => {
    const repo = createTempRepo({
      "src/schema.ts": [
        'import { z } from "zod";',
        'import type { Request, Response } from "express";',
        "export const UserSchema = z.object({",
        '  name: z.string().min(1).default("anon"),',
        "});",
        "export function sendOk(_req: Request, res: Response) {",
        '  const hex = Buffer.from("ok").toString("hex");',
        "  return res.status(200).send(hex);",
        "}",
        "export function unknownChain(cb: () => { run(): void }) {",
        "  return cb().run();",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const unresolvedCalls = (graph.unresolved ?? []).filter((u) => u.kind === "call");

    expect(unresolvedCalls).toEqual([
      {
        kind: "call",
        from: "file:src/schema.ts",
        codeSnippet: "z.object({",
        reason: "external",
        line: 3,
      },
      {
        kind: "call",
        from: "file:src/schema.ts",
        codeSnippet: "z.string()",
        reason: "external",
        line: 4,
      },
      {
        kind: "call",
        from: "file:src/schema.ts",
        codeSnippet: "z.string().min(1)",
        reason: "external",
        line: 4,
      },
      {
        kind: "call",
        from: "file:src/schema.ts",
        codeSnippet: 'z.string().min(1).default("anon")',
        reason: "external",
        line: 4,
      },
      {
        kind: "call",
        from: "fn:src/schema.ts#sendOk",
        codeSnippet: 'Buffer.from("ok").toString("hex")',
        reason: "external",
        line: 7,
      },
      {
        kind: "call",
        from: "fn:src/schema.ts#sendOk",
        codeSnippet: "res.status(200)",
        reason: "external",
        line: 8,
      },
      {
        kind: "call",
        from: "fn:src/schema.ts#sendOk",
        codeSnippet: "res.status(200).send(hex)",
        reason: "external",
        line: 8,
      },
      {
        kind: "call",
        from: "fn:src/schema.ts#unknownChain",
        codeSnippet: "cb()",
        reason: "dynamic",
        line: 11,
      },
      {
        kind: "call",
        from: "fn:src/schema.ts#unknownChain",
        codeSnippet: "cb().run()",
        reason: "dynamic",
        line: 11,
      },
    ]);
  });

  it("propagates external classification to local and cross-file bindings initialized from external factories or constructors", async () => {
    const repo = createTempRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "@/*": ["src/*"],
          },
        },
      }),
      "src/server.ts": [
        'import express from "express";',
        'import pino from "pino";',
        "export const app = express();",
        "export const logger = pino({ name: 'api' });",
        "export const router = express.Router();",
      ].join("\n"),
      "src/index.ts": [
        'import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";',
        'import { app, logger, router } from "@/server";',
        "const registry = new OpenAPIRegistry();",
        "export function start() {",
        "  app.listen(3000);",
        '  logger.info("started");',
        '  router.route("/health");',
        "  registry.registerPath({ method: 'get', path: '/health', responses: {} });",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const unresolvedCalls = (graph.unresolved ?? [])
      .filter((u) => u.kind === "call" && u.from === "fn:src/index.ts#start")
      .map((u) => ({ line: u.line, codeSnippet: u.codeSnippet, reason: u.reason }));

    expect(unresolvedCalls).toEqual([
      { line: 5, codeSnippet: "app.listen(3000)", reason: "external" },
      { line: 6, codeSnippet: 'logger.info("started")', reason: "external" },
      { line: 7, codeSnippet: 'router.route("/health")', reason: "external" },
      {
        line: 8,
        codeSnippet:
          "registry.registerPath({ method: 'get', path: '/health', responses: {} })",
        reason: "external",
      },
    ]);
  });

  it("uses each method's line and .method(...) snippet for multi-line chained calls while preserving single-line chains", async () => {
    const repo = createTempRepo({
      "src/db.ts": [
        'import { drizzle } from "drizzle-orm/node-postgres";',
        "const db = drizzle();",
        "export async function upsertCounter(counterSchema: unknown) {",
        "  return db",
        "    .insert(counterSchema)",
        "    .values({ count: 1 })",
        "    .returning();",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const unresolvedCalls = (graph.unresolved ?? [])
      .filter((u) => u.kind === "call" && u.from === "fn:src/db.ts#upsertCounter")
      .map((u) => ({ line: u.line, codeSnippet: u.codeSnippet, reason: u.reason }));

    expect(unresolvedCalls).toEqual([
      { line: 5, codeSnippet: ".insert(counterSchema)", reason: "external" },
      { line: 6, codeSnippet: ".values({ count: 1 })", reason: "external" },
      { line: 7, codeSnippet: ".returning()", reason: "external" },
    ]);
  });

  it("classifies calls to top-level const bindings initialized from external factory imports as external", async () => {
    const repo = createTempRepo({
      "src/middleware.ts": [
        'import { createRouteMatcher } from "@clerk/nextjs/server";',
        'import { getTranslations } from "next-intl/server";',
        'const isProtectedRoute = createRouteMatcher(["/dashboard(.*)"]);',
        'const t = getTranslations("common");',
        "export function handle(req: unknown) {",
        "  isProtectedRoute(req);",
        '  return t("hello");',
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const unresolvedCalls = (graph.unresolved ?? [])
      .filter((u) => u.kind === "call" && u.from === "fn:src/middleware.ts#handle")
      .map((u) => ({ line: u.line, codeSnippet: u.codeSnippet, reason: u.reason }));

    expect(unresolvedCalls).toEqual([
      { line: 6, codeSnippet: "isProtectedRoute(req)", reason: "external" },
      { line: 7, codeSnippet: 't("hello")', reason: "external" },
    ]);
  });
});
