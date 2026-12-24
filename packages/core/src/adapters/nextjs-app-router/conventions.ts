import type { RawExprRef } from "../../languages/ts-js/parser.js";
import type { Edge, EntryPointNode, UnresolvedReference } from "../../schema.js";
import {
  resolveExportToFunctionId,
  type LinkableFileRecord,
} from "../../symbol-linker.js";
import { resolveHandlerRef } from "../shared.js";

const INSTRUMENTATION_EXPORT_CANDIDATES = [
  "register",
  "onRequestError",
] as const;

export interface MetadataRouteTarget {
  routePath: string;
  fileName: string;
  slotPrefix: string;
  slotSuffix: string;
}

function isExternalCallInit(
  record: LinkableFileRecord,
  callInit: RawExprRef | undefined,
): boolean {
  if (!callInit || callInit.kind !== "call") {
    return false;
  }
  const calleeName =
    callInit.callee.kind === "identifier"
      ? callInit.callee.name
      : callInit.callee.kind === "member"
        ? callInit.callee.objectName
        : undefined;
  if (!calleeName) {
    return false;
  }
  const binding = record.bindingsByLocal.get(calleeName);
  return binding
    ? (record.resolvedImportTargets.get(binding.specifier)?.isExternal ?? false)
    : false;
}

/** Emit `entry:instrumentation:` Entry Points for exported `register` / `onRequestError` hooks. */
export function emitInstrumentationEntryPoint(
  record: LinkableFileRecord,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
): void {
  for (const exportName of INSTRUMENTATION_EXPORT_CANDIDATES) {
    const isDeclared =
      record.exportToLocal.has(exportName) ||
      (record.fragment.reexports?.some((r) => r.exportedName === exportName) ?? false);
    const resolved = resolveExportToFunctionId(
      allFileRecords,
      record,
      exportName,
    );
    const entryPointId: `entry:${string}` = `entry:instrumentation:${record.relPath}#${exportName}`;
    const ensureEntryPoint = (): void => {
      if (!entryPointNodes.has(entryPointId)) {
        entryPointNodes.set(entryPointId, {
          id: entryPointId,
          kind: "entry_point",
          parentId: record.fileId,
          label: `INSTRUMENTATION ${exportName}`,
        });
      }
    };

    if (resolved.fnId) {
      ensureEntryPoint();
      addEdge({
        kind: "handles",
        from: entryPointId,
        to: resolved.fnId,
        order: 0,
      });
      continue;
    }

    if (!isDeclared) {
      continue;
    }

    const localName = record.exportToLocal.get(exportName) ?? exportName;
    const callInit = record.fragment.callInits?.[localName];
    let hasExternalCall = false;
    if (callInit) {
      const resolvedFromCall = resolveHandlerRef(allFileRecords, record, callInit);
      let order = 0;
      for (const item of resolvedFromCall) {
        if (item.fnId) {
          ensureEntryPoint();
          addEdge({
            kind: "handles",
            from: entryPointId,
            to: item.fnId,
            order: order++,
          });
        } else if (item.isExternal) {
          hasExternalCall = true;
        }
      }
      if (order > 0) {
        continue;
      }
    }

    ensureEntryPoint();
    const isExternal =
      resolved.isExternal ||
      hasExternalCall ||
      isExternalCallInit(record, callInit);
    unresolved.push({
      kind: "route",
      from: record.fileId,
      codeSnippet: exportName,
      reason: isExternal ? "external" : "unresolvable",
    });
  }
}

/** Emit `entry:http:GET` Entry Points for Next.js code-based metadata route files. */
export function emitMetadataRouteEntryPoint(
  target: MetadataRouteTarget,
  record: LinkableFileRecord,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
): void {
  const dotIdx = target.fileName.lastIndexOf(".");
  const baseName =
    dotIdx === -1 ? target.fileName : target.fileName.slice(0, dotIdx);
  const fullPath =
    target.routePath === "/"
      ? `/${baseName}`
      : `${target.routePath}/${baseName}`;
  const label = `GET ${fullPath}${target.slotSuffix}`;
  const entryPointId: `entry:${string}` = `entry:http:${target.slotPrefix}GET ${fullPath}`;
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
