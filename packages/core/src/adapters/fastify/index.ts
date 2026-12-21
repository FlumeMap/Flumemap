import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RawCall, RawExprRef } from "../../languages/ts-js/parser.js";
import {
  compareAscii,
  type Edge,
  type EntryPointNode,
  type UnresolvedReference,
} from "../../schema.js";
import {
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
import {
  extractFileFastifyCalls,
  hasFastifyImportsOrSignals,
  type ExtractedFastifyRegister,
  type ExtractedFastifyRoute,
} from "./extract.js";
import {
  collectLocalFpFnSymbols,
  hasFastifyPluginSignal,
  resolvePluginTarget,
} from "./plugins.js";

function joinFastifyPaths(prefix: string, routePath: string): string {
  const cleanPrefix = prefix === "/" ? "" : prefix.replace(/\/+$/, "");
  const cleanRoute = routePath === "/" ? "" : routePath.replace(/^\/+/, "");
  if (!cleanPrefix && !cleanRoute) return "/";
  if (!cleanRoute) return cleanPrefix.startsWith("/") ? cleanPrefix : `/${cleanPrefix}`;
  return `${cleanPrefix}/${cleanRoute}`.replace(/\/+/g, "/");
}

function scopeKey(relPath: string, fnSymbol: string | null): string {
  return `${relPath}::${fnSymbol ?? "<module>"}`;
}

function hasFastifyDependency(
  repoRoot: string,
  workspaceDirs: readonly string[],
): boolean {
  const dirs = workspaceDirs.length > 0 ? workspaceDirs : [""];
  for (const relDir of dirs) {
    const pkgPath = relDir
      ? join(repoRoot, relDir, "package.json")
      : join(repoRoot, "package.json");
    if (!existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.dependencies?.fastify || pkg.devDependencies?.fastify) {
        return true;
      }
    } catch {
      // Ignore unreadable package.json files during framework detection.
    }
  }
  return false;
}

function resolveHandlerRef(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  handler: RawExprRef,
): Array<{ fnId?: `fn:${string}`; isExternal: boolean }> {
  if (handler.kind === "inline_fn") {
    return record.fnBySymbol.has(handler.name)
      ? [{ fnId: `fn:${record.relPath}#${handler.name}`, isExternal: false }]
      : [{ isExternal: false }];
  }
  if (handler.kind === "identifier") {
    return [resolveIdentifierToFunctionId(fileRecords, record, handler.name)];
  }
  if (handler.kind === "member") {
    return [
      resolveMemberHandlerToFunctionId(
        fileRecords,
        record,
        handler.objectName,
        handler.memberName,
        handler.className,
      ),
    ];
  }
  if (handler.kind === "call") {
    const resolvedArgs = handler.args
      .flatMap((arg) => resolveHandlerRef(fileRecords, record, arg))
      .filter((res) => res.fnId !== undefined);
    return resolvedArgs.length > 0
      ? resolvedArgs
      : resolveHandlerRef(fileRecords, record, handler.callee);
  }
  return [{ isExternal: false }];
}

function formatHandlerRef(handler: RawExprRef): string {
  switch (handler.kind) {
    case "string_literal":
      return JSON.stringify(handler.value);
    case "identifier":
    case "inline_fn":
    case "unknown":
      return handler.name;
    case "member":
      return `${handler.objectName}.${handler.memberName}`;
    case "array":
      return `[${handler.elements.map(formatHandlerRef).join(", ")}]`;
    case "object":
      return `{${Object.entries(handler.properties).map(([k, v]) => `${k}: ${formatHandlerRef(v)}`).join(", ")}}`;
    case "dynamic_import":
      return `import(${handler.specifier ? JSON.stringify(handler.specifier) : "<dynamic>"})`;
    case "call":
      return `${formatHandlerRef(handler.callee)}(${handler.args.map(formatHandlerRef).join(", ")})`;
  }
}

function classifyUnresolvedPluginReason(
  record: LinkableFileRecord,
  pluginRef: RawExprRef,
): UnresolvedReference["reason"] {
  if (pluginRef.kind === "dynamic_import") {
    if (!pluginRef.specifier) {
      return "dynamic";
    }
    return record.resolvedImportTargets.get(pluginRef.specifier)?.isExternal
      ? "external"
      : "unresolvable";
  }
  if (pluginRef.kind === "identifier") {
    const binding = record.bindingsByLocal.get(pluginRef.name);
    if (binding && record.resolvedImportTargets.get(binding.specifier)?.isExternal) {
      return "external";
    }
    return "unresolvable";
  }
  if (pluginRef.kind === "call" || pluginRef.kind === "unknown") {
    return "dynamic";
  }
  return "unresolvable";
}

interface PluginEdge {
  targetScopeKey: string;
  prefix: string;
  targetIsFpWrapped: boolean;
}

function linkFastifyRoutes(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
  claimCall?: (relPath: string, call: RawCall) => void,
): void {
  const pluginFnSymbolsByFile = new Map<string, Set<string>>();
  const getPluginSymbols = (relPath: string): Set<string> => {
    let set = pluginFnSymbolsByFile.get(relPath);
    if (!set) {
      set = new Set();
      pluginFnSymbolsByFile.set(relPath, set);
    }
    return set;
  };

  for (const record of fileRecords.values()) {
    for (const sym of collectLocalFpFnSymbols(record.fragment)) {
      getPluginSymbols(record.relPath).add(sym);
    }
  }

  // Fixed-point discovery so nested `register()` calls inside plugins also recognize their `firstParam`.
  let changed = true;
  while (changed) {
    changed = false;
    for (const record of fileRecords.values()) {
      const extracted = extractFileFastifyCalls(
        record.fragment,
        getPluginSymbols(record.relPath),
      );
      for (const reg of extracted.registers) {
        if (!reg.pluginRef) continue;
        const target = resolvePluginTarget(allFileRecords, record, reg.pluginRef);
        if (!target) continue;
        const targetSet = getPluginSymbols(target.targetRecord.relPath);
        if (!targetSet.has(target.fnSymbol)) {
          targetSet.add(target.fnSymbol);
          changed = true;
        }
      }
    }
  }

  const extractedByFile = new Map<
    string,
    { routes: ExtractedFastifyRoute[]; registers: ExtractedFastifyRegister[] }
  >();
  const edgesByScope = new Map<string, PluginEdge[]>();
  const registeredTargetScopes = new Set<string>();
  const allScopes = new Set<string>();

  for (const record of fileRecords.values()) {
    const extracted = extractFileFastifyCalls(
      record.fragment,
      getPluginSymbols(record.relPath),
      (call) => claimCall?.(record.relPath, call),
    );
    extractedByFile.set(record.relPath, extracted);

    for (const route of extracted.routes) {
      allScopes.add(scopeKey(record.relPath, route.fromSymbol));
    }
    for (const reg of extracted.registers) {
      const parentKey = scopeKey(record.relPath, reg.fromSymbol);
      allScopes.add(parentKey);
      const target = reg.pluginRef
        ? resolvePluginTarget(allFileRecords, record, reg.pluginRef)
        : null;
      if (reg.prefix === null) {
        if (!target || !target.isFpWrapped) {
          unresolved.push({
            kind: "route",
            from: record.fileId,
            codeSnippet: reg.codeSnippet,
            reason: "dynamic",
            line: reg.line,
          });
          continue;
        }
      }
      if (!reg.pluginRef) continue;
      if (!target) {
        unresolved.push({
          kind: "route",
          from: record.fileId,
          codeSnippet: reg.codeSnippet,
          reason: classifyUnresolvedPluginReason(record, reg.pluginRef),
          line: reg.line,
        });
        continue;
      }
      const targetKey = scopeKey(target.targetRecord.relPath, target.fnSymbol);
      allScopes.add(targetKey);
      registeredTargetScopes.add(targetKey);
      const list = edgesByScope.get(parentKey) ?? [];
      list.push({
        targetScopeKey: targetKey,
        prefix: reg.prefix ?? "",
        targetIsFpWrapped: target.isFpWrapped,
      });
      edgesByScope.set(parentKey, list);
    }
  }

  // BFS prefix propagation along the registration call graph.
  const prefixesByScope = new Map<string, Set<string>>();
  const addPrefix = (key: string, prefix: string): boolean => {
    let set = prefixesByScope.get(key);
    if (!set) {
      set = new Set();
      prefixesByScope.set(key, set);
    }
    if (set.has(prefix)) return false;
    set.add(prefix);
    return true;
  };

  const queue: Array<{ key: string; prefix: string }> = [];
  for (const key of allScopes) {
    if (!registeredTargetScopes.has(key) && addPrefix(key, "")) {
      queue.push({ key, prefix: "" });
    }
  }
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of edgesByScope.get(current.key) ?? []) {
      // `fp()` breaks encapsulation, so the caller's `{ prefix }` is not applied to it.
      const nextPrefix = edge.targetIsFpWrapped
        ? current.prefix
        : joinFastifyPaths(current.prefix, edge.prefix);
      if (addPrefix(edge.targetScopeKey, nextPrefix)) {
        queue.push({ key: edge.targetScopeKey, prefix: nextPrefix });
      }
    }
  }

  for (const record of fileRecords.values()) {
    const extracted = extractedByFile.get(record.relPath);
    if (!extracted) continue;
    for (const route of extracted.routes) {
      if (route.path === null || route.methods.length === 0) {
        unresolved.push({
          kind: "route",
          from: record.fileId,
          codeSnippet: route.codeSnippet,
          reason: "dynamic",
          line: route.line,
        });
        continue;
      }
      const key = scopeKey(record.relPath, route.fromSymbol);
      const prefixes = [...(prefixesByScope.get(key) ?? [""])].sort(compareAscii);
      for (const prefix of prefixes) {
        const fullPath = joinFastifyPaths(prefix, route.path);
        for (const method of route.methods) {
          const label = `${method} ${fullPath}`;
          const entryPointId: `entry:${string}` = `entry:http:${label}`;
          if (!entryPointNodes.has(entryPointId)) {
            entryPointNodes.set(entryPointId, {
              id: entryPointId,
              kind: "entry_point",
              parentId: record.fileId,
              label,
            });
          }
          if (!route.handler) {
            unresolved.push({
              kind: "route",
              from: record.fileId,
              codeSnippet: route.codeSnippet,
              reason: "unresolvable",
              line: route.line,
            });
            continue;
          }
          const resolvedList = resolveHandlerRef(
            allFileRecords,
            record,
            route.handler,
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
                codeSnippet: `${route.codeSnippet} [${formatHandlerRef(route.handler)}]`,
                reason: resolved.isExternal ? "external" : "unresolvable",
                line: route.line,
              });
            }
          }
        }
      }
    }
  }
}

/** Fastify `FrameworkAdapter` with canonical ID `"fastify"`. */
export const fastifyAdapter: FrameworkAdapter = {
  id: "fastify",
  detect(ctx: FrameworkDetectionContext): boolean {
    if (ctx.fileRecords.size === 0) {
      return false;
    }
    if (hasFastifyDependency(ctx.repoRoot, ctx.workspaceDirs ?? [])) {
      return true;
    }
    for (const record of ctx.fileRecords.values()) {
      if (hasFastifyImportsOrSignals(record.fragment)) {
        return true;
      }
    }
    return false;
  },
  classifyRole(file: FileRoleContext): string | undefined {
    const fpSymbols = collectLocalFpFnSymbols(file.fragment);
    const { routes } = extractFileFastifyCalls(file.fragment, fpSymbols);
    if (routes.length > 0) {
      return "api_endpoint";
    }
    if (hasFastifyPluginSignal(file.fragment)) {
      return "plugin";
    }
    return undefined;
  },
  emit(ctx: FrameworkEmitContext): void {
    linkFastifyRoutes(
      ctx.fileRecords,
      ctx.allFileRecords ?? ctx.fileRecords,
      ctx.entryPointNodes,
      ctx.addEdge,
      ctx.unresolved,
      ctx.claimCall,
    );
  },
};
