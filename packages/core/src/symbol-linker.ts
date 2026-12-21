import { isCjsPath } from "./languages/ts-js/parser-cjs.js";
import type { ParsedFileFragment, RawFunction } from "./languages/ts-js/parser.js";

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
    {
      localName: string;
      specifier: string;
      importedName: string;
      isRequire?: boolean;
    }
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

interface ResolvedExport {
  targetRecord?: LinkableFileRecord;
  targetLocalName?: string;
  isExternal: boolean;
  isAmbiguous?: boolean;
}

function resolveExportInRecord(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  targetRecord: LinkableFileRecord,
  exportedName: string,
  visited: Set<string>,
): ResolvedExport {
  const visitKey = `${targetRecord.relPath}#${exportedName}`;
  if (visited.has(visitKey)) {
    return { isExternal: false };
  }
  visited.add(visitKey);
  try {
    const directLocal = targetRecord.exportToLocal.get(exportedName);
    if (directLocal !== undefined) {
      return { targetRecord, targetLocalName: directLocal, isExternal: false };
    }
    // Anonymous `export default <expr>` has no `localName` in oxc staticExports;
    // parser records its receiver/class under the `"default"` key instead.
    if (
      exportedName === "default" &&
      (targetRecord.fragment.instanceClasses?.default ||
        targetRecord.fragment.bindingOrigins?.default)
    ) {
      return { targetRecord, targetLocalName: "default", isExternal: false };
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
        // Explicit re-export shadows any `export *` branch even when its target is unresolved.
        return { isExternal: false };
      }
      if (reexp.importedName === "*") {
        return {
          targetRecord: nextRecord,
          targetLocalName: "*",
          isExternal: false,
        };
      }
      return resolveExportInRecord(
        fileRecords,
        nextRecord,
        reexp.importedName,
        visited,
      );
    }

    // ECMA-262: `export * from` never forwards `default`.
    if (exportedName === "default") {
      return { isExternal: false };
    }

    let starMatch: ResolvedExport | undefined;

    for (const reexp of reexports) {
      if (reexp.exportedName !== "*") {
        continue;
      }
      const { nextRecord, isExternal } = resolveReexportTarget(
        fileRecords,
        targetRecord,
        reexp.specifier,
      );
      if (isExternal) {
        if (!starMatch) {
          starMatch = { isExternal: true };
        }
        continue;
      }
      if (!nextRecord) {
        continue;
      }
      const resolved = resolveExportInRecord(
        fileRecords,
        nextRecord,
        exportedName,
        visited,
      );
      if (resolved.isAmbiguous) {
        return { isExternal: false, isAmbiguous: true };
      }
      if (resolved.targetRecord && resolved.targetLocalName) {
        if (starMatch?.targetRecord && starMatch.targetLocalName) {
          const sameBinding =
            starMatch.targetRecord.relPath === resolved.targetRecord.relPath &&
            starMatch.targetLocalName === resolved.targetLocalName;
          if (!sameBinding) {
            return { isExternal: false, isAmbiguous: true };
          }
        } else {
          starMatch = resolved;
        }
      } else if (resolved.isExternal && !starMatch) {
        starMatch = resolved;
      }
    }

    return starMatch ?? { isExternal: false };
  } finally {
    // Delete on unwind so diamond `export *` branches can each reach the shared binding.
    visited.delete(visitKey);
  }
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
  visited?: Set<string>,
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
  // Follow unwrapped `.bind(...)` aliases stored in `callInits`.
  const callInit = record.fragment.callInits?.[identName];
  if (callInit?.kind === "identifier" && callInit.name !== identName) {
    const seen = visited ?? new Set<string>([`${record.relPath}#${identName}`]);
    const nextKey = `${record.relPath}#${callInit.name}`;
    if (!seen.has(nextKey)) {
      seen.add(nextKey);
      return resolveIdentifierToFunctionId(
        fileRecords,
        record,
        callInit.name,
        seen,
      );
    }
  }
  if (callInit?.kind === "member") {
    return resolveMemberHandlerToFunctionId(
      fileRecords,
      record,
      callInit.objectName,
      callInit.memberName,
      callInit.className,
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

function resolveExportMemberInRecord(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  targetRecord: LinkableFileRecord,
  memberName: string,
): { fnId?: `fn:${string}`; isExternal: boolean } {
  const resolved = resolveExportInRecord(
    fileRecords,
    targetRecord,
    memberName,
    new Set<string>(),
  );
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
  if (memberName !== "default") {
    const defResolved = resolveExportInRecord(
      fileRecords,
      targetRecord,
      "default",
      new Set<string>(),
    );
    if (defResolved.targetRecord && defResolved.targetLocalName) {
      const targetFnId = lookupMemberSymbol(
        defResolved.targetRecord,
        defResolved.targetLocalName,
        memberName,
      );
      if (targetFnId) {
        return { fnId: targetFnId, isExternal: false };
      }
    }
  }
  return { isExternal: false };
}

/** Resolve a named or default export (including re-exports) in `record` to a Function Node ID. */
export function resolveExportToFunctionId(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  exportedName: string,
): { fnId?: `fn:${string}`; isExternal: boolean } {
  const resolved = resolveExportInRecord(
    fileRecords,
    record,
    exportedName,
    new Set<string>(),
  );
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
}

/** Resolve a static `require(spec)` call (or `.member` access) directly to a Function Node ID. */
export function resolveExportMemberToFunctionId(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  specifier: string,
  memberName: string,
): { fnId?: `fn:${string}`; isExternal: boolean } {
  const targetInfo = record.resolvedImportTargets.get(specifier);
  if (!targetInfo) {
    return { isExternal: false };
  }
  if (targetInfo.isExternal) {
    return { isExternal: true };
  }
  const targetRecord = targetInfo.targetRel
    ? fileRecords.get(targetInfo.targetRel)
    : undefined;
  if (!targetRecord) {
    return { isExternal: false };
  }
  return resolveExportMemberInRecord(fileRecords, targetRecord, memberName);
}

/** Resolve a member access (local object, class instance, `this`, or imported binding/namespace) to a Function Node ID. */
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
  // In CJS (`const m = require('./x')`) or ESM default-importing a `.cjs`/`.cts` file,
  // member access falls back to named exports when there is no `default` export.
  if (!resolved.targetRecord || !resolved.targetLocalName) {
    if (binding.importedName === "default") {
      const targetInfo = record.resolvedImportTargets.get(binding.specifier);
      const targetRec = targetInfo?.targetRel
        ? fileRecords.get(targetInfo.targetRel)
        : undefined;
      if (targetRec && (binding.isRequire || isCjsPath(targetRec.relPath))) {
        return resolveExportMemberInRecord(fileRecords, targetRec, memberName);
      }
    }
    return { isExternal: false };
  }
  const isNamespaceReexport =
    binding.importedName !== "*" && resolved.targetLocalName === "*";
  const fnTarget = isNamespaceReexport
    ? resolveExportInRecord(
        fileRecords,
        resolved.targetRecord,
        memberName,
        new Set<string>(),
      )
    : binding.importedName === "*"
      ? resolved
      : undefined;
  if (fnTarget) {
    if (fnTarget.isExternal) {
      return { isExternal: true };
    }
    if (
      fnTarget.targetRecord &&
      fnTarget.targetLocalName &&
      fnTarget.targetRecord.fnBySymbol.has(fnTarget.targetLocalName)
    ) {
      return {
        fnId: `fn:${fnTarget.targetRecord.relPath}#${fnTarget.targetLocalName}`,
        isExternal: false,
      };
    }
    if (isNamespaceReexport) {
      return { isExternal: false };
    }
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
