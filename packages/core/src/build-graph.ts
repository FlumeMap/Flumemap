import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { ResolverFactory } from "oxc-resolver";
import { readCache, writeCache, type CacheEntry } from "./cache.js";
import {
  classifyFileRole,
  discoverSourceFiles,
  resolveModuleId,
} from "./discover.js";
import {
  linkExpressRoutes,
  resolveIdentifierToFunctionId,
  resolveImportBindingTarget,
  type LinkableFileRecord,
} from "./express-linker.js";
import {
  OxcLanguageParser,
  type LanguageParser,
  type RawFunction,
} from "./parser.js";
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
  type NodeId,
  type SkippedFile,
  type UnresolvedReason,
  type UnresolvedReference,
} from "./schema.js";

export { classifyFileRole, resolveModuleId };

export interface BuildGraphOptions {
  includeTests?: boolean;
  parsers?: LanguageParser[];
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

/** Build a validated v1 TraceFlow Graph for a repository (Modules, Files, Functions, Entry Points, Edges). */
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
        ...(fn.signature ? { signature: fn.signature } : {}),
        ...(fn.jsdoc ? { jsdoc: fn.jsdoc } : {}),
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
        const resolved = resolveIdentifierToFunctionId(
          fileRecords,
          record,
          call.calleeName,
        );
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
            fileRecords,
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

  linkExpressRoutes(fileRecords, entryPointNodes, addEdge, unresolved);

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

  return parseGraph({
    metadata: {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      resolutionStats: {
        totalImports,
        resolvedImports,
      },
      filesFound,
      filesParsed,
      filesSkipped: sortedSkipped,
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
