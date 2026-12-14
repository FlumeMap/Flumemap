import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import {
  dirname,
  extname,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import ignore, { type Ignore } from "ignore";
import { ResolverFactory } from "oxc-resolver";
import {
  OxcLanguageParser,
  type LanguageParser,
  type ParsedFileFragment,
  type RawFunction,
} from "./parser.js";
import {
  compareAscii,
  parseGraph,
  SCHEMA_VERSION,
  type BuiltInFileRole,
  type Edge,
  type EntryPointNode,
  type FileNode,
  type FunctionNode,
  type Graph,
  type ModuleNode,
  type NodeId,
  type UnresolvedReason,
  type UnresolvedReference,
} from "./schema.js";

export interface BuildGraphOptions {
  includeTests?: boolean;
  parsers?: LanguageParser[];
  useCache?: boolean;
}

const CACHE_VERSION = 1 as const;

interface CacheEntry {
  hash: string;
  fragment: ParsedFileFragment;
}

interface TraceFlowCache {
  cacheVersion: typeof CACHE_VERSION;
  files: Record<string, CacheEntry>;
}

function readCache(cachePath: string): Record<string, CacheEntry> {
  if (!existsSync(cachePath)) {
    return {};
  }
  try {
    const raw = JSON.parse(readFileSync(cachePath, "utf8")) as unknown;
    if (
      typeof raw === "object" &&
      raw !== null &&
      "cacheVersion" in raw &&
      (raw as { cacheVersion: unknown }).cacheVersion === CACHE_VERSION &&
      "files" in raw &&
      typeof (raw as { files: unknown }).files === "object" &&
      (raw as { files: unknown }).files !== null
    ) {
      return (raw as TraceFlowCache).files;
    }
  } catch {
    // Corrupt or unreadable cache falls back to a clean full parse.
  }
  return {};
}

function writeCache(
  cachePath: string,
  files: Record<string, CacheEntry>,
): void {
  mkdirSync(dirname(cachePath), { recursive: true });
  const payload: TraceFlowCache = { cacheVersion: CACHE_VERSION, files };
  writeFileSync(cachePath, JSON.stringify(payload), "utf8");
}

const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "out",
  ".next",
  ".git",
  ".traceflow",
]);

function toPosixPath(pathStr: string): string {
  return sep === "/" ? pathStr : pathStr.split(sep).join("/");
}

/** Group a repo-relative File path into its immediate-parent Module ID. */
export function resolveModuleId(relFilePath: string): `module:${string}` {
  const normalized = toPosixPath(relFilePath).replace(/^\.\//, "");
  const dir = posix.dirname(normalized);
  return dir === "." ? "module:." : `module:${dir}`;
}

/** Classify a File's architectural role using path/filename patterns and AST signals. */
export function classifyFileRole(
  relPath: string,
  hasRouteSignals: boolean,
): BuiltInFileRole {
  const normalized = toPosixPath(relPath);
  if (
    hasRouteSignals ||
    /(^|\/)(routes?|controllers?|endpoints?|api)\//i.test(normalized) ||
    /\.(route|routes|controller)\.(ts|tsx|js)$/i.test(normalized)
  ) {
    return "api_endpoint";
  }
  if (
    /(^|\/)pages?\//i.test(normalized) ||
    /(^|\/)page\.(tsx|ts|js)$/i.test(normalized)
  ) {
    return "page_route";
  }
  if (
    normalized.endsWith(".tsx") ||
    /(^|\/)components?\//i.test(normalized)
  ) {
    return "component";
  }
  if (
    /(^|\/)services?\//i.test(normalized) ||
    /\.service\.(ts|js)$/i.test(normalized)
  ) {
    return "service";
  }
  if (
    /(^|\/)(repositor(y|ies)|repos?)\//i.test(normalized) ||
    /\.(repository|repo)\.(ts|js)$/i.test(normalized)
  ) {
    return "repository";
  }
  if (
    /(^|\/)(models?|entities|schemas?)\//i.test(normalized) ||
    /\.(model|entity|schema)\.(ts|js)$/i.test(normalized)
  ) {
    return "model";
  }
  if (
    /(^|\/)(utils?|utilities|helpers?|lib)\//i.test(normalized) ||
    /\.(util|utils|helper)\.(ts|js)$/i.test(normalized)
  ) {
    return "utility";
  }
  if (
    /(^|\/)config\//i.test(normalized) ||
    /(^|\/|\.)config\.(ts|js)$/i.test(normalized)
  ) {
    return "config";
  }
  return "unknown";
}

function isTestFile(relPath: string): boolean {
  return (
    /(^|\/)__tests__\//.test(relPath) ||
    /\.(test|spec)\.[^./]+$/i.test(relPath)
  );
}

interface IgnoreContext {
  baseRel: string;
  matcher: Ignore;
}

function isIgnoredByGitignore(
  relPath: string,
  isDir: boolean,
  contexts: readonly IgnoreContext[],
): boolean {
  for (let i = contexts.length - 1; i >= 0; i--) {
    const ctx = contexts[i];
    if (!ctx) {
      continue;
    }
    const subPath =
      ctx.baseRel === ""
        ? relPath
        : relPath.startsWith(`${ctx.baseRel}/`)
          ? relPath.slice(ctx.baseRel.length + 1)
          : null;
    if (!subPath) {
      continue;
    }
    const target = isDir ? `${subPath}/` : subPath;
    if (ctx.matcher.ignores(target)) {
      return true;
    }
  }
  return false;
}

function discoverSourceFiles(
  repoRoot: string,
  supportedExtensions: ReadonlySet<string>,
  includeTests: boolean,
): string[] {
  const results: string[] = [];

  function walk(dir: string, contexts: IgnoreContext[]): void {
    const gitignorePath = join(dir, ".gitignore");
    let nextContexts = contexts;
    if (existsSync(gitignorePath)) {
      const matcher = ignore().add(readFileSync(gitignorePath, "utf8"));
      const baseRel = toPosixPath(relative(repoRoot, dir));
      nextContexts = [...contexts, { baseRel, matcher }];
    }

    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      compareAscii(a.name, b.name),
    );

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) {
          continue;
        }
        const fullDir = join(dir, entry.name);
        const relDir = toPosixPath(relative(repoRoot, fullDir));
        if (isIgnoredByGitignore(relDir, true, nextContexts)) {
          continue;
        }
        walk(fullDir, nextContexts);
        continue;
      }

      if (!entry.isFile() || entry.name.endsWith(".d.ts")) {
        continue;
      }

      const ext = extname(entry.name);
      if (!supportedExtensions.has(ext)) {
        continue;
      }

      const fullFile = join(dir, entry.name);
      const relFile = toPosixPath(relative(repoRoot, fullFile));
      if (isIgnoredByGitignore(relFile, false, nextContexts)) {
        continue;
      }
      if (!includeTests && isTestFile(relFile)) {
        continue;
      }
      results.push(relFile);
    }
  }

  walk(repoRoot, []);
  return results.sort(compareAscii);
}

function classifyUnresolvedImportReason(
  specifier: string,
  resolvedPath: string | undefined,
  isBuiltin: boolean,
): UnresolvedReason {
  if (
    isBuiltin ||
    (resolvedPath && resolvedPath.includes(`${sep}node_modules${sep}`)) ||
    (!specifier.startsWith("./") &&
      !specifier.startsWith("../") &&
      !specifier.startsWith("/"))
  ) {
    if (
      !isBuiltin &&
      !resolvedPath &&
      (specifier.startsWith("@/") || specifier.startsWith("~/"))
    ) {
      return "unresolvable";
    }
    return "external";
  }
  return "unresolvable";
}

const JS_GLOBALS = new Set([
  "Array",
  "Boolean",
  "Buffer",
  "Date",
  "Error",
  "Intl",
  "JSON",
  "Map",
  "Math",
  "Number",
  "Object",
  "Promise",
  "Proxy",
  "Reflect",
  "RegExp",
  "Set",
  "String",
  "Symbol",
  "WeakMap",
  "WeakSet",
  "clearInterval",
  "clearTimeout",
  "console",
  "decodeURIComponent",
  "encodeURIComponent",
  "fetch",
  "globalThis",
  "isFinite",
  "isNaN",
  "parseFloat",
  "parseInt",
  "process",
  "setInterval",
  "setTimeout",
]);

const BUILTIN_PROTOTYPE_METHODS = new Set([
  "catch",
  "charAt",
  "charCodeAt",
  "concat",
  "endsWith",
  "every",
  "filter",
  "finally",
  "flat",
  "flatMap",
  "forEach",
  "includes",
  "indexOf",
  "join",
  "lastIndexOf",
  "map",
  "match",
  "padEnd",
  "padStart",
  "pop",
  "push",
  "reduce",
  "reduceRight",
  "repeat",
  "replace",
  "replaceAll",
  "reverse",
  "shift",
  "slice",
  "some",
  "sort",
  "splice",
  "split",
  "startsWith",
  "substring",
  "then",
  "toFixed",
  "toLowerCase",
  "toString",
  "toUpperCase",
  "trim",
  "trimEnd",
  "trimStart",
  "unshift",
  "valueOf",
]);

interface ParsedFileRecord {
  relPath: string;
  absPath: string;
  fileId: `file:${string}`;
  hash: string;
  fragment: ParsedFileFragment;
  fnBySymbol: Map<string, RawFunction>;
  exportToLocal: Map<string, string>;
  resolvedImportTargets: Map<
    string,
    { targetRel?: string; isExternal: boolean }
  >;
  bindingsByLocal: Map<
    string,
    { localName: string; specifier: string; importedName: string }
  >;
}

function joinRoutePaths(prefix: string, routePath: string): string {
  const cleanPrefix = prefix === "/" ? "" : prefix.replace(/\/+$/, "");
  const cleanRoute = routePath === "/" ? "" : routePath.replace(/^\/+/, "");
  if (!cleanPrefix && !cleanRoute) {
    return "/";
  }
  if (!cleanRoute) {
    return cleanPrefix.startsWith("/") ? cleanPrefix : `/${cleanPrefix}`;
  }
  return `${cleanPrefix}/${cleanRoute}`.replace(/\/+/g, "/");
}

/** Build a validated v1 TraceFlow Graph for a repository (Modules, Files, Functions, Edges). */
export async function buildGraph(
  repoRoot: string,
  options: BuildGraphOptions = {},
): Promise<Graph> {
  const rootAbs = resolve(repoRoot);
  const parsers = options.parsers ?? [new OxcLanguageParser()];
  const parserByExt = new Map<string, LanguageParser>();
  for (const parser of parsers) {
    for (const ext of parser.extensions) {
      parserByExt.set(ext, parser);
    }
  }

  const relFiles = discoverSourceFiles(
    rootAbs,
    new Set(parserByExt.keys()),
    options.includeTests ?? false,
  );

  const absToRel = new Map<string, string>();
  for (const rel of relFiles) {
    absToRel.set(resolve(rootAbs, rel), rel);
  }

  const resolver = new ResolverFactory({
    tsconfig: "auto",
    builtinModules: true,
    extensions: [...parserByExt.keys(), ".jsx", ".mjs", ".cjs", ".json"],
    extensionAlias: {
      ".js": [".ts", ".tsx", ".js"],
      ".jsx": [".tsx", ".jsx"],
      ".mjs": [".mts", ".mjs"],
      ".cjs": [".cts", ".cjs"],
    },
  });

  const useCache = options.useCache !== false;
  const cachePath = join(rootAbs, ".traceflow", "cache.json");
  const prevCache = useCache ? readCache(cachePath) : {};
  const nextCache: Record<string, CacheEntry> = {};

  const moduleNodes = new Map<string, ModuleNode>();
  const fileNodes: FileNode[] = [];
  const functionNodes: FunctionNode[] = [];
  const fileRecords = new Map<string, ParsedFileRecord>();

  for (const relPath of relFiles) {
    const absPath = resolve(rootAbs, relPath);
    const source = readFileSync(absPath, "utf8");
    const hash = createHash("sha256").update(source).digest("hex");
    const parser = parserByExt.get(extname(relPath));
    if (!parser) {
      continue;
    }

    const cached = useCache ? prevCache[relPath] : undefined;
    const fragment =
      cached && cached.hash === hash
        ? cached.fragment
        : parser.parseFile(absPath, source);
    if (useCache) {
      nextCache[relPath] = { hash, fragment };
    }
    const moduleId = resolveModuleId(relPath);
    if (!moduleNodes.has(moduleId)) {
      moduleNodes.set(moduleId, { id: moduleId, kind: "module" });
    }

    const fileId: `file:${string}` = `file:${relPath}`;
    fileNodes.push({
      id: fileId,
      kind: "file",
      role: classifyFileRole(relPath, fragment.hasRouteSignals),
      parentId: moduleId,
      hash,
    });

    const fnBySymbol = new Map<string, RawFunction>();
    for (const fn of fragment.functions) {
      fnBySymbol.set(fn.symbol, fn);
      functionNodes.push({
        id: `fn:${relPath}#${fn.symbol}`,
        kind: "function",
        parentId: fileId,
        hash: fn.hash,
        startLine: fn.startLine,
        endLine: fn.endLine,
        ...(fn.isAnonymous ? { isAnonymous: true } : {}),
      });
    }

    const exportToLocal = new Map<string, string>();
    for (const exp of fragment.exports) {
      exportToLocal.set(exp.exportedName, exp.localName);
    }

    fileRecords.set(relPath, {
      relPath,
      absPath,
      fileId,
      hash,
      fragment,
      fnBySymbol,
      exportToLocal,
      resolvedImportTargets: new Map(),
      bindingsByLocal: new Map(
        fragment.importBindings.map((b) => [b.localName, b]),
      ),
    });
  }

  if (useCache) {
    writeCache(cachePath, nextCache);
  }

  const entryPointNodes = new Map<string, EntryPointNode>();
  const edgeKeys = new Set<string>();
  const edges: Edge[] = [];
  const unresolved: UnresolvedReference[] = [];

  const addEdge = (edge: Edge): void => {
    const orderPart = edge.order !== undefined ? `#${edge.order}` : "";
    const key = `${edge.kind}:${edge.from}->${edge.to}${orderPart}`;
    if (!edgeKeys.has(key)) {
      edgeKeys.add(key);
      edges.push(edge);
    }
  };

  const resolveImportBindingTarget = (
    record: ParsedFileRecord,
    localName: string,
    overrideMemberName?: string,
  ): {
    targetRecord?: ParsedFileRecord;
    targetLocalName?: string;
    isExternal: boolean;
  } => {
    const binding = record.bindingsByLocal.get(localName);
    if (!binding) {
      return { isExternal: false };
    }
    const targetInfo = record.resolvedImportTargets.get(binding.specifier);
    if (!targetInfo) {
      return { isExternal: false };
    }
    if (targetInfo.isExternal) {
      return { isExternal: true };
    }
    if (!targetInfo.targetRel) {
      return { isExternal: false };
    }
    const targetRecord = fileRecords.get(targetInfo.targetRel);
    if (!targetRecord) {
      return { isExternal: false };
    }
    const exportedName = overrideMemberName ?? binding.importedName;
    const targetLocalName =
      targetRecord.exportToLocal.get(exportedName) ?? exportedName;
    return { targetRecord, targetLocalName, isExternal: false };
  };

  const resolveIdentifierToFunctionId = (
    record: ParsedFileRecord,
    identName: string,
  ): { fnId?: `fn:${string}`; isExternal: boolean } => {
    if (record.fnBySymbol.has(identName)) {
      return { fnId: `fn:${record.relPath}#${identName}`, isExternal: false };
    }
    const resolved = resolveImportBindingTarget(record, identName);
    if (resolved.isExternal) {
      return { isExternal: true };
    }
    if (
      resolved.targetRecord &&
      resolved.targetLocalName &&
      resolved.targetRecord.fnBySymbol.has(resolved.targetLocalName)
    ) {
      return {
        fnId: `fn:${resolved.targetRecord.relPath}#${resolved.targetLocalName}`,
        isExternal: false,
      };
    }
    return { isExternal: false };
  };

  let totalImports = 0;
  let resolvedImports = 0;

  for (const record of fileRecords.values()) {
    const { absPath, fileId, fragment, resolvedImportTargets } = record;

    for (const imp of fragment.imports) {
      totalImports++;
      if (imp.isDynamic || imp.specifier === null) {
        unresolved.push({
          kind: "import",
          from: fileId,
          codeSnippet: imp.codeSnippet,
          reason: "dynamic",
          line: imp.line,
        });
        continue;
      }

      const res = resolver.resolveFileSync(absPath, imp.specifier);
      const targetRel = res.path ? absToRel.get(res.path) : undefined;
      if (targetRel) {
        resolvedImports++;
        resolvedImportTargets.set(imp.specifier, {
          targetRel,
          isExternal: false,
        });
        addEdge({ kind: "imports", from: fileId, to: `file:${targetRel}` });
      } else {
        const reason = classifyUnresolvedImportReason(
          imp.specifier,
          res.path,
          Boolean(res.builtin),
        );
        resolvedImportTargets.set(imp.specifier, {
          isExternal: reason === "external",
        });
        unresolved.push({
          kind: "import",
          from: fileId,
          codeSnippet: imp.codeSnippet,
          reason,
          line: imp.line,
        });
      }
    }
  }

  for (const record of fileRecords.values()) {
    const { relPath, fileId, fragment, fnBySymbol, bindingsByLocal } = record;

    for (const call of fragment.calls) {
      const fromNodeId: NodeId = call.fromSymbol
        ? `fn:${relPath}#${call.fromSymbol}`
        : fileId;
      let reason: UnresolvedReason = "dynamic";

      if (call.calleeKind === "identifier" && call.calleeName) {
        const resolved = resolveIdentifierToFunctionId(record, call.calleeName);
        if (resolved.fnId) {
          addEdge({ kind: "calls", from: fromNodeId, to: resolved.fnId });
          continue;
        }
        if (JS_GLOBALS.has(call.calleeName)) {
          continue;
        }
        if (resolved.isExternal) {
          reason = "external";
        }
      } else if (call.calleeKind === "this_member" && call.calleeName) {
        const enclosingFn = call.fromSymbol
          ? fnBySymbol.get(call.fromSymbol)
          : undefined;
        const candidateSymbol = enclosingFn?.className
          ? `${enclosingFn.className}.${call.calleeName}`
          : undefined;
        if (candidateSymbol && fnBySymbol.has(candidateSymbol)) {
          addEdge({
            kind: "calls",
            from: fromNodeId,
            to: `fn:${relPath}#${candidateSymbol}`,
          });
          continue;
        }
      } else if (
        call.calleeKind === "member" &&
        call.objectName &&
        call.calleeName
      ) {
        const binding = bindingsByLocal.get(call.objectName);
        if (binding) {
          const resolved = resolveImportBindingTarget(
            record,
            call.objectName,
            binding.importedName === "*" ? call.calleeName : undefined,
          );
          if (
            binding.importedName === "*" &&
            resolved.targetRecord &&
            resolved.targetLocalName &&
            resolved.targetRecord.fnBySymbol.has(resolved.targetLocalName)
          ) {
            addEdge({
              kind: "calls",
              from: fromNodeId,
              to: `fn:${resolved.targetRecord.relPath}#${resolved.targetLocalName}`,
            });
            continue;
          }
          if (resolved.isExternal) {
            reason = "external";
          }
        } else if (
          JS_GLOBALS.has(call.objectName) ||
          BUILTIN_PROTOTYPE_METHODS.has(call.calleeName)
        ) {
          continue;
        }
      }

      unresolved.push({
        kind: "call",
        from: fromNodeId,
        codeSnippet: call.codeSnippet,
        reason,
        line: call.line,
      });
    }
  }

  // Express mount stitching: build router -> mounted child routers graph across files.
  const routerMounts = new Map<
    string,
    Array<{ targetRouterKey: string; prefix: string }>
  >();
  const mountedTargets = new Set<string>();
  const allRouterKeys = new Set<string>();

  for (const record of fileRecords.values()) {
    for (const route of record.fragment.expressRoutes) {
      allRouterKeys.add(`${record.relPath}::${route.routerVar}`);
    }
    for (const mount of record.fragment.expressMounts) {
      const parentKey = `${record.relPath}::${mount.parentRouterVar}`;
      allRouterKeys.add(parentKey);
      if (mount.prefix === null) {
        unresolved.push({
          kind: "route",
          from: record.fileId,
          codeSnippet: mount.codeSnippet,
          reason: "dynamic",
          line: mount.line,
        });
        continue;
      }
      for (const targetVar of mount.targetRouterVars) {
        let targetKey: string | undefined;
        if (record.bindingsByLocal.has(targetVar)) {
          const resolved = resolveImportBindingTarget(record, targetVar);
          if (resolved.targetRecord && resolved.targetLocalName) {
            targetKey = `${resolved.targetRecord.relPath}::${resolved.targetLocalName}`;
          }
        } else {
          targetKey = `${record.relPath}::${targetVar}`;
        }

        if (targetKey && targetKey !== parentKey) {
          allRouterKeys.add(targetKey);
          mountedTargets.add(targetKey);
          const list = routerMounts.get(parentKey) ?? [];
          list.push({ targetRouterKey: targetKey, prefix: mount.prefix });
          routerMounts.set(parentKey, list);
        }
      }
    }
  }

  const prefixesByRouter = new Map<string, Set<string>>();
  const addRouterPrefix = (routerKey: string, prefix: string): boolean => {
    let set = prefixesByRouter.get(routerKey);
    if (!set) {
      set = new Set();
      prefixesByRouter.set(routerKey, set);
    }
    if (set.has(prefix)) {
      return false;
    }
    set.add(prefix);
    return true;
  };

  const bfsQueue: Array<{ routerKey: string; prefix: string }> = [];
  for (const routerKey of allRouterKeys) {
    if (!mountedTargets.has(routerKey)) {
      if (addRouterPrefix(routerKey, "")) {
        bfsQueue.push({ routerKey, prefix: "" });
      }
    }
  }
  while (bfsQueue.length > 0) {
    const current = bfsQueue.shift()!;
    const children = routerMounts.get(current.routerKey) ?? [];
    for (const child of children) {
      const nextPrefix = joinRoutePaths(current.prefix, child.prefix);
      if (addRouterPrefix(child.targetRouterKey, nextPrefix)) {
        bfsQueue.push({ routerKey: child.targetRouterKey, prefix: nextPrefix });
      }
    }
  }

  for (const record of fileRecords.values()) {
    for (const route of record.fragment.expressRoutes) {
      if (route.path === null) {
        unresolved.push({
          kind: "route",
          from: record.fileId,
          codeSnippet: route.codeSnippet,
          reason: "dynamic",
          line: route.line,
        });
        continue;
      }
      const routerKey = `${record.relPath}::${route.routerVar}`;
      const prefixes = [...(prefixesByRouter.get(routerKey) ?? [""])].sort(
        compareAscii,
      );
      for (const prefix of prefixes) {
        const fullPath = joinRoutePaths(prefix, route.path);
        const label = `${route.method} ${fullPath}`;
        const entryPointId: `entry:${string}` = `entry:http:${label}`;
        if (!entryPointNodes.has(entryPointId)) {
          entryPointNodes.set(entryPointId, {
            id: entryPointId,
            kind: "entry_point",
            parentId: record.fileId,
            label,
          });
        }
        route.handlers.forEach((handler, order) => {
          let fnId: `fn:${string}` | undefined;
          let isExternal = false;
          if (handler.kind === "inline_fn") {
            if (record.fnBySymbol.has(handler.name)) {
              fnId = `fn:${record.relPath}#${handler.name}`;
            }
          } else if (handler.kind === "identifier") {
            const resolved = resolveIdentifierToFunctionId(record, handler.name);
            fnId = resolved.fnId;
            isExternal = resolved.isExternal;
          }
          if (fnId) {
            addEdge({
              kind: "handles",
              from: entryPointId,
              to: fnId,
              order,
            });
          } else {
            unresolved.push({
              kind: "route",
              from: record.fileId,
              codeSnippet: route.codeSnippet,
              reason: isExternal ? "external" : "unresolvable",
              line: route.line,
            });
          }
        });
      }
    }
  }

  const sortedModules = [...moduleNodes.values()].sort((a, b) =>
    compareAscii(a.id, b.id),
  );
  const sortedFiles = fileNodes.sort((a, b) => compareAscii(a.id, b.id));
  const sortedFunctions = functionNodes.sort((a, b) =>
    compareAscii(a.id, b.id),
  );
  const sortedEntryPoints = [...entryPointNodes.values()].sort((a, b) =>
    compareAscii(a.id, b.id),
  );
  const sortedEdges = edges.sort(
    (a, b) =>
      compareAscii(a.kind, b.kind) ||
      compareAscii(a.from, b.from) ||
      compareAscii(a.to, b.to) ||
      (a.order ?? -1) - (b.order ?? -1),
  );
  const sortedUnresolved = unresolved.sort(
    (a, b) =>
      compareAscii(a.from, b.from) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      compareAscii(a.kind, b.kind) ||
      compareAscii(a.codeSnippet, b.codeSnippet),
  );

  return parseGraph({
    metadata: {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      resolutionStats: {
        totalImports,
        resolvedImports,
      },
    },
    nodes: [
      ...sortedModules,
      ...sortedFiles,
      ...sortedFunctions,
      ...sortedEntryPoints,
    ],
    edges: sortedEdges,
    unresolved: sortedUnresolved,
  });
}
