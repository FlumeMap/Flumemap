import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  Edge,
  EntryPointNode,
  UnresolvedReference,
} from "../../schema.js";
import {
  resolveExportToFunctionId,
  type LinkableFileRecord,
} from "../../symbol-linker.js";
import { hasPackageDependency, resolveHandlerRef } from "../shared.js";
import type {
  FileRoleContext,
  FrameworkAdapter,
  FrameworkDetectionContext,
  FrameworkEmitContext,
} from "../types.js";

const PAGES_ROUTER_FILE_RE = /^(?:(.*?)\/)?(?:src\/)?pages\/(.+)$/;
const VALID_EXT_RE = /\.(tsx?|jsx?|mjs|mts)$/;

const APP_OR_DOCUMENT_RE = /^_(?:app|document)\.(tsx?|jsx?|mjs|mts)$/;
const ERROR_FILE_RE = /^(?:_error|500)\.(tsx?|jsx?|mjs|mts)$/;
const NOT_FOUND_FILE_RE = /^404\.(tsx?|jsx?|mjs|mts)$/;

const DATA_LOADER_EXPORTS = [
  "getServerSideProps",
  "getStaticProps",
  "getStaticPaths",
] as const;

type PagesSpecialKind = "layout" | "error" | "not_found";

interface ParsedPagesRouterPath {
  urlPath: string;
  subPath: string;
  fileName: string;
  isApi: boolean;
  special?: PagesSpecialKind;
}

function parsePagesRouterPath(relPath: string): ParsedPagesRouterPath | null {
  const match = PAGES_ROUTER_FILE_RE.exec(relPath);
  if (!match) {
    return null;
  }
  const subPath = match[2]!;
  if (!VALID_EXT_RE.test(subPath)) {
    return null;
  }
  const parts = subPath.split("/");
  const fileName = parts[parts.length - 1]!;
  const isRootLevel = parts.length === 1;
  const isApi = parts[0] === "api";

  let special: PagesSpecialKind | undefined;
  if (isRootLevel) {
    if (APP_OR_DOCUMENT_RE.test(fileName)) {
      special = "layout";
    } else if (ERROR_FILE_RE.test(fileName)) {
      special = "error";
    } else if (NOT_FOUND_FILE_RE.test(fileName)) {
      special = "not_found";
    }
  }

  const withoutExt = subPath.replace(VALID_EXT_RE, "");
  const withoutIndex = withoutExt.replace(/(?:^|\/)index$/, "");
  const urlPath = withoutIndex === "" ? "/" : `/${withoutIndex}`;

  return { urlPath, subPath, fileName, isApi, special };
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

function hasExport(record: LinkableFileRecord, exportName: string): boolean {
  return (
    record.exportToLocal.has(exportName) ||
    (record.fragment.reexports?.some((r) => r.exportedName === exportName) ??
      false)
  );
}

function resolveExportHandlers(
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  exportName: string,
): { fnIds: Array<`fn:${string}`>; isExternal: boolean } {
  const resolved = resolveExportToFunctionId(
    allFileRecords,
    record,
    exportName,
  );
  if (resolved.fnId) {
    return { fnIds: [resolved.fnId], isExternal: false };
  }
  const localName = record.exportToLocal.get(exportName) ?? exportName;
  const callInit = record.fragment.callInits?.[localName];
  if (callInit) {
    const resolvedFromCall = resolveHandlerRef(allFileRecords, record, callInit);
    const fnIds = resolvedFromCall
      .map((item) => item.fnId)
      .filter((id): id is `fn:${string}` => id !== undefined);
    if (fnIds.length > 0) {
      return { fnIds, isExternal: false };
    }
  }
  return { fnIds: [], isExternal: resolved.isExternal };
}

function emitApiRouteEntryPoint(
  parsed: ParsedPagesRouterPath,
  record: LinkableFileRecord,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
): void {
  const label = `ALL ${parsed.urlPath}`;
  const entryPointId: `entry:${string}` = `entry:http:${label}`;
  if (!entryPointNodes.has(entryPointId)) {
    entryPointNodes.set(entryPointId, {
      id: entryPointId,
      kind: "entry_point",
      parentId: record.fileId,
      label,
    });
  }
  const { fnIds, isExternal } = resolveExportHandlers(
    allFileRecords,
    record,
    "default",
  );
  if (fnIds.length > 0) {
    let order = 0;
    for (const fnId of fnIds) {
      addEdge({
        kind: "handles",
        from: entryPointId,
        to: fnId,
        order: order++,
      });
    }
    return;
  }
  unresolved.push({
    kind: "route",
    from: record.fileId,
    codeSnippet: "export default",
    reason: isExternal ? "external" : "unresolvable",
  });
}

function emitPageEntryPoint(
  parsed: ParsedPagesRouterPath,
  record: LinkableFileRecord,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
): void {
  const label = `PAGE ${parsed.urlPath}`;
  const entryPointId: `entry:${string}` = `entry:page:${parsed.urlPath}`;
  if (!entryPointNodes.has(entryPointId)) {
    entryPointNodes.set(entryPointId, {
      id: entryPointId,
      kind: "entry_point",
      parentId: record.fileId,
      label,
    });
  }

  let order = 0;
  const defaultRes = resolveExportHandlers(allFileRecords, record, "default");
  if (defaultRes.fnIds.length > 0) {
    for (const fnId of defaultRes.fnIds) {
      addEdge({
        kind: "handles",
        from: entryPointId,
        to: fnId,
        order: order++,
      });
    }
  } else {
    unresolved.push({
      kind: "route",
      from: record.fileId,
      codeSnippet: "export default",
      reason: defaultRes.isExternal ? "external" : "unresolvable",
    });
  }

  for (const loaderName of DATA_LOADER_EXPORTS) {
    if (!hasExport(record, loaderName)) {
      continue;
    }
    const loaderRes = resolveExportHandlers(allFileRecords, record, loaderName);
    for (const fnId of loaderRes.fnIds) {
      addEdge({
        kind: "handles",
        from: entryPointId,
        to: fnId,
        order: order++,
      });
    }
  }
}

/** Next.js Pages Router `FrameworkAdapter` with canonical ID `"next"`. */
export const nextjsPagesRouterAdapter: FrameworkAdapter = {
  id: "next",
  detect(ctx: FrameworkDetectionContext): boolean {
    if (ctx.fileRecords.size === 0) {
      return false;
    }
    let hasAnyPagesFile = false;
    let hasStrongPagesSignal = false;
    for (const record of ctx.fileRecords.values()) {
      const parsed = parsePagesRouterPath(record.relPath);
      if (!parsed) {
        continue;
      }
      hasAnyPagesFile = true;
      if (parsed.special === "layout" || parsed.isApi) {
        hasStrongPagesSignal = true;
        break;
      }
    }
    if (!hasAnyPagesFile) {
      return false;
    }
    if (hasStrongPagesSignal) {
      return true;
    }
    const wsDirs = ctx.workspaceDirs ?? [];
    return (
      hasPackageDependency(ctx.repoRoot, wsDirs, "next") ||
      hasNextConfig(ctx.repoRoot, wsDirs)
    );
  },
  classifyRole(file: FileRoleContext): string | undefined {
    const parsed = parsePagesRouterPath(file.relPath);
    if (!parsed) {
      return undefined;
    }
    if (parsed.special) {
      return parsed.special;
    }
    if (parsed.isApi) {
      return "api_endpoint";
    }
    return "page_route";
  },
  emit(ctx: FrameworkEmitContext): void {
    const allFileRecords = ctx.allFileRecords ?? ctx.fileRecords;
    for (const record of ctx.fileRecords.values()) {
      const parsed = parsePagesRouterPath(record.relPath);
      if (!parsed || parsed.special) {
        continue;
      }
      if (parsed.isApi) {
        emitApiRouteEntryPoint(
          parsed,
          record,
          allFileRecords,
          ctx.entryPointNodes,
          ctx.addEdge,
          ctx.unresolved,
        );
      } else {
        emitPageEntryPoint(
          parsed,
          record,
          allFileRecords,
          ctx.entryPointNodes,
          ctx.addEdge,
          ctx.unresolved,
        );
      }
    }
  },
};
