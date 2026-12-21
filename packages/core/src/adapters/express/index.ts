import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ParsedFileFragment,
  RawCall,
  RawExprRef,
} from "../../languages/ts-js/parser.js";
import {
  compareAscii,
  type Edge,
  type EntryPointNode,
  type UnresolvedReference,
} from "../../schema.js";
import {
  resolveIdentifierToFunctionId,
  resolveImportBindingTarget,
  resolveMemberHandlerToFunctionId,
  type LinkableFileRecord,
} from "../../symbol-linker.js";
import type {
  FileRoleContext,
  FrameworkAdapter,
  FrameworkDetectionContext,
  FrameworkEmitContext,
} from "../types.js";

const EXPRESS_HTTP_METHODS = new Set([
  "get", "post", "put", "patch", "delete", "options", "head", "search", "all", "use",
]);

interface ExtractedExpressRoute {
  routerVar: string;
  method: string;
  path: string | null;
  handlers: RawExprRef[];
  line: number;
  codeSnippet: string;
}

interface ExtractedExpressMount {
  parentRouterVar: string;
  prefix: string | null;
  targetRouterVars: string[];
  line: number;
  codeSnippet: string;
}

function isRouterFactoryCallee(calleeName: string): boolean {
  return calleeName === "express" || calleeName === "Router" || calleeName.endsWith(".Router");
}

function getCallReceiverVar(call: RawCall): string | null {
  if (call.calleeKind === "member" && call.objectName) return call.objectName;
  if (call.calleeKind === "this_prop_member" && call.objectName) return `this.${call.objectName}`;
  return null;
}

function collectExpressVars(fragment: ParsedFileFragment): Set<string> {
  const vars = new Set<string>();
  for (const [name, callee] of Object.entries(fragment.varInits ?? {})) {
    if (isRouterFactoryCallee(callee)) vars.add(name);
  }
  // Chained `.route("/path").<method>(...)` also marks the receiver as a router.
  for (const call of fragment.calls) {
    if (call.chain?.[0]?.method === "route" && call.rootObjectName) vars.add(call.rootObjectName);
  }
  return vars;
}

function extractHandlerRefsFromArgs(args: readonly RawExprRef[]): RawExprRef[] {
  const refs: RawExprRef[] = [];
  for (const arg of args) {
    if (arg.kind === "array") refs.push(...extractHandlerRefsFromArgs(arg.elements));
    else refs.push(arg);
  }
  return refs;
}

function extractMountTargetVars(args: readonly RawExprRef[]): string[] {
  const targets: string[] = [];
  for (const arg of args) {
    if (arg.kind === "array") targets.push(...extractMountTargetVars(arg.elements));
    else if (arg.kind === "identifier") targets.push(arg.name);
  }
  return targets;
}

function extractFileExpressCalls(
  fragment: ParsedFileFragment,
  onClaim?: (call: RawCall) => void,
): {
  routes: ExtractedExpressRoute[];
  mounts: ExtractedExpressMount[];
} {
  const expressVars = collectExpressVars(fragment);
  const routes: ExtractedExpressRoute[] = [];
  const mounts: ExtractedExpressMount[] = [];

  for (const call of fragment.calls) {
    // 1. Chained `router.route("/path").all(...).get(...).post(...)`
    if (call.chain && call.chain.length > 0 && call.calleeName && call.rootObjectName) {
      const firstStep = call.chain[0]!;
      const allStepsRoute = call.chain
        .slice(1)
        .every((s) => EXPRESS_HTTP_METHODS.has(s.method) && s.method !== "use");
      if (
        firstStep.method === "route" &&
        allStepsRoute &&
        EXPRESS_HTTP_METHODS.has(call.calleeName) &&
        call.calleeName !== "use"
      ) {
        onClaim?.(call);
        const firstArg = firstStep.args[0];
        const path = firstArg?.kind === "string_literal" ? firstArg.value : null;
        routes.push({
          routerVar: call.rootObjectName,
          method: call.calleeName.toUpperCase(),
          path,
          handlers: extractHandlerRefsFromArgs(call.args ?? []),
          line: call.line,
          codeSnippet: call.codeSnippet,
        });
        continue;
      }
      // Also claim the root `router.route("/path")` call itself so call-linker doesn't emit noise.
      if (
        call.chain.length >= 1 &&
        firstStep.method === "route" &&
        call.calleeName === "route"
      ) {
        onClaim?.(call);
        continue;
      }
    }

    // Direct `router.route("/path")` (the innermost call in a chain)
    if (call.calleeName === "route") {
      const routerVar = getCallReceiverVar(call);
      if (routerVar && expressVars.has(routerVar)) {
        onClaim?.(call);
        continue;
      }
    }

    // 2. Direct `router.<method>(...)` or `this.router.<method>(...)`
    const routerVar = getCallReceiverVar(call);
    const methodName = call.calleeName;
    if (
      !routerVar ||
      !methodName ||
      !EXPRESS_HTTP_METHODS.has(methodName) ||
      !expressVars.has(routerVar)
    ) {
      continue;
    }

    const args = call.args ?? [];
    const hasRouteArgShape =
      args.length >= 2 || (methodName === "use" && args.length === 1);
    if (!hasRouteArgShape) {
      continue;
    }

    onClaim?.(call);
    const firstArg = args[0];
    const isLiteralSlashPath =
      firstArg?.kind === "string_literal" && firstArg.value.startsWith("/");
    const pathValue = isLiteralSlashPath
      ? firstArg.value
      : methodName === "use" && args.length === 1
        ? "/"
        : null;

    if (methodName === "use") {
      const targetArgs =
        args.length === 1 && !isLiteralSlashPath ? args : args.slice(1);
      mounts.push({
        parentRouterVar: routerVar,
        prefix: pathValue,
        targetRouterVars: extractMountTargetVars(targetArgs),
        line: call.line,
        codeSnippet: call.codeSnippet,
      });
    } else {
      routes.push({
        routerVar,
        method: methodName.toUpperCase(),
        path: pathValue,
        handlers: extractHandlerRefsFromArgs(args.slice(1)),
        line: call.line,
        codeSnippet: call.codeSnippet,
      });
    }
  }

  return { routes, mounts };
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
  if (handler.kind === "identifier") return [resolveIdentifierToFunctionId(fileRecords, record, handler.name)];
  if (handler.kind === "member") {
    return [resolveMemberHandlerToFunctionId(fileRecords, record, handler.objectName, handler.memberName, handler.className)];
  }
  if (handler.kind === "call") {
    const resolvedArgs = handler.args
      .flatMap((arg) => resolveHandlerRef(fileRecords, record, arg))
      .filter((res) => res.fnId !== undefined);
    return resolvedArgs.length > 0 ? resolvedArgs : resolveHandlerRef(fileRecords, record, handler.callee);
  }
  return [{ isExternal: false }];
}

function formatHandlerRef(handler: RawExprRef): string {
  switch (handler.kind) {
    case "string_literal": return JSON.stringify(handler.value);
    case "identifier":
    case "inline_fn":
    case "unknown": return handler.name;
    case "member": return `${handler.objectName}.${handler.memberName}`;
    case "array": return `[${handler.elements.map(formatHandlerRef).join(", ")}]`;
    case "object": return `{${Object.entries(handler.properties).map(([k, v]) => `${k}: ${formatHandlerRef(v)}`).join(", ")}}`;
    case "dynamic_import": return `import(${handler.specifier ? JSON.stringify(handler.specifier) : "<dynamic>"})`;
    case "call": return `${formatHandlerRef(handler.callee)}(${handler.args.map(formatHandlerRef).join(", ")})`;
  }
}

function joinRoutePaths(prefix: string, routePath: string): string {
  const cleanPrefix = prefix === "/" ? "" : prefix.replace(/\/+$/, "");
  const cleanRoute = routePath === "/" ? "" : routePath.replace(/^\/+/, "");
  if (!cleanPrefix && !cleanRoute) return "/";
  if (!cleanRoute) return cleanPrefix.startsWith("/") ? cleanPrefix : `/${cleanPrefix}`;
  return `${cleanPrefix}/${cleanRoute}`.replace(/\/+/g, "/");
}

function routerKey(relPath: string, routerVar: string): string {
  return `${relPath}::${routerVar}`;
}

function resolveMountTargetKey(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  targetVar: string,
): string | undefined {
  if (!record.bindingsByLocal.has(targetVar)) return routerKey(record.relPath, targetVar);
  const resolved = resolveImportBindingTarget(fileRecords, record, targetVar);
  return resolved.targetRecord && resolved.targetLocalName
    ? routerKey(resolved.targetRecord.relPath, resolved.targetLocalName)
    : undefined;
}

function hasExpressDependency(repoRoot: string, workspaceDirs: readonly string[]): boolean {
  const dirs = workspaceDirs.length > 0 ? workspaceDirs : [""];
  for (const relDir of dirs) {
    const pkgPath = relDir ? join(repoRoot, relDir, "package.json") : join(repoRoot, "package.json");
    if (!existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.dependencies?.express || pkg.devDependencies?.express) return true;
    } catch {
      // Ignore unreadable package.json files during framework detection.
    }
  }
  return false;
}

function hasExpressImportsOrSignals(fragment: ParsedFileFragment): boolean {
  if (
    fragment.imports.some(
      (imp) => imp.specifier === "express" || imp.specifier?.startsWith("express/"),
    )
  ) {
    return true;
  }
  return Object.values(fragment.varInits ?? {}).some(isRouterFactoryCallee);
}

function linkExpressRoutes(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
  claimCall?: (relPath: string, call: RawCall) => void,
): void {
  const extractedByFile = new Map<
    string,
    { routes: ExtractedExpressRoute[]; mounts: ExtractedExpressMount[] }
  >();
  const routerRoutes = new Set<string>();
  const routerMounts = new Map<
    string,
    Array<{ targetRouterKey: string; prefix: string }>
  >();
  const mountedTargets = new Set<string>();
  const allRouterKeys = new Set<string>();

  for (const record of fileRecords.values()) {
    const extracted = extractFileExpressCalls(record.fragment, (call) => {
      claimCall?.(record.relPath, call);
    });
    extractedByFile.set(record.relPath, extracted);

    for (const route of extracted.routes) {
      const key = routerKey(record.relPath, route.routerVar);
      routerRoutes.add(key);
      allRouterKeys.add(key);
    }
    for (const mount of extracted.mounts) {
      const parentKey = routerKey(record.relPath, mount.parentRouterVar);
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
        const targetKey = resolveMountTargetKey(allFileRecords, record, targetVar);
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
  const addRouterPrefix = (key: string, prefix: string): boolean => {
    let set = prefixesByRouter.get(key);
    if (!set) {
      set = new Set();
      prefixesByRouter.set(key, set);
    }
    if (set.has(prefix)) {
      return false;
    }
    set.add(prefix);
    return true;
  };

  const bfsQueue: Array<{ key: string; prefix: string }> = [];
  for (const key of allRouterKeys) {
    if (!mountedTargets.has(key) && addRouterPrefix(key, "")) {
      bfsQueue.push({ key, prefix: "" });
    }
  }
  while (bfsQueue.length > 0) {
    const current = bfsQueue.shift()!;
    for (const child of routerMounts.get(current.key) ?? []) {
      const nextPrefix = joinRoutePaths(current.prefix, child.prefix);
      if (addRouterPrefix(child.targetRouterKey, nextPrefix)) {
        bfsQueue.push({ key: child.targetRouterKey, prefix: nextPrefix });
      }
    }
  }

  const useHandlesOrder = new Map<string, number>();
  const seenUseTargets = new Map<string, Set<string>>();
  for (const record of fileRecords.values()) {
    const extracted = extractedByFile.get(record.relPath);
    if (!extracted) continue;
    for (const mount of extracted.mounts) {
      if (mount.prefix === null) {
        continue;
      }
      const parentKey = routerKey(record.relPath, mount.parentRouterVar);
      const parentPrefixes = [...(prefixesByRouter.get(parentKey) ?? [""])].sort(
        compareAscii,
      );
      for (const targetVar of mount.targetRouterVars) {
        const targetKey = resolveMountTargetKey(allFileRecords, record, targetVar);
        const isSubRouter =
          targetKey !== undefined &&
          (routerRoutes.has(targetKey) ||
            (routerMounts.get(targetKey)?.length ?? 0) > 0);
        if (isSubRouter) {
          continue;
        }
        const resolved = resolveIdentifierToFunctionId(
          allFileRecords,
          record,
          targetVar,
        );
        if (!resolved.fnId) {
          continue;
        }
        for (const parentPrefix of parentPrefixes) {
          const fullPath = joinRoutePaths(parentPrefix, mount.prefix);
          const label = `USE ${fullPath}`;
          const entryPointId: `entry:${string}` = `entry:http:${label}`;
          if (!entryPointNodes.has(entryPointId)) {
            entryPointNodes.set(entryPointId, {
              id: entryPointId,
              kind: "entry_point",
              parentId: record.fileId,
              label,
            });
          }
          let seen = seenUseTargets.get(entryPointId);
          if (!seen) {
            seen = new Set();
            seenUseTargets.set(entryPointId, seen);
          }
          if (!seen.has(resolved.fnId)) {
            seen.add(resolved.fnId);
            const order = useHandlesOrder.get(entryPointId) ?? 0;
            useHandlesOrder.set(entryPointId, order + 1);
            addEdge({
              kind: "handles",
              from: entryPointId,
              to: resolved.fnId,
              order,
            });
          }
        }
      }
    }
  }

  for (const record of fileRecords.values()) {
    const extracted = extractedByFile.get(record.relPath);
    if (!extracted) continue;
    for (const route of extracted.routes) {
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
      const key = routerKey(record.relPath, route.routerVar);
      const prefixes = [...(prefixesByRouter.get(key) ?? [""])].sort(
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
        let order = 0;
        for (const handler of route.handlers) {
          const resolvedList = resolveHandlerRef(allFileRecords, record, handler);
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
                codeSnippet: `${route.codeSnippet} [${formatHandlerRef(handler)}]`,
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

/** Express `FrameworkAdapter` with canonical ID `"express"`. */
export const expressAdapter: FrameworkAdapter = {
  id: "express",
  detect(ctx: FrameworkDetectionContext): boolean {
    if (ctx.fileRecords.size === 0) {
      return false;
    }
    if (hasExpressDependency(ctx.repoRoot, ctx.workspaceDirs ?? [])) {
      return true;
    }
    for (const record of ctx.fileRecords.values()) {
      if (hasExpressImportsOrSignals(record.fragment)) {
        return true;
      }
    }
    return false;
  },
  classifyRole(file: FileRoleContext): string | undefined {
    const { routes, mounts } = extractFileExpressCalls(file.fragment);
    if (routes.length > 0 || mounts.length > 0) {
      return "api_endpoint";
    }
    return undefined;
  },
  emit(ctx: FrameworkEmitContext): void {
    linkExpressRoutes(
      ctx.fileRecords,
      ctx.allFileRecords ?? ctx.fileRecords,
      ctx.entryPointNodes,
      ctx.addEdge,
      ctx.unresolved,
      ctx.claimCall,
    );
  },
};
