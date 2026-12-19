import type {
  ParsedFileFragment,
  RawExpressHandlerRef,
  RawFunction,
} from "./parser.js";
import {
  compareAscii,
  type Edge,
  type EntryPointNode,
  type UnresolvedReference,
} from "./schema.js";

export interface LinkableFileRecord {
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

function resolveReexportTarget(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  targetRecord: LinkableFileRecord,
  specifier: string,
): { nextRecord?: LinkableFileRecord; isExternal: boolean } {
  const nextTargetInfo = targetRecord.resolvedImportTargets.get(specifier);
  if (!nextTargetInfo) {
    return { isExternal: false };
  }
  if (nextTargetInfo.isExternal) {
    return { isExternal: true };
  }
  const nextRecord = nextTargetInfo.targetRel
    ? fileRecords.get(nextTargetInfo.targetRel)
    : undefined;
  return { nextRecord, isExternal: false };
}

function resolveExportInRecord(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  targetRecord: LinkableFileRecord,
  exportedName: string,
  visited: Set<string>,
): {
  targetRecord?: LinkableFileRecord;
  targetLocalName?: string;
  isExternal: boolean;
} {
  const visitKey = `${targetRecord.relPath}#${exportedName}`;
  if (visited.has(visitKey)) {
    return { isExternal: false };
  }
  visited.add(visitKey);

  const directLocal = targetRecord.exportToLocal.get(exportedName);
  if (directLocal !== undefined) {
    return { targetRecord, targetLocalName: directLocal, isExternal: false };
  }
  if (targetRecord.fnBySymbol.has(exportedName)) {
    return { targetRecord, targetLocalName: exportedName, isExternal: false };
  }

  const reexports = targetRecord.fragment.reexports ?? [];
  for (const reexp of reexports) {
    if (reexp.exportedName !== exportedName) {
      continue;
    }
    const { nextRecord, isExternal } = resolveReexportTarget(
      fileRecords,
      targetRecord,
      reexp.specifier,
    );
    if (isExternal) {
      return { isExternal: true };
    }
    if (!nextRecord) {
      continue;
    }
    return resolveExportInRecord(
      fileRecords,
      nextRecord,
      reexp.importedName,
      visited,
    );
  }

  for (const reexp of reexports) {
    if (reexp.exportedName !== "*") {
      continue;
    }
    const { nextRecord } = resolveReexportTarget(
      fileRecords,
      targetRecord,
      reexp.specifier,
    );
    if (!nextRecord) {
      continue;
    }
    const resolved = resolveExportInRecord(
      fileRecords,
      nextRecord,
      exportedName,
      visited,
    );
    if (resolved.targetRecord || resolved.isExternal) {
      return resolved;
    }
  }

  return { targetRecord, targetLocalName: exportedName, isExternal: false };
}

/** Resolve an imported local identifier (or namespace member) to its target file record and exported local name. */
export function resolveImportBindingTarget(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  localName: string,
  overrideMemberName?: string,
): {
  targetRecord?: LinkableFileRecord;
  targetLocalName?: string;
  isExternal: boolean;
} {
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
  return resolveExportInRecord(
    fileRecords,
    targetRecord,
    exportedName,
    new Set<string>(),
  );
}

/** Resolve a local or statically imported identifier to a Function Node ID. */
export function resolveIdentifierToFunctionId(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  identName: string,
): { fnId?: `fn:${string}`; isExternal: boolean } {
  if (record.fnBySymbol.has(identName)) {
    return { fnId: `fn:${record.relPath}#${identName}`, isExternal: false };
  }
  const resolved = resolveImportBindingTarget(fileRecords, record, identName);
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
  const destructured = record.fragment.destructuredBindings?.[identName];
  if (destructured) {
    return resolveMemberHandlerToFunctionId(
      fileRecords,
      record,
      destructured.objectName,
      destructured.memberName,
    );
  }
  return { isExternal: false };
}

function lookupMemberSymbol(
  record: LinkableFileRecord,
  ownerName: string,
  memberName: string,
): `fn:${string}` | undefined {
  const objSym = `${ownerName}.${memberName}`;
  if (record.fnBySymbol.has(objSym)) {
    return `fn:${record.relPath}#${objSym}`;
  }
  const className = record.fragment.instanceClasses?.[ownerName];
  if (className) {
    const sym = `${className}.${memberName}`;
    if (record.fnBySymbol.has(sym)) {
      return `fn:${record.relPath}#${sym}`;
    }
  }
  return undefined;
}

export function resolveMemberHandlerToFunctionId(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  objectName: string,
  memberName: string,
  className?: string,
): { fnId?: `fn:${string}`; isExternal: boolean } {
  if (objectName === "this" && className) {
    const sym = `${className}.${memberName}`;
    if (record.fnBySymbol.has(sym)) {
      return { fnId: `fn:${record.relPath}#${sym}`, isExternal: false };
    }
    return { isExternal: false };
  }

  const localFnId = lookupMemberSymbol(record, objectName, memberName);
  if (localFnId) {
    return { fnId: localFnId, isExternal: false };
  }

  const binding = record.bindingsByLocal.get(objectName);
  if (!binding) {
    return { isExternal: false };
  }
  const resolved = resolveImportBindingTarget(
    fileRecords,
    record,
    objectName,
    binding.importedName === "*" ? memberName : undefined,
  );
  if (resolved.isExternal) {
    return { isExternal: true };
  }
  if (!resolved.targetRecord || !resolved.targetLocalName) {
    return { isExternal: false };
  }
  if (
    binding.importedName === "*" &&
    resolved.targetRecord.fnBySymbol.has(resolved.targetLocalName)
  ) {
    return {
      fnId: `fn:${resolved.targetRecord.relPath}#${resolved.targetLocalName}`,
      isExternal: false,
    };
  }
  const targetFnId = lookupMemberSymbol(
    resolved.targetRecord,
    resolved.targetLocalName,
    memberName,
  );
  if (targetFnId) {
    return { fnId: targetFnId, isExternal: false };
  }
  return { isExternal: false };
}

function resolveHandlerRef(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  handler: RawExpressHandlerRef,
): Array<{ fnId?: `fn:${string}`; isExternal: boolean }> {
  if (handler.kind === "inline_fn") {
    if (record.fnBySymbol.has(handler.name)) {
      return [{ fnId: `fn:${record.relPath}#${handler.name}`, isExternal: false }];
    }
    return [{ isExternal: false }];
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
    if (resolvedArgs.length > 0) {
      return resolvedArgs;
    }
    return resolveHandlerRef(fileRecords, record, handler.callee);
  }
  return [{ isExternal: false }];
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

function routerKey(relPath: string, routerVar: string): string {
  return `${relPath}::${routerVar}`;
}

function resolveMountTargetKey(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  targetVar: string,
): string | undefined {
  if (record.bindingsByLocal.has(targetVar)) {
    const resolved = resolveImportBindingTarget(fileRecords, record, targetVar);
    if (resolved.targetRecord && resolved.targetLocalName) {
      return routerKey(resolved.targetRecord.relPath, resolved.targetLocalName);
    }
    return undefined;
  }
  return routerKey(record.relPath, targetVar);
}

/** Stitch Express `app.use` mounts across files and emit Entry Points, ordered `handles` Edges, and `route` Unresolved References. */
export function linkExpressRoutes(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
): void {
  const routerRoutes = new Set<string>();
  const routerMounts = new Map<
    string,
    Array<{ targetRouterKey: string; prefix: string }>
  >();
  const mountedTargets = new Set<string>();
  const allRouterKeys = new Set<string>();

  for (const record of fileRecords.values()) {
    for (const route of record.fragment.expressRoutes) {
      const key = routerKey(record.relPath, route.routerVar);
      routerRoutes.add(key);
      allRouterKeys.add(key);
    }
    for (const mount of record.fragment.expressMounts) {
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
        const targetKey = resolveMountTargetKey(fileRecords, record, targetVar);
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

  // Emit USE EntryPoints for middleware functions mounted via app.use(...) when target is not a sub-router.
  const useHandlesOrder = new Map<string, number>();
  const seenUseTargets = new Map<string, Set<string>>();
  for (const record of fileRecords.values()) {
    for (const mount of record.fragment.expressMounts) {
      if (mount.prefix === null) {
        continue;
      }
      const parentKey = routerKey(record.relPath, mount.parentRouterVar);
      const parentPrefixes = [...(prefixesByRouter.get(parentKey) ?? [""])].sort(
        compareAscii,
      );
      for (const targetVar of mount.targetRouterVars) {
        const targetKey = resolveMountTargetKey(fileRecords, record, targetVar);
        const isSubRouter =
          targetKey !== undefined &&
          (routerRoutes.has(targetKey) ||
            (routerMounts.get(targetKey)?.length ?? 0) > 0);
        if (isSubRouter) {
          continue;
        }
        const resolved = resolveIdentifierToFunctionId(
          fileRecords,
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
          const resolvedList = resolveHandlerRef(fileRecords, record, handler);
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
                codeSnippet: route.codeSnippet,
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
