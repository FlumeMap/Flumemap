import { existsSync } from "node:fs";
import { join } from "node:path";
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
import {
  emitInstrumentationEntryPoint,
  emitMetadataRouteEntryPoint,
} from "./conventions.js";
import {
  emitServerActionEntryPoints,
  hasFileLevelUseServer,
} from "./server-actions.js";

const APP_ROUTER_FILE_RE = /^(?:(.*?)\/)?(?:src\/)?app\/(.+)$/;
const ROUTE_GROUP_RE = /^\([^)]+\)$/;

const PAGE_FILE_RE = /^page\.(tsx?|jsx?|mjs|mts)$/;
const ROUTE_FILE_RE = /^route\.(tsx?|jsx?|mjs|mts)$/;
const LAYOUT_FILE_RE = /^layout\.(tsx?|jsx?|mjs|mts)$/;
const TEMPLATE_FILE_RE = /^template\.(tsx?|jsx?|mjs|mts)$/;
const LOADING_FILE_RE = /^loading\.(tsx?|jsx?|mjs|mts)$/;
const ERROR_FILE_RE = /^(global-)?error\.(tsx?|jsx?|mjs|mts)$/;
const NOT_FOUND_FILE_RE = /^not-found\.(tsx?|jsx?|mjs|mts)$/;
const DEFAULT_FILE_RE = /^default\.(tsx?|jsx?|mjs|mts)$/;
const FORBIDDEN_FILE_RE = /^forbidden\.(tsx?|jsx?|mjs|mts)$/;
const UNAUTHORIZED_FILE_RE = /^unauthorized\.(tsx?|jsx?|mjs|mts)$/;
const GLOBAL_NOT_FOUND_FILE_RE = /^global-not-found\.(tsx?|jsx?|mjs|mts)$/;
const INSTRUMENTATION_FILE_RE = /^(?:src\/)?instrumentation(?:-client)?\.(tsx?|jsx?|mjs|mts)$/;
const METADATA_ROUTE_FILE_RE =
  /^(sitemap|robots|manifest|opengraph-image|twitter-image|icon|apple-icon)\.(tsx?|jsx?|mjs|mts)$/;
const MIDDLEWARE_FILE_RE = /^(?:src\/)?(?:middleware|proxy)\.(tsx?|jsx?|mjs|mts)$/;
const PROXY_FILE_RE = /(?:^|\/)proxy\.(tsx?|jsx?|mjs|mts)$/;
const MIDDLEWARE_EXPORT_CANDIDATES = ["default", "middleware", "proxy"] as const;

function isWorkspaceMiddlewareFile(
  relPath: string,
  workspaceDir?: string,
): boolean {
  const wsRelative = workspaceDir
    ? relPath.startsWith(`${workspaceDir}/`)
      ? relPath.slice(workspaceDir.length + 1)
      : null
    : relPath;
  if (wsRelative === null) {
    return false;
  }
  return MIDDLEWARE_FILE_RE.test(wsRelative);
}

function isWorkspaceInstrumentationFile(
  relPath: string,
  workspaceDir?: string,
): boolean {
  const wsRelative = workspaceDir
    ? relPath.startsWith(`${workspaceDir}/`)
      ? relPath.slice(workspaceDir.length + 1)
      : null
    : relPath;
  if (wsRelative === null) {
    return false;
  }
  return INSTRUMENTATION_FILE_RE.test(wsRelative);
}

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

function emitMiddlewareEntryPoint(
  record: LinkableFileRecord,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
): void {
  const entryPointId: `entry:${string}` = `entry:middleware:${record.relPath}`;
  if (!entryPointNodes.has(entryPointId)) {
    entryPointNodes.set(entryPointId, {
      id: entryPointId,
      kind: "entry_point",
      parentId: record.fileId,
      label: `MIDDLEWARE ${record.relPath}`,
    });
  }

  let firstDeclared: (typeof MIDDLEWARE_EXPORT_CANDIDATES)[number] | undefined;
  let firstDeclaredIsExternal = false;

  for (const exportName of MIDDLEWARE_EXPORT_CANDIDATES) {
    const isDeclared =
      record.exportToLocal.has(exportName) ||
      (record.fragment.reexports?.some((r) => r.exportedName === exportName) ?? false);
    const resolved = resolveExportToFunctionId(allFileRecords, record, exportName);
    if (resolved.fnId) {
      addEdge({
        kind: "handles",
        from: entryPointId,
        to: resolved.fnId,
        order: 0,
      });
      return;
    }
    const localName = record.exportToLocal.get(exportName) ?? exportName;
    const callInit = record.fragment.callInits?.[localName];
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
    if (isDeclared && firstDeclared === undefined) {
      firstDeclared = exportName;
      firstDeclaredIsExternal = resolved.isExternal;
    }
  }

  const codeSnippet =
    firstDeclared === "default"
      ? "export default"
      : (firstDeclared ?? (PROXY_FILE_RE.test(record.relPath) ? "proxy" : "middleware"));
  unresolved.push({
    kind: "route",
    from: record.fileId,
    codeSnippet,
    reason: firstDeclaredIsExternal ? "external" : "unresolvable",
  });
}

function emitNextjsEntryPoints(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
  workspaceDir?: string,
): void {
  for (const record of fileRecords.values()) {
    // Emit Server Actions for all files, including `lib/` and `_`-prefixed private folders.
    emitServerActionEntryPoints(record, allFileRecords, entryPointNodes, addEdge);

    if (isWorkspaceMiddlewareFile(record.relPath, workspaceDir)) {
      emitMiddlewareEntryPoint(
        record,
        allFileRecords,
        entryPointNodes,
        addEdge,
        unresolved,
      );
      continue;
    }

    if (isWorkspaceInstrumentationFile(record.relPath, workspaceDir)) {
      emitInstrumentationEntryPoint(
        record,
        allFileRecords,
        entryPointNodes,
        addEdge,
        unresolved,
      );
      continue;
    }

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
    } else if (METADATA_ROUTE_FILE_RE.test(parsed.fileName)) {
      const { prefix, suffix } = formatSlotAffix(parsed.slots);
      emitMetadataRouteEntryPoint(
        {
          routePath: parsed.routePath,
          fileName: parsed.fileName,
          slotPrefix: prefix,
          slotSuffix: suffix,
        },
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
  const { relPath, fragment, workspaceDir } = file;
  if (hasFileLevelUseServer(fragment)) {
    return "server_action";
  }
  if (isWorkspaceMiddlewareFile(relPath, workspaceDir)) {
    return "middleware";
  }
  if (isWorkspaceInstrumentationFile(relPath, workspaceDir)) {
    return "instrumentation";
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
  if (ROUTE_FILE_RE.test(parsed.fileName) || METADATA_ROUTE_FILE_RE.test(parsed.fileName)) {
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
  if (NOT_FOUND_FILE_RE.test(parsed.fileName) || GLOBAL_NOT_FOUND_FILE_RE.test(parsed.fileName)) {
    return "not_found";
  }
  if (DEFAULT_FILE_RE.test(parsed.fileName)) {
    return "default_fallback";
  }
  if (FORBIDDEN_FILE_RE.test(parsed.fileName)) {
    return "forbidden";
  }
  if (UNAUTHORIZED_FILE_RE.test(parsed.fileName)) {
    return "unauthorized";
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
      ctx.workspaceDir,
    );
  },
};
