import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ParsedFileFragment } from "../../languages/ts-js/parser.js";
import {
  compareAscii,
  type Edge,
  type EntryPointNode,
  type UnresolvedReference,
} from "../../schema.js";
import {
  resolveExportToFunctionId,
  resolveIdentifierToFunctionId,
  type LinkableFileRecord,
} from "../../symbol-linker.js";
import { hasPackageDependency, resolveHandlerRef } from "../shared.js";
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
      return resolveHandlerRef(allFileRecords, record, initCall);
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
    const resolvedFromCall = resolveHandlerRef(allFileRecords, record, callInit);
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

const USE_SERVER_DIRECTIVE = "use server";

function hasFileLevelUseServer(fragment: ParsedFileFragment): boolean {
  return (
    fragment.directives?.some(
      (d) => d.symbol === null && d.value === USE_SERVER_DIRECTIVE,
    ) ?? false
  );
}

function emitServerActionEntryPoints(
  record: LinkableFileRecord,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
): void {
  const emittedFnIds = new Set<string>();
  const fileLevel = hasFileLevelUseServer(record.fragment);

  if (fileLevel) {
    const sortedExports = [...record.fragment.exports].sort((a, b) =>
      compareAscii(a.exportedName, b.exportedName),
    );
    for (const exp of sortedExports) {
      let fnIds: Array<`fn:${string}`> = [];
      const localFn = record.fnBySymbol.get(exp.localName);
      if (localFn) {
        if (!localFn.isAsync) {
          continue;
        }
        fnIds = [`fn:${record.relPath}#${exp.localName}`];
      } else {
        const initCall = record.fragment.callInits?.[exp.localName];
        if (initCall) {
          // Only same-file targets can be defined as actions inside a `"use server"` file.
          fnIds = resolveHandlerRef(allFileRecords, record, initCall)
            .map((r) => r.fnId)
            .filter(
              (id): id is `fn:${string}` =>
                id !== undefined && id.startsWith(`fn:${record.relPath}#`),
            );
        }
      }
      if (fnIds.length === 0) {
        continue;
      }
      const entryPointId: `entry:${string}` = `entry:action:${record.relPath}#${exp.exportedName}`;
      if (!entryPointNodes.has(entryPointId)) {
        entryPointNodes.set(entryPointId, {
          id: entryPointId,
          kind: "entry_point",
          parentId: record.fileId,
          label: `ACTION ${exp.exportedName}`,
        });
      }
      fnIds.forEach((fnId, order) => {
        emittedFnIds.add(fnId);
        addEdge({
          kind: "handles",
          from: entryPointId,
          to: fnId,
          order,
        });
      });
    }
  }

  for (const directive of record.fragment.directives ?? []) {
    if (directive.value !== USE_SERVER_DIRECTIVE || directive.symbol === null) {
      continue;
    }
    const fn = record.fnBySymbol.get(directive.symbol);
    // Next.js only treats `"use server"` as a Server Action inside an `async` function body.
    if (!fn || !fn.isAsync) {
      continue;
    }
    const fnId: `fn:${string}` = `fn:${record.relPath}#${fn.symbol}`;
    if (emittedFnIds.has(fnId)) {
      continue;
    }
    let actionName = fn.isAnonymous ? `<anon>@${fn.startLine}` : fn.symbol;
    let entryPointId: `entry:${string}` = `entry:action:${record.relPath}#${actionName}`;
    if (entryPointNodes.has(entryPointId)) {
      const colMatch = /:C(\d+)$/.exec(fn.symbol);
      actionName = colMatch ? `${actionName}:${colMatch[1]}` : fn.symbol;
      entryPointId = `entry:action:${record.relPath}#${actionName}`;
    }
    entryPointNodes.set(entryPointId, {
      id: entryPointId,
      kind: "entry_point",
      parentId: record.fileId,
      label: `ACTION ${actionName}`,
    });
    emittedFnIds.add(fnId);
    addEdge({
      kind: "handles",
      from: entryPointId,
      to: fnId,
      order: 0,
    });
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
    // Emit Server Actions for all files, including `lib/` and `_`-prefixed private folders.
    emitServerActionEntryPoints(record, allFileRecords, entryPointNodes, addEdge);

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

function classifyNextjsFileRole(file: FileRoleContext): string | undefined {
  const { relPath, fragment } = file;
  if (hasFileLevelUseServer(fragment)) {
    return "server_action";
  }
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
      hasPackageDependency(ctx.repoRoot, wsDirs, "next") ||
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
    return classifyNextjsFileRole(file);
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
