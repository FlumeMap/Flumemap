import type { ParsedFileFragment, RawFunction } from "./parser.js";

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
