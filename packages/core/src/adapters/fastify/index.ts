import type { RawCall, RawExprRef } from "../../languages/ts-js/parser.js";
import {
  compareAscii,
  type Edge,
  type EntryPointNode,
  type UnresolvedReference,
} from "../../schema.js";
import type { LinkableFileRecord } from "../../symbol-linker.js";
import {
  formatHandlerRef,
  hasPackageDependency,
  joinRoutePaths,
  resolveHandlerRef,
} from "../shared.js";
import type {
  FileRoleContext,
  FrameworkAdapter,
  FrameworkDetectionContext,
  FrameworkEmitContext,
} from "../types.js";
import { resolveAutoloadTargets } from "./autoload.js";
import {
  extractFileFastifyCalls,
  hasFastifyImportsOrSignals,
  type ExtractedFastifyHook,
  type ExtractedFastifyRegister,
  type ExtractedFastifyRoute,
} from "./extract.js";
import { emitFastifyLifecycleHandlers } from "./lifecycle.js";
import {
  collectLocalFpFnSymbols,
  hasFastifyPluginSignal,
  resolvePluginTarget,
} from "./plugins.js";

function scopeKey(relPath: string, fnSymbol: string | null): string {
  return `${relPath}::${fnSymbol ?? "<module>"}`;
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
        const autoload = resolveAutoloadTargets(
          fileRecords,
          allFileRecords,
          record,
          reg,
        );
        if (autoload) {
          if (autoload.resolved) {
            for (const { target } of autoload.targets) {
              const targetSet = getPluginSymbols(target.targetRecord.relPath);
              if (!targetSet.has(target.fnSymbol)) {
                targetSet.add(target.fnSymbol);
                changed = true;
              }
            }
          }
          continue;
        }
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
    {
      routes: ExtractedFastifyRoute[];
      registers: ExtractedFastifyRegister[];
      hooks: ExtractedFastifyHook[];
    }
  >();
  const hooksByFile = new Map<string, ExtractedFastifyHook[]>();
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
    hooksByFile.set(record.relPath, extracted.hooks);

    for (const route of extracted.routes) {
      allScopes.add(scopeKey(record.relPath, route.fromSymbol));
    }
    for (const reg of extracted.registers) {
      const parentKey = scopeKey(record.relPath, reg.fromSymbol);
      allScopes.add(parentKey);
      const autoload = reg.pluginRef
        ? resolveAutoloadTargets(fileRecords, allFileRecords, record, reg)
        : null;
      if (autoload) {
        if (!autoload.resolved) {
          unresolved.push({
            kind: "route",
            from: record.fileId,
            codeSnippet: reg.codeSnippet,
            reason: "dynamic",
            line: reg.line,
          });
          continue;
        }
        for (const { target, prefix } of autoload.targets) {
          const targetKey = scopeKey(target.targetRecord.relPath, target.fnSymbol);
          allScopes.add(targetKey);
          registeredTargetScopes.add(targetKey);
          const list = edgesByScope.get(parentKey) ?? [];
          list.push({
            targetScopeKey: targetKey,
            prefix,
            targetIsFpWrapped: target.isFpWrapped,
          });
          edgesByScope.set(parentKey, list);
        }
        continue;
      }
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
        : joinRoutePaths(current.prefix, edge.prefix);
      if (addPrefix(edge.targetScopeKey, nextPrefix)) {
        queue.push({ key: edge.targetScopeKey, prefix: nextPrefix });
      }
    }
  }

  // Collect candidate routes first so colliding `METHOD path` entries across
  // distinct files (e.g., separate app.ts / admin-app.ts servers) are disambiguated.
  const pendingRoutes: Array<{
    record: LinkableFileRecord;
    route: ExtractedFastifyRoute;
    method: string;
    label: string;
  }> = [];
  const filesByLabel = new Map<string, Set<string>>();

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
        const fullPath = joinRoutePaths(prefix, route.path);
        for (const method of route.methods) {
          const label = `${method} ${fullPath}`;
          pendingRoutes.push({ record, route, method, label });
          const files = filesByLabel.get(label) ?? new Set<string>();
          files.add(record.relPath);
          filesByLabel.set(label, files);
        }
      }
    }
  }

  const emitRefList = (
    refs: RawExprRef[] | undefined,
    record: LinkableFileRecord,
    route: ExtractedFastifyRoute,
    entryPointId: `entry:${string}`,
    nextOrder: () => number,
  ): void => {
    for (const ref of refs ?? []) {
      for (const resolved of resolveHandlerRef(allFileRecords, record, ref)) {
        if (resolved.fnId) {
          addEdge({
            kind: "handles",
            from: entryPointId,
            to: resolved.fnId,
            order: nextOrder(),
          });
        } else {
          unresolved.push({
            kind: "route",
            from: record.fileId,
            codeSnippet: `${route.codeSnippet} [${formatHandlerRef(ref)}]`,
            reason: resolved.isExternal ? "external" : "unresolvable",
            line: route.line,
          });
        }
      }
    }
  };

  for (const { record, route, label } of pendingRoutes) {
    const hasMultiFileCollision = (filesByLabel.get(label)?.size ?? 0) > 1;
    const entryPointId: `entry:${string}` = hasMultiFileCollision
      ? `entry:http:${record.relPath}:${label}`
      : `entry:http:${label}`;
    if (!entryPointNodes.has(entryPointId)) {
      entryPointNodes.set(entryPointId, {
        id: entryPointId,
        kind: "entry_point",
        parentId: record.fileId,
        label,
      });
    }
    let order = 0;
    const nextOrder = () => order++;
    emitRefList(route.preHooks, record, route, entryPointId, nextOrder);
    if (!route.handler) {
      unresolved.push({
        kind: "route",
        from: record.fileId,
        codeSnippet: route.codeSnippet,
        reason: "unresolvable",
        line: route.line,
      });
    } else {
      emitRefList([route.handler], record, route, entryPointId, nextOrder);
    }
    emitRefList(route.postHooks, record, route, entryPointId, nextOrder);
  }

  emitFastifyLifecycleHandlers(
    fileRecords,
    allFileRecords,
    hooksByFile,
    entryPointNodes,
    addEdge,
    unresolved,
  );
}

/** Fastify `FrameworkAdapter` with canonical ID `"fastify"`. */
export const fastifyAdapter: FrameworkAdapter = {
  id: "fastify",
  detect(ctx: FrameworkDetectionContext): boolean {
    if (ctx.fileRecords.size === 0) {
      return false;
    }
    if (hasPackageDependency(ctx.repoRoot, ctx.workspaceDirs ?? [], "fastify")) {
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
