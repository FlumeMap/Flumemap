import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ResolverFactory } from "oxc-resolver";
import { readCache, writeCache, type CacheEntry } from "./cache.js";
import {
  classifyFileRole,
  discoverSourceFiles,
  isTestFile,
  resolveModuleId,
} from "./discover.js";
import { expressAdapter } from "./adapters/express/index.js";
import { nextjsAppRouterAdapter } from "./adapters/nextjs-app-router/index.js";
import { nextjsPagesRouterAdapter } from "./adapters/nextjs-pages-router/index.js";
import { fastifyAdapter } from "./adapters/fastify/index.js";
import { resolveFileRole, type FrameworkAdapter } from "./adapters/types.js";
import { linkCallEdges } from "./call-linker.js";
import type { LinkableFileRecord } from "./symbol-linker.js";
import {
  createImportReasonClassifier,
  isUnparsedAssetSpecifier,
} from "./languages/ts-js/import-reason.js";
import { createWorkspaceResolver } from "./languages/ts-js/workspace-resolver.js";
import {
  detectAdaptersByWorkspace,
  emitWorkspaceEntryPoints,
  resolveWorkspaceForPath,
} from "./workspace-detection.js";
import { isCjsPath } from "./languages/ts-js/parser-cjs.js";
import {
  OxcLanguageParser,
  type LanguageParser,
  type RawCall,
  type RawFunction,
} from "./languages/ts-js/parser.js";
import { detectMissingNodeModulesWarning } from "./package-manager.js";
import {
  compareAscii,
  parseGraph,
  SCHEMA_VERSION,
  type Edge,
  type EntryPointNode,
  type FileNode,
  type FunctionNode,
  type Graph,
  type ModuleNode,
  type SkippedFile,
  type UnresolvedReference,
} from "./schema.js";

export { classifyFileRole, resolveModuleId };

export interface BuildGraphOptions {
  includeTests?: boolean;
  parsers?: LanguageParser[];
  adapters?: FrameworkAdapter[];
  /** Optional user-configured per-File role overrides (highest precedence in role classification). */
  fileRoles?: Readonly<Record<string, string>>;
  useCache?: boolean;
  resolveAmbiguous?: "none" | "ts-morph";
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

/** Build a validated v1 FlumeMap Graph for a repository (Modules, Files, Functions, Entry Points, Edges). */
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

  const baseResolverOptions = {
    tsconfig: "auto" as const,
    builtinModules: true,
    extensions: [...new Set([...parserByExt.keys(), ".jsx", ".mjs", ".cjs", ".json"])],
    extensionAlias: {
      ".js": [".ts", ".tsx", ".js"],
      ".jsx": [".tsx", ".jsx"],
      ".mjs": [".mts", ".mjs"],
      ".cjs": [".cts", ".cjs"],
    },
  };
  const esmResolver = new ResolverFactory({
    ...baseResolverOptions,
    conditionNames: ["node", "import", "default"],
  });
  // Derive CJS resolver via cloneWithOptions so both share the lookup cache.
  const cjsResolver = esmResolver.cloneWithOptions({
    ...baseResolverOptions,
    conditionNames: ["node", "require", "default"],
  });

  const typesResolver = new ResolverFactory({
    conditionNames: ["types", "import", "require", "default"],
    mainFields: ["types", "typings", "module", "main"],
    extensions: [".d.ts", ".d.mts", ".d.cts", ".ts", ".js"],
  });

  const useCache = options.useCache !== false;
  const cachePath = join(rootAbs, ".flumemap", "cache.json");
  const prevCache = useCache ? readCache(cachePath) : {};
  const nextCache: Record<string, CacheEntry> = {};

  const moduleNodes = new Map<string, ModuleNode>();
  const fileNodes: FileNode[] = [];
  const functionNodes: FunctionNode[] = [];
  const fileRecords = new Map<string, LinkableFileRecord>();
  const filesFound = relFiles.length;
  let filesParsed = 0;
  const filesSkipped: SkippedFile[] = [];

  for (const relPath of relFiles) {
    const absPath = resolve(rootAbs, relPath);
    const parser = parserByExt.get(extname(relPath));
    if (!parser) {
      filesSkipped.push({ path: relPath, reason: "unsupported_extension" });
      continue;
    }

    let source: string;
    let hash: string;
    let fragment: ReturnType<LanguageParser["parseFile"]>;
    try {
      source = readFileSync(absPath, "utf8");
      hash = createHash("sha256").update(source).digest("hex");
      const cached = useCache ? prevCache[relPath] : undefined;
      fragment =
        cached && cached.hash === hash
          ? cached.fragment
          : parser.parseFile(absPath, source);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      filesSkipped.push({
        path: relPath,
        reason: `parse_error: ${message}`,
      });
      continue;
    }

    filesParsed++;
    if (useCache) {
      nextCache[relPath] = { hash, fragment };
    }

    const moduleId = resolveModuleId(relPath);
    if (!moduleNodes.has(moduleId)) {
      moduleNodes.set(moduleId, { id: moduleId, kind: "module" });
    }

    const fileId: `file:${string}` = `file:${relPath}`;

    const exportToLocal = new Map<string, string>();
    const exportedLocalNames = new Set<string>();
    for (const exp of fragment.exports) {
      exportToLocal.set(exp.exportedName, exp.localName);
      exportedLocalNames.add(exp.localName);
    }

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
        ...(exportedLocalNames.has(fn.symbol) ? { exported: true } : {}),
        ...(fn.signature ? { signature: fn.signature } : {}),
        ...(fn.jsdoc ? { jsdoc: fn.jsdoc } : {}),
      });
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

  const workspaceResolver = createWorkspaceResolver(rootAbs);
  const adapters = options.adapters ?? [
    expressAdapter,
    nextjsAppRouterAdapter,
    nextjsPagesRouterAdapter,
    fastifyAdapter,
  ];
  const detection = detectAdaptersByWorkspace(
    rootAbs,
    workspaceResolver.workspaceDirs,
    fileRecords,
    adapters,
  );
  const { workspaceDirs, activeByWorkspace, detectedFrameworks } = detection;

  for (const record of fileRecords.values()) {
    const moduleId = resolveModuleId(record.relPath);
    const wsDir = resolveWorkspaceForPath(record.relPath, workspaceDirs);
    fileNodes.push({
      id: record.fileId,
      kind: "file",
      role: resolveFileRole(
        { relPath: record.relPath, fragment: record.fragment, workspaceDir: wsDir },
        options.fileRoles?.[record.relPath],
        activeByWorkspace.get(wsDir) ?? [],
        classifyFileRole,
      ),
      parentId: moduleId,
      hash: record.hash,
    });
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

  let totalImports = 0;
  let resolvedImports = 0;
  const classifyUnresolvedImportReason = createImportReasonClassifier(rootAbs);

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

      const activeResolver =
        imp.isRequire || isCjsPath(absPath) ? cjsResolver : esmResolver;
      const res = activeResolver.resolveFileSync(absPath, imp.specifier);
      const targetRel =
        (res.path ? absToRel.get(res.path) : undefined) ??
        workspaceResolver.resolveImport(imp.specifier, absToRel);
      if (targetRel) {
        resolvedImports++;
        resolvedImportTargets.set(imp.specifier, {
          targetRel,
          isExternal: false,
        });
        addEdge({ kind: "imports", from: fileId, to: `file:${targetRel}` });
      } else {
        const resolvedExt =
          res.path !== undefined ? extname(res.path).toLowerCase() : "";
        const isDeclarationFile =
          res.path !== undefined && /\.d\.[cm]?ts$/i.test(res.path);
        const isUnparsedResolvedTarget =
          resolvedExt.length > 0 &&
          !parserByExt.has(resolvedExt) &&
          !isDeclarationFile;
        const relResolvedTarget =
          res.path !== undefined
            ? relative(rootAbs, res.path).split(sep).join("/")
            : "";
        const isSkippedTestTarget =
          !options.includeTests &&
          res.path !== undefined &&
          !relResolvedTarget.startsWith("..") &&
          !isAbsolute(relResolvedTarget) &&
          !relResolvedTarget.split("/").includes("node_modules") &&
          parserByExt.has(resolvedExt) &&
          !absToRel.has(res.path) &&
          isTestFile(relResolvedTarget);
        if (
          isUnparsedAssetSpecifier(imp.specifier, parserByExt) ||
          isUnparsedResolvedTarget ||
          isSkippedTestTarget
        ) {
          totalImports--;
          continue;
        }
        const resolvedPath =
          res.path ??
          (imp.isTypeOnly
            ? typesResolver.resolveFileSync(absPath, imp.specifier).path
            : undefined);
        const reason = classifyUnresolvedImportReason(
          absPath,
          imp.specifier,
          resolvedPath,
          Boolean(res.builtin),
          Boolean(imp.isTypeOnly),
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

  const claimedCalls = new Map<string, Set<RawCall>>();
  const claimCall = (relPath: string, call: RawCall): void => {
    let set = claimedCalls.get(relPath);
    if (!set) {
      set = new Set();
      claimedCalls.set(relPath, set);
    }
    set.add(call);
  };

  emitWorkspaceEntryPoints(
    detection,
    fileRecords,
    entryPointNodes,
    addEdge,
    unresolved,
    claimCall,
  );

  linkCallEdges(
    fileRecords,
    JS_GLOBALS,
    BUILTIN_PROTOTYPE_METHODS,
    addEdge,
    unresolved,
    claimedCalls,
  );

  const finalUnresolved =
    options.resolveAmbiguous === "ts-morph" &&
    (unresolved.some((u) => u.kind === "call") ||
      functionNodes.some((fn) => !fn.signature))
      ? await (
          await import("./ts-morph-fallback.js")
        ).resolveAmbiguousCallsWithTsMorph(
          rootAbs,
          absToRel,
          fileRecords,
          unresolved,
          addEdge,
          functionNodes,
        )
      : unresolved;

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
  const sortedUnresolved = finalUnresolved.sort(
    (a, b) =>
      compareAscii(a.from, b.from) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      compareAscii(a.kind, b.kind) ||
      compareAscii(a.codeSnippet, b.codeSnippet),
  );

  const sortedSkipped = filesSkipped.sort((a, b) =>
    compareAscii(a.path, b.path),
  );
  const missingNodeModulesWarning = detectMissingNodeModulesWarning(rootAbs);

  return parseGraph({
    metadata: {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      ...(detectedFrameworks.length > 0
        ? { frameworks: detectedFrameworks }
        : {}),
      resolutionStats: {
        totalImports,
        resolvedImports,
      },
      filesFound,
      filesParsed,
      filesSkipped: sortedSkipped,
      ...(missingNodeModulesWarning
        ? { warnings: [missingNodeModulesWarning] }
        : {}),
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
