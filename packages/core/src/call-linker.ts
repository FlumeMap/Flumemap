import type { RawCall, RawExprRef } from "./languages/ts-js/parser.js";
import {
  resolveExportMemberToFunctionId,
  resolveIdentifierToFunctionId,
  resolveImportBindingTarget,
  resolveMemberHandlerToFunctionId,
  type LinkableFileRecord,
} from "./symbol-linker.js";
import type {
  Edge,
  NodeId,
  UnresolvedReason,
  UnresolvedReference,
} from "./schema.js";

/** Link `calls` Edges and classify unresolved call sites across parsed files. */
export function linkCallEdges(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  jsGlobals: ReadonlySet<string>,
  builtinPrototypeMethods: ReadonlySet<string>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
  claimedCalls?: ReadonlyMap<string, ReadonlySet<RawCall>>,
): void {
  for (const record of fileRecords.values()) {
    const {
      relPath,
      fileId,
      fragment,
      fnBySymbol,
      bindingsByLocal,
      resolvedImportTargets,
    } = record;
    const typeBindingsByLocal = new Map(
      (fragment.typeImportBindings ?? []).map((b) => [b.localName, b]),
    );

    const isExternalBinding = (
      currentRecord: LinkableFileRecord,
      name: string,
      visited: Set<string>,
    ): boolean => {
      const visitKey = `${currentRecord.relPath}#${name}`;
      if (visited.has(visitKey)) {
        return false;
      }
      visited.add(visitKey);

      const binding = currentRecord.bindingsByLocal.get(name);
      if (binding) {
        const targetInfo = currentRecord.resolvedImportTargets.get(
          binding.specifier,
        );
        if (targetInfo?.isExternal) {
          return true;
        }
        if (targetInfo?.targetRel) {
          const resolved = resolveImportBindingTarget(
            fileRecords,
            currentRecord,
            name,
          );
          if (resolved.isExternal) {
            return true;
          }
          if (resolved.targetRecord && resolved.targetLocalName) {
            return isExternalBinding(
              resolved.targetRecord,
              resolved.targetLocalName,
              visited,
            );
          }
        }
        return false;
      }

      const originRoot = currentRecord.fragment.bindingOrigins?.[name];
      if (originRoot && originRoot !== name) {
        return isExternalBinding(currentRecord, originRoot, visited);
      }

      const callInit = currentRecord.fragment.callInits?.[name];
      if (callInit && isExternalExprRef(currentRecord, callInit, visited)) {
        return true;
      }

      return false;
    };

    const isExternalExprRef = (
      currentRecord: LinkableFileRecord,
      ref: RawExprRef,
      visited: Set<string>,
    ): boolean => {
      if (ref.kind === "identifier") {
        return isExternalBinding(currentRecord, ref.name, visited);
      }
      if (ref.kind === "member") {
        return isExternalBinding(currentRecord, ref.objectName, visited);
      }
      if (ref.kind === "call") {
        return isExternalExprRef(currentRecord, ref.callee, visited);
      }
      return false;
    };

    const isExternalRootOrType = (
      rootName?: string,
      typeName?: string,
    ): boolean => {
      if (rootName) {
        if (jsGlobals.has(rootName)) {
          return true;
        }
        if (isExternalBinding(record, rootName, new Set())) {
          return true;
        }
      }
      if (typeName) {
        const typeBinding =
          bindingsByLocal.get(typeName) ?? typeBindingsByLocal.get(typeName);
        if (
          typeBinding &&
          resolvedImportTargets.get(typeBinding.specifier)?.isExternal
        ) {
          return true;
        }
      }
      return false;
    };

    const fileClaimedCalls = claimedCalls?.get(relPath);
    for (const call of fragment.calls) {
      if (fileClaimedCalls?.has(call)) {
        continue;
      }
      const fromNodeId: NodeId = call.fromSymbol
        ? `fn:${relPath}#${call.fromSymbol}`
        : fileId;
      let reason: UnresolvedReason = "dynamic";

      if (call.requireSpecifier && call.calleeName) {
        const resolved = resolveExportMemberToFunctionId(
          fileRecords,
          record,
          call.requireSpecifier,
          call.calleeName,
        );
        if (resolved.fnId) {
          addEdge({ kind: "calls", from: fromNodeId, to: resolved.fnId });
          continue;
        }
        if (resolved.isExternal) {
          reason = "external";
        }
      } else if (call.calleeKind === "identifier" && call.calleeName) {
        const resolved = resolveIdentifierToFunctionId(
          fileRecords,
          record,
          call.calleeName,
        );
        if (resolved.fnId) {
          addEdge({ kind: "calls", from: fromNodeId, to: resolved.fnId });
          continue;
        }
        if (jsGlobals.has(call.calleeName)) {
          continue;
        }
        if (
          resolved.isExternal ||
          isExternalBinding(record, call.calleeName, new Set())
        ) {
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
        call.calleeKind === "this_prop_member" &&
        call.objectName &&
        call.calleeName
      ) {
        const enclosingFn = call.fromSymbol
          ? fnBySymbol.get(call.fromSymbol)
          : undefined;
        const propTarget = enclosingFn?.className
          ? fragment.instanceClasses?.[
              `${enclosingFn.className}.${call.objectName}`
            ]
          : undefined;
        if (propTarget) {
          const resolved = resolveMemberHandlerToFunctionId(
            fileRecords,
            record,
            propTarget,
            call.calleeName,
          );
          if (resolved.fnId) {
            addEdge({ kind: "calls", from: fromNodeId, to: resolved.fnId });
            continue;
          }
          if (
            resolved.isExternal ||
            isExternalRootOrType(undefined, propTarget)
          ) {
            reason = "external";
          }
        }
      } else if (
        call.calleeKind === "member" &&
        call.objectName &&
        call.calleeName
      ) {
        const resolved = resolveMemberHandlerToFunctionId(
          fileRecords,
          record,
          call.objectName,
          call.calleeName,
        );
        if (resolved.fnId) {
          addEdge({ kind: "calls", from: fromNodeId, to: resolved.fnId });
          continue;
        }
        if (
          resolved.isExternal ||
          isExternalBinding(record, call.objectName, new Set()) ||
          isExternalRootOrType(undefined, call.objectTypeName)
        ) {
          reason = "external";
        } else if (
          !bindingsByLocal.has(call.objectName) &&
          (jsGlobals.has(call.objectName) ||
            builtinPrototypeMethods.has(call.calleeName))
        ) {
          continue;
        }
      } else if (
        call.calleeKind === "dynamic" &&
        isExternalRootOrType(call.rootObjectName, call.objectTypeName)
      ) {
        reason = "external";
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
}
