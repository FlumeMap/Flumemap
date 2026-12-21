import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RawExprRef } from "../../languages/ts-js/parser.js";
import {
  compareAscii,
  type Edge,
  type EntryPointNode,
  type UnresolvedReference,
} from "../../schema.js";
import {
  resolveExportToFunctionId,
  resolveIdentifierToFunctionId,
  resolveMemberHandlerToFunctionId,
  type LinkableFileRecord,
} from "../../symbol-linker.js";
import type {
  FileRoleContext,
  FrameworkAdapter,
  FrameworkDetectionContext,
  FrameworkEmitContext,
} from "../types.js";

const APP_ROUTER_FILE_RE = /^(?:(.*?)\/)?(?:src\/)?app\/(.+)$/;
const ROUTE_GROUP_RE = /^\([^)]+\)$/;

const PAGE_FILE_RE = /^page\.(tsx?|jsx?|mjs|mts)$/;
const ROUTE_FILE_RE = /^route\.(tsx?|jsx?|mjs|mts)$/;
const LAYOUT_FILE_RE = /^layout\.(tsx?|jsx?|mjs|mts)$/;
const TEMPLATE_FILE_RE = /^template\.(tsx?|jsx?|mjs|mts)$/;
const LOADING_FILE_RE = /^loading\.(tsx?|jsx?|mjs|mts)$/;
const ERROR_FILE_RE = /^(global-)?error\.(tsx?|jsx?|mjs|mts)$/;
const NOT_FOUND_FILE_RE = /^not-found\.(tsx?|jsx?|mjs|mts)$/;
const MIDDLEWARE_FILE_RE = /(?:^|\/)(?:src\/)?(?:middleware|proxy)\.(tsx?|jsx?|mjs|mts)$/;

const HTTP_METHODS = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

interface ParsedAppRouterPath {
  routePath: string;
  fileName: string;
  slots: string[];
  isPrivate: boolean;
}

function parseAppRouterPath(relPath: string): ParsedAppRouterPath | null {
  const match = APP_ROUTER_FILE_RE.exec(relPath);
  if (!match) {
    return null;
  }
  const subPath = match[2]!;
  const parts = subPath.split("/");
  const fileName = parts.pop()!;
  const isPrivate = parts.some((seg) => seg.startsWith("_"));
  const slots: string[] = [];
  const urlSegments: string[] = [];
  for (const seg of parts) {
    if (seg.startsWith("@")) {
      slots.push(seg);
    } else if (ROUTE_GROUP_RE.test(seg)) {
      // Route groups `(group)` organize files without affecting the URL path.
      continue;
    } else {
      urlSegments.push(seg);
    }
  }
  const routePath = urlSegments.length === 0 ? "/" : `/${urlSegments.join("/")}`;
  return { routePath, fileName, slots, isPrivate };
}

function formatSlotAffix(slots: readonly string[]): {
  prefix: string;
  suffix: string;
} {
  if (slots.length === 0) {
    return { prefix: "", suffix: "" };
  }
  const joined = slots.join("/");
  return { prefix: `${joined}:`, suffix: ` (${joined})` };
}

function hasNextDependency(
  repoRoot: string,
  workspaceDirs: readonly string[],
): boolean {
  const dirs = workspaceDirs.length > 0 ? workspaceDirs : [""];
  for (const relDir of dirs) {
    const pkgPath = relDir
      ? join(repoRoot, relDir, "package.json")
      : join(repoRoot, "package.json");
    if (!existsSync(pkgPath)) {
      continue;
    }
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.dependencies?.next || pkg.devDependencies?.next) {
        return true;
      }
    } catch {
      // Ignore unreadable package.json files during framework detection.
    }
  }
  return false;
}

function hasNextConfig(
  repoRoot: string,
  workspaceDirs: readonly string[],
): boolean {
  const dirs = workspaceDirs.length > 0 ? workspaceDirs : [""];
  const configNames = [
    "next.config.js",
    "next.config.mjs",
    "next.config.ts",
    "next.config.cjs",
  ];
  for (const relDir of dirs) {
    for (const name of configNames) {
      const cfgPath = relDir
        ? join(repoRoot, relDir, name)
        : join(repoRoot, name);
      if (existsSync(cfgPath)) {
        return true;
      }
    }
  }
  return false;
}

function resolveHandlerExpr(
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  ref: RawExprRef,
): Array<{ fnId?: `fn:${string}`; isExternal: boolean }> {
  if (ref.kind === "inline_fn") {
    return record.fnBySymbol.has(ref.name)
      ? [{ fnId: `fn:${record.relPath}#${ref.name}`, isExternal: false }]
      : [{ isExternal: false }];
  }
  if (ref.kind === "identifier") {
    return [resolveIdentifierToFunctionId(allFileRecords, record, ref.name)];
  }
  if (ref.kind === "member") {
    return [
      resolveMemberHandlerToFunctionId(
        allFileRecords,
        record,
        ref.objectName,
        ref.memberName,
        ref.className,
      ),
    ];
  }
  if (ref.kind === "call") {
    const resolvedArgs = ref.args
      .flatMap((arg) => resolveHandlerExpr(allFileRecords, record, arg))
      .filter((res) => res.fnId !== undefined);
    if (resolvedArgs.length > 0) {
      return resolvedArgs;
    }
    return resolveHandlerExpr(allFileRecords, record, ref.callee);
  }
  return [{ isExternal: false }];
}

function collectExportedHttpMethods(record: LinkableFileRecord): string[] {
  const methods = new Set<string>();
  for (const exp of record.fragment.exports) {
    if (HTTP_METHODS.has(exp.exportedName)) {
      methods.add(exp.exportedName);
    }
  }
  for (const reexp of record.fragment.reexports ?? []) {
    if (HTTP_METHODS.has(reexp.exportedName)) {
      methods.add(reexp.exportedName);
    }
  }
  return [...methods].sort(compareAscii);
}

function resolveRouteMethodHandlers(
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  method: string,
): Array<{ fnId?: `fn:${string}`; isExternal: boolean }> {
  const directLocal = record.exportToLocal.get(method);
  if (directLocal !== undefined) {
    if (record.fnBySymbol.has(directLocal)) {
      return [{ fnId: `fn:${record.relPath}#${directLocal}`, isExternal: false }];
    }
    const initCall = record.fragment.callInits?.[directLocal];
    if (initCall) {
      return resolveHandlerExpr(allFileRecords, record, initCall);
    }
    return [resolveIdentifierToFunctionId(allFileRecords, record, directLocal)];
  }
  return [resolveExportToFunctionId(allFileRecords, record, method)];
}

function emitPageEntryPoint(
  parsed: ParsedAppRouterPath,
  record: LinkableFileRecord,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
): void {
  const { prefix, suffix } = formatSlotAffix(parsed.slots);
  const label = `PAGE ${parsed.routePath}${suffix}`;
  const entryPointId: `entry:${string}` = `entry:page:${prefix}${parsed.routePath}`;
  if (!entryPointNodes.has(entryPointId)) {
    entryPointNodes.set(entryPointId, {
      id: entryPointId,
      kind: "entry_point",
      parentId: record.fileId,
      label,
    });
  }
  const resolved = resolveExportToFunctionId(allFileRecords, record, "default");
  if (resolved.fnId) {
    addEdge({
      kind: "handles",
      from: entryPointId,
      to: resolved.fnId,
      order: 0,
    });
    return;
  }
  const defaultLocal = record.exportToLocal.get("default") ?? "default";
  const callInit = record.fragment.callInits?.[defaultLocal];
  if (callInit) {
    const resolvedFromCall = resolveHandlerExpr(allFileRecords, record, callInit);
    let order = 0;
    for (const item of resolvedFromCall) {
      if (item.fnId) {
        addEdge({
          kind: "handles",
          from: entryPointId,
          to: item.fnId,
          order: order++,
        });
      }
    }
    if (order > 0) {
      return;
    }
  }
  unresolved.push({
    kind: "route",
    from: record.fileId,
    codeSnippet: "export default",
    reason: resolved.isExternal ? "external" : "unresolvable",
  });
}

function emitRouteEntryPoints(
  parsed: ParsedAppRouterPath,
  record: LinkableFileRecord,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
): void {
  const methods = collectExportedHttpMethods(record);
  const { prefix, suffix } = formatSlotAffix(parsed.slots);
  for (const method of methods) {
    const label = `${method} ${parsed.routePath}${suffix}`;
    const entryPointId: `entry:${string}` = `entry:http:${prefix}${method} ${parsed.routePath}`;
    if (!entryPointNodes.has(entryPointId)) {
      entryPointNodes.set(entryPointId, {
        id: entryPointId,
        kind: "entry_point",
        parentId: record.fileId,
        label,
      });
    }
    const resolvedList = resolveRouteMethodHandlers(
      allFileRecords,
      record,
      method,
    );
    let order = 0;
    for (const resolved of resolvedList) {
      if (resolved.fnId) {
        addEdge({
          kind: "handles",
          from: entryPointId,
          to: resolved.fnId,
          order: order++,
        });
      } else {
        unresolved.push({
          kind: "route",
          from: record.fileId,
          codeSnippet: `${method} ${parsed.routePath}`,
          reason: resolved.isExternal ? "external" : "unresolvable",
        });
      }
    }
  }
}

function emitNextjsEntryPoints(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
): void {
  for (const record of fileRecords.values()) {
    const parsed = parseAppRouterPath(record.relPath);
    if (!parsed || parsed.isPrivate) {
      continue;
    }
    if (PAGE_FILE_RE.test(parsed.fileName)) {
      emitPageEntryPoint(
        parsed,
        record,
        allFileRecords,
        entryPointNodes,
        addEdge,
        unresolved,
      );
    } else if (ROUTE_FILE_RE.test(parsed.fileName)) {
      emitRouteEntryPoints(
        parsed,
        record,
        allFileRecords,
        entryPointNodes,
        addEdge,
        unresolved,
      );
    }
  }
}

function classifyNextjsFileRole(relPath: string): string | undefined {
  if (MIDDLEWARE_FILE_RE.test(relPath)) {
    return "middleware";
  }
  const parsed = parseAppRouterPath(relPath);
  if (!parsed) {
    return undefined;
  }
  if (parsed.isPrivate) {
    if (PAGE_FILE_RE.test(parsed.fileName) || ROUTE_FILE_RE.test(parsed.fileName)) {
      return /\.(tsx|jsx)$/.test(relPath) ? "component" : "unknown";
    }
    return undefined;
  }
  if (PAGE_FILE_RE.test(parsed.fileName)) {
    return "page_route";
  }
  if (ROUTE_FILE_RE.test(parsed.fileName)) {
    return "api_endpoint";
  }
  if (LAYOUT_FILE_RE.test(parsed.fileName) || TEMPLATE_FILE_RE.test(parsed.fileName)) {
    return "layout";
  }
  if (LOADING_FILE_RE.test(parsed.fileName)) {
    return "loading";
  }
  if (ERROR_FILE_RE.test(parsed.fileName)) {
    return "error";
  }
  if (NOT_FOUND_FILE_RE.test(parsed.fileName)) {
    return "not_found";
  }
  return undefined;
}

/** Next.js App Router `FrameworkAdapter` with canonical ID `"next"`. */
export const nextjsAppRouterAdapter: FrameworkAdapter = {
  id: "next",
  detect(ctx: FrameworkDetectionContext): boolean {
    if (ctx.fileRecords.size === 0) {
      return false;
    }
    const wsDirs = ctx.workspaceDirs ?? [];
    if (
      hasNextDependency(ctx.repoRoot, wsDirs) ||
      hasNextConfig(ctx.repoRoot, wsDirs)
    ) {
      return true;
    }
    for (const record of ctx.fileRecords.values()) {
      const parsed = parseAppRouterPath(record.relPath);
      if (
        parsed &&
        !parsed.isPrivate &&
        (PAGE_FILE_RE.test(parsed.fileName) ||
          ROUTE_FILE_RE.test(parsed.fileName) ||
          LAYOUT_FILE_RE.test(parsed.fileName))
      ) {
        return true;
      }
    }
    return false;
  },
  classifyRole(file: FileRoleContext): string | undefined {
    return classifyNextjsFileRole(file.relPath);
  },
  emit(ctx: FrameworkEmitContext): void {
    emitNextjsEntryPoints(
      ctx.fileRecords,
      ctx.allFileRecords ?? ctx.fileRecords,
      ctx.entryPointNodes,
      ctx.addEdge,
      ctx.unresolved,
    );
  },
};
