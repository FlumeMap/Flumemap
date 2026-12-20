import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildGraph } from "./index.js";

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "traceflow-express-test-"));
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

describe("Express route, mount & handler completeness", () => {
  it("names class arrow-function and function-expression properties as ClassName.propName", async () => {
    const repo = createTempRepo({
      "src/controller.ts": [
        "export class UserController {",
        "  public getUsers = async () => {",
        "    return this.formatUsers();",
        "  };",
        "  private formatUsers = function () {",
        "    return [];",
        "  };",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const fnNodes = graph.nodes.filter((n) => n.kind === "function");

    expect(fnNodes.map((n) => n.id)).toEqual([
      "fn:src/controller.ts#UserController.formatUsers",
      "fn:src/controller.ts#UserController.getUsers",
    ]);
    expect(fnNodes.every((n) => !n.isAnonymous)).toBe(true);
    expect(graph.edges.filter((e) => e.kind === "calls")).toEqual([
      {
        kind: "calls",
        from: "fn:src/controller.ts#UserController.getUsers",
        to: "fn:src/controller.ts#UserController.formatUsers",
      },
    ]);
  });

  it("resolves dotted controller/object handlers, this.method, and .bind(...) handlers into handles edges", async () => {
    const repo = createTempRepo({
      "src/controllers/user.ts": [
        "class UserController {",
        "  public getUsers = async () => {};",
        "  public createUser() {}",
        "}",
        "export const userController = new UserController();",
      ].join("\n"),
      "src/controllers/health.ts": [
        "export const healthController = {",
        "  check: () => 'ok',",
        "  ready() { return true; },",
        "};",
      ].join("\n"),
      "src/controllers/inlineClassRouter.ts": [
        'import { Router } from "express";',
        "export class ItemController {",
        "  public router = Router();",
        "  register() {",
        '    this.router.get("/items", this.list);',
        '    this.router.post("/items", this.create.bind(this));',
        "  }",
        "  list() {}",
        "  create() {}",
        "}",
      ].join("\n"),
      "src/routes.ts": [
        'import { Router } from "express";',
        'import { userController } from "./controllers/user.js";',
        'import { healthController } from "./controllers/health.js";',
        "const router = Router();",
        'router.get("/users", userController.getUsers);',
        'router.post("/users", userController.createUser.bind(userController));',
        'router.get("/health", healthController.check);',
        'router.get("/ready", healthController.ready);',
        "export { router };",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const handlesEdges = graph.edges.filter((e) => e.kind === "handles");

    expect(handlesEdges).toEqual([
      {
        kind: "handles",
        from: "entry:http:GET /health",
        to: "fn:src/controllers/health.ts#healthController.check",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /items",
        to: "fn:src/controllers/inlineClassRouter.ts#ItemController.list",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /ready",
        to: "fn:src/controllers/health.ts#healthController.ready",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /users",
        to: "fn:src/controllers/user.ts#UserController.getUsers",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:POST /items",
        to: "fn:src/controllers/inlineClassRouter.ts#ItemController.create",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:POST /users",
        to: "fn:src/controllers/user.ts#UserController.createUser",
        order: 0,
      },
    ]);
  });

  it("unwraps asyncHandler(...), middleware factory calls, and nested middleware arrays into ordered handles edges", async () => {
    const repo = createTempRepo({
      "src/middleware/validate.ts": [
        "export function validateRequest(_schema: unknown) {",
        "  return () => {};",
        "}",
        "export function authMiddleware() {}",
        "export function asyncHandler(fn: unknown) {",
        "  return fn;",
        "}",
      ].join("\n"),
      "src/controllers/user.ts": [
        "class UserController {",
        "  public getUsers = async () => {};",
        "}",
        "export const userController = new UserController();",
      ].join("\n"),
      "src/routes.ts": [
        'import { Router } from "express";',
        'import { asyncHandler, authMiddleware, validateRequest } from "./middleware/validate.js";',
        'import { userController } from "./controllers/user.js";',
        "const GetUserSchema = {};",
        "const router = Router();",
        'router.get("/users", [authMiddleware, [validateRequest(GetUserSchema), asyncHandler(userController.getUsers)]]);',
        'router.post("/users", asyncHandler(async () => {}));',
        "export { router };",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const handlesEdges = graph.edges.filter((e) => e.kind === "handles");

    expect(handlesEdges).toEqual([
      {
        kind: "handles",
        from: "entry:http:GET /users",
        to: "fn:src/controllers/user.ts#UserController.getUsers",
        order: 2,
      },
      {
        kind: "handles",
        from: "entry:http:GET /users",
        to: "fn:src/middleware/validate.ts#authMiddleware",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /users",
        to: "fn:src/middleware/validate.ts#validateRequest",
        order: 1,
      },
      {
        kind: "handles",
        from: "entry:http:POST /users",
        to: "fn:src/routes.ts#anonymous@L7:C36",
        order: 0,
      },
    ]);
  });

  it("extracts chained router.route().get().post(), 1-arg app.use(), and mergeParams sub-router prefixes", async () => {
    const repo = createTempRepo({
      "src/app.ts": [
        'import express from "express";',
        'import { apiRouter } from "./routes/api.js";',
        "export function errorHandler() {}",
        "const app = express();",
        "app.use(apiRouter);",
        "app.use(errorHandler);",
        "export { app };",
      ].join("\n"),
      "src/routes/api.ts": [
        'import { Router } from "express";',
        'import { postsRouter } from "./posts.js";',
        "export const apiRouter = Router();",
        "export function requireAuth() {}",
        "export function getUsers() {}",
        "export function createUser() {}",
        'apiRouter.route("/users").all(requireAuth).get(getUsers).post(createUser);',
        'apiRouter.use("/users/:userId/posts", postsRouter);',
      ].join("\n"),
      "src/routes/posts.ts": [
        'import { Router } from "express";',
        "export const postsRouter = Router({ mergeParams: true });",
        "export function listPosts() {}",
        "export function getPost() {}",
        'postsRouter.route("/").get(listPosts);',
        'postsRouter.get("/:postId", getPost);',
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const entryPoints = graph.nodes.filter((n) => n.kind === "entry_point");

    expect(entryPoints.map((e) => e.id)).toEqual([
      "entry:http:ALL /users",
      "entry:http:GET /users",
      "entry:http:GET /users/:userId/posts",
      "entry:http:GET /users/:userId/posts/:postId",
      "entry:http:POST /users",
      "entry:http:USE /",
    ]);

    const handlesEdges = graph.edges.filter((e) => e.kind === "handles");
    expect(handlesEdges).toEqual([
      {
        kind: "handles",
        from: "entry:http:ALL /users",
        to: "fn:src/routes/api.ts#requireAuth",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /users",
        to: "fn:src/routes/api.ts#getUsers",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /users/:userId/posts",
        to: "fn:src/routes/posts.ts#listPosts",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /users/:userId/posts/:postId",
        to: "fn:src/routes/posts.ts#getPost",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:POST /users",
        to: "fn:src/routes/api.ts#createUser",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:USE /",
        to: "fn:src/app.ts#errorHandler",
        order: 0,
      },
    ]);

    const callUnresolved = (graph.unresolved ?? []).filter(
      (u) => u.kind === "call" && u.codeSnippet.includes(".route("),
    );
    expect(callUnresolved).toEqual([]);
  });

  it("links express-typescript-small-style router -> middleware factory -> controller -> service end-to-end", async () => {
    const repo = createTempRepo({
      "src/server.ts": [
        'import express from "express";',
        'import { userRouter } from "./api/user/userRouter.js";',
        'import errorHandler from "./common/middleware/errorHandler.js";',
        "const app = express();",
        'app.use("/users", userRouter);',
        "app.use(errorHandler());",
        "export { app };",
      ].join("\n"),
      "src/api/user/userRouter.ts": [
        'import { Router } from "express";',
        'import { validateRequest } from "../../common/utils/httpHandlers.js";',
        'import { userController } from "./userController.js";',
        "const GetUserSchema = {};",
        "export const userRouter = Router();",
        'userRouter.get("/", userController.getUsers);',
        'userRouter.get("/:id", validateRequest(GetUserSchema), userController.getUser);',
      ].join("\n"),
      "src/api/user/userController.ts": [
        'import { findAllUsers, findUserById } from "./userService.js";',
        "class UserController {",
        "  public getUsers = async () => {",
        "    return findAllUsers();",
        "  };",
        "  public getUser = async () => {",
        "    return findUserById();",
        "  };",
        "}",
        "export const userController = new UserController();",
      ].join("\n"),
      "src/api/user/userService.ts": [
        "export function findAllUsers() { return []; }",
        "export function findUserById() { return null; }",
      ].join("\n"),
      "src/common/utils/httpHandlers.ts": [
        "export function validateRequest(_schema: unknown) {",
        "  return () => {};",
        "}",
      ].join("\n"),
      "src/common/middleware/errorHandler.ts": [
        "export default function errorHandler() {",
        "  return () => {};",
        "}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });

    expect(
      graph.nodes.filter((n) => n.kind === "entry_point").map((n) => n.id),
    ).toEqual(["entry:http:GET /users", "entry:http:GET /users/:id"]);

    expect(graph.edges.filter((e) => e.kind === "handles")).toEqual([
      {
        kind: "handles",
        from: "entry:http:GET /users",
        to: "fn:src/api/user/userController.ts#UserController.getUsers",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /users/:id",
        to: "fn:src/api/user/userController.ts#UserController.getUser",
        order: 1,
      },
      {
        kind: "handles",
        from: "entry:http:GET /users/:id",
        to: "fn:src/common/utils/httpHandlers.ts#validateRequest",
        order: 0,
      },
    ]);

    expect(graph.edges.filter((e) => e.kind === "calls")).toEqual([
      {
        kind: "calls",
        from: "file:src/api/user/userRouter.ts",
        to: "fn:src/common/utils/httpHandlers.ts#validateRequest",
      },
      {
        kind: "calls",
        from: "file:src/server.ts",
        to: "fn:src/common/middleware/errorHandler.ts#errorHandler",
      },
      {
        kind: "calls",
        from: "fn:src/api/user/userController.ts#UserController.getUser",
        to: "fn:src/api/user/userService.ts#findUserById",
      },
      {
        kind: "calls",
        from: "fn:src/api/user/userController.ts#UserController.getUsers",
        to: "fn:src/api/user/userService.ts#findAllUsers",
      },
    ]);
  });

  it("emits USE / Entry Point and handles edge for 1-arg app.use(errorHandler) middleware mount", async () => {
    const repo = createTempRepo({
      "src/server.ts": [
        'import express from "express";',
        'import { errorHandler } from "./middleware/errorHandler.js";',
        "const app = express();",
        "app.use(errorHandler);",
        "app.use(errorHandler);",
        "export { app };",
      ].join("\n"),
      "src/middleware/errorHandler.ts": [
        "export function errorHandler() {}",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });

    expect(
      graph.nodes.filter((n) => n.kind === "entry_point"),
    ).toEqual([
      {
        id: "entry:http:USE /",
        kind: "entry_point",
        parentId: "file:src/server.ts",
        label: "USE /",
      },
    ]);

    expect(graph.edges.filter((e) => e.kind === "handles")).toEqual([
      {
        kind: "handles",
        from: "entry:http:USE /",
        to: "fn:src/middleware/errorHandler.ts#errorHandler",
        order: 0,
      },
    ]);
  });

  it("does not misclassify HTTP client calls with slash-prefixed paths as Express Entry Points", async () => {
    const repo = createTempRepo({
      "src/client/upload.ts": [
        'import { api } from "./httpClient.js";',
        "export async function uploadFile(formData: unknown) {",
        "  return api.post('/ai/files', formData);",
        "}",
        "export async function enableTfa(payload: unknown) {",
        "  return api.post('/users/me/tfa/enable', payload);",
        "}",
        "export async function fetchMe(params: unknown) {",
        "  return api.get('/users/me', params);",
        "}",
      ].join("\n"),
      "src/client/httpClient.ts": [
        "export const api = {",
        "  post: (_url: string, _body: unknown) => Promise.resolve(),",
        "  get: (_url: string, _params: unknown) => Promise.resolve(),",
        "};",
      ].join("\n"),
      "src/app.ts": [
        'import express from "express";',
        'import { usersRouter } from "./routes/users.js";',
        'import { chainedRouter } from "./routes/chained.js";',
        "const app = express();",
        'app.use("/users", usersRouter);',
        'app.use("/account", chainedRouter);',
        "export { app };",
      ].join("\n"),
      "src/routes/users.ts": [
        'import { Router } from "express";',
        "export const usersRouter = Router();",
        "export function listUsers() {}",
        'usersRouter.get("/", listUsers);',
      ].join("\n"),
      "src/routes/chained.ts": [
        'import express from "express";',
        "export const chainedRouter = express.Router();",
        "export function getProfile() {}",
        'chainedRouter.route("/profile").get(getProfile);',
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });

    const entryPoints = graph.nodes.filter((n) => n.kind === "entry_point");
    expect(entryPoints.map((e) => e.id)).toEqual([
      "entry:http:GET /account/profile",
      "entry:http:GET /users",
    ]);

    expect(graph.edges.filter((e) => e.kind === "handles")).toEqual([
      {
        kind: "handles",
        from: "entry:http:GET /account/profile",
        to: "fn:src/routes/chained.ts#getProfile",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:GET /users",
        to: "fn:src/routes/users.ts#listUsers",
        order: 0,
      },
    ]);

    const uploadFileNode = graph.nodes.find(
      (n) => n.id === "file:src/client/upload.ts",
    );
    expect(uploadFileNode).toMatchObject({ kind: "file", role: "unknown" });
  });

  it("links exported and file-local wrapped Express handlers (e.g. asyncHandler) as ordered handles edges", async () => {
    const repo = createTempRepo({
      "src/util.ts": [
        "export function asyncHandler(fn: unknown) {",
        "  return fn;",
        "}",
      ].join("\n"),
      "src/handlers.ts": [
        'import { asyncHandler } from "./util.js";',
        "export const respond = asyncHandler(async (_req: unknown, _res: unknown) => {",
        "  return 'ok';",
        "});",
      ].join("\n"),
      "src/routes.ts": [
        'import { Router } from "express";',
        'import { asyncHandler } from "./util.js";',
        'import { respond } from "./handlers.js";',
        "const readHandler = asyncHandler(async (_req: unknown, _res: unknown) => {",
        "  return 'data';",
        "});",
        "const router = Router();",
        'router.get("/items", readHandler, respond);',
        "export { router };",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });

    expect(graph.edges.filter((e) => e.kind === "handles")).toEqual([
      {
        kind: "handles",
        from: "entry:http:GET /items",
        to: "fn:src/handlers.ts#respond",
        order: 1,
      },
      {
        kind: "handles",
        from: "entry:http:GET /items",
        to: "fn:src/routes.ts#readHandler",
        order: 0,
      },
    ]);
  });

  it("emits a SEARCH HTTP Entry Point with ordered handles edges for router.search()", async () => {
    const repo = createTempRepo({
      "src/routes.ts": [
        'import { Router } from "express";',
        "function auth() {}",
        "function searchUsers() {}",
        "const router = Router();",
        'router.search("/users", auth, searchUsers);',
        "export { router };",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });

    expect(
      graph.nodes.filter((n) => n.kind === "entry_point").map((n) => n.id),
    ).toEqual(["entry:http:SEARCH /users"]);

    expect(graph.edges.filter((e) => e.kind === "handles")).toEqual([
      {
        kind: "handles",
        from: "entry:http:SEARCH /users",
        to: "fn:src/routes.ts#auth",
        order: 0,
      },
      {
        kind: "handles",
        from: "entry:http:SEARCH /users",
        to: "fn:src/routes.ts#searchUsers",
        order: 1,
      },
    ]);
  });

  it("distinguishes multiple unresolved handlers on the same route line", async () => {
    const repo = createTempRepo({
      "src/routes.ts": [
        'import { Router } from "express";',
        "const router = Router();",
        'router.get("/items", missingAuth, missingController.list);',
        "export { router };",
      ].join("\n"),
    });

    const graph = await buildGraph(repo, { useCache: false });
    const routeUnresolved = (graph.unresolved ?? []).filter(
      (u) => u.kind === "route",
    );

    expect(routeUnresolved).toHaveLength(2);
    expect(routeUnresolved[0]?.line).toBe(3);
    expect(routeUnresolved[1]?.line).toBe(3);
    expect(routeUnresolved[0]?.codeSnippet).toContain("[missingAuth]");
    expect(routeUnresolved[1]?.codeSnippet).toContain(
      "[missingController.list]",
    );
    expect(routeUnresolved[0]?.codeSnippet).not.toBe(
      routeUnresolved[1]?.codeSnippet,
    );
  });
});
