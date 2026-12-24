import type { ParsedFileFragment, RawExprRef } from "../../languages/ts-js/parser.js";
import {
  resolveImportBindingTarget,
  type LinkableFileRecord,
} from "../../symbol-linker.js";

/** Collect local names imported from `"fastify-plugin"` (plus bare `"fp"` when imported). */
export function collectFpNames(fragment: ParsedFileFragment): Set<string> {
  const names = new Set<string>();
  for (const binding of fragment.importBindings) {
    if (binding.specifier === "fastify-plugin" && binding.importedName === "default") {
      names.add(binding.localName);
    }
  }
  return names;
}

function hasSkipOverride(
  fragment: ParsedFileFragment,
  symbol: string,
): boolean {
  return Boolean(
    fragment.symbolProperties?.[symbol]?.includes("skip-override"),
  );
}

/** Check whether a file imports `"fastify-plugin"`, declares an `fp(...)` call initializer, or sets `Symbol.for("skip-override")`. */
export function hasFastifyPluginSignal(fragment: ParsedFileFragment): boolean {
  for (const syms of Object.values(fragment.symbolProperties ?? {})) {
    if (syms.includes("skip-override")) {
      return true;
    }
  }
  const fpNames = collectFpNames(fragment);
  if (fpNames.size === 0) {
    return false;
  }
  for (const ref of Object.values(fragment.callInits ?? {})) {
    if (isFpCallRef(ref, fpNames)) {
      return true;
    }
  }
  return fragment.calls.some(
    (c) =>
      c.calleeKind === "identifier" &&
      c.calleeName !== undefined &&
      fpNames.has(c.calleeName),
  );
}

/** Return true if `ref` is a call to one of the file's `fastify-plugin` imports. */
export function isFpCallRef(ref: RawExprRef, fpNames: ReadonlySet<string>): boolean {
  return (
    ref.kind === "call" &&
    ref.callee.kind === "identifier" &&
    fpNames.has(ref.callee.name)
  );
}

export interface ResolvedPluginTarget {
  targetRecord: LinkableFileRecord;
  fnSymbol: string;
  isFpWrapped: boolean;
}

/**
 * Unwrap a `RawExprRef` representing a Fastify plugin (including `fp(...)` wrappers,
 * static `import('./...')`, local functions, and cross-file imports) to its target function symbol.
 */
export function resolvePluginTarget(
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  ref: RawExprRef,
  isFpWrapped = false,
  visited: Set<string> = new Set(),
): ResolvedPluginTarget | null {
  const fpNames = collectFpNames(record.fragment);

  if (ref.kind === "call" && isFpCallRef(ref, fpNames)) {
    const inner = ref.args[0];
    if (!inner) {
      return null;
    }
    return resolvePluginTarget(allFileRecords, record, inner, true, visited);
  }

  if (ref.kind === "inline_fn") {
    return record.fnBySymbol.has(ref.name)
      ? {
          targetRecord: record,
          fnSymbol: ref.name,
          isFpWrapped: isFpWrapped || hasSkipOverride(record.fragment, ref.name),
        }
      : null;
  }

  if (ref.kind === "dynamic_import") {
    if (!ref.specifier) {
      return null;
    }
    const targetInfo = record.resolvedImportTargets.get(ref.specifier);
    if (!targetInfo?.targetRel) {
      return null;
    }
    const targetRecord = allFileRecords.get(targetInfo.targetRel);
    if (!targetRecord) {
      return null;
    }
    return resolveExportedPluginInRecord(
      allFileRecords,
      targetRecord,
      "default",
      isFpWrapped,
      visited,
    );
  }

  if (ref.kind === "identifier") {
    const visitKey = `${record.relPath}::${ref.name}`;
    if (visited.has(visitKey)) {
      return null;
    }
    visited.add(visitKey);

    if (record.fnBySymbol.has(ref.name)) {
      return {
        targetRecord: record,
        fnSymbol: ref.name,
        isFpWrapped: isFpWrapped || hasSkipOverride(record.fragment, ref.name),
      };
    }
    const callInit = record.fragment.callInits?.[ref.name];
    if (callInit) {
      return resolvePluginTarget(
        allFileRecords,
        record,
        callInit,
        isFpWrapped,
        visited,
      );
    }

    const binding = record.bindingsByLocal.get(ref.name);
    if (!binding) {
      return null;
    }
    const resolved = resolveImportBindingTarget(allFileRecords, record, ref.name);
    if (resolved.targetRecord && resolved.targetLocalName) {
      if (resolved.targetRecord.fnBySymbol.has(resolved.targetLocalName)) {
        return {
          targetRecord: resolved.targetRecord,
          fnSymbol: resolved.targetLocalName,
          isFpWrapped:
            isFpWrapped ||
            hasSkipOverride(resolved.targetRecord.fragment, resolved.targetLocalName),
        };
      }
      const targetCallInit =
        resolved.targetRecord.fragment.callInits?.[resolved.targetLocalName];
      if (targetCallInit) {
        return resolvePluginTarget(
          allFileRecords,
          resolved.targetRecord,
          targetCallInit,
          isFpWrapped,
          visited,
        );
      }
    }

    // `export default fp(...)` has no staticExport entry in oxc; inspect `callInits.default`.
    if (binding.importedName === "default") {
      const targetInfo = record.resolvedImportTargets.get(binding.specifier);
      const targetRecord = targetInfo?.targetRel
        ? allFileRecords.get(targetInfo.targetRel)
        : undefined;
      if (targetRecord) {
        return resolveExportedPluginInRecord(
          allFileRecords,
          targetRecord,
          "default",
          isFpWrapped,
          visited,
        );
      }
    }
  }

  if (ref.kind === "member") {
    const visitKey = `${record.relPath}::${ref.objectName}.${ref.memberName}`;
    if (visited.has(visitKey)) {
      return null;
    }
    visited.add(visitKey);

    // Covers direct `import * as routes from "./routes"`.
    const binding = record.bindingsByLocal.get(ref.objectName);
    if (binding?.importedName === "*") {
      const targetInfo = record.resolvedImportTargets.get(binding.specifier);
      const targetRecord = targetInfo?.targetRel
        ? allFileRecords.get(targetInfo.targetRel)
        : undefined;
      if (targetRecord) {
        return resolveExportedPluginInRecord(
          allFileRecords,
          targetRecord,
          ref.memberName,
          isFpWrapped,
          visited,
        );
      }
    }

    // Covers barrel `export * as routes from "./routes"`.
    const nsResolved = resolveImportBindingTarget(
      allFileRecords,
      record,
      ref.objectName,
    );
    if (nsResolved.targetRecord && nsResolved.targetLocalName === "*") {
      return resolveExportedPluginInRecord(
        allFileRecords,
        nsResolved.targetRecord,
        ref.memberName,
        isFpWrapped,
        visited,
      );
    }

    const memberResolved = resolveImportBindingTarget(
      allFileRecords,
      record,
      ref.objectName,
      ref.memberName,
    );
    if (memberResolved.targetRecord && memberResolved.targetLocalName) {
      if (memberResolved.targetRecord.fnBySymbol.has(memberResolved.targetLocalName)) {
        return {
          targetRecord: memberResolved.targetRecord,
          fnSymbol: memberResolved.targetLocalName,
          isFpWrapped:
            isFpWrapped ||
            hasSkipOverride(
              memberResolved.targetRecord.fragment,
              memberResolved.targetLocalName,
            ),
        };
      }
      const targetCallInit =
        memberResolved.targetRecord.fragment.callInits?.[memberResolved.targetLocalName];
      if (targetCallInit) {
        return resolvePluginTarget(
          allFileRecords,
          memberResolved.targetRecord,
          targetCallInit,
          isFpWrapped,
          visited,
        );
      }
    }
  }

  return null;
}

export function resolveExportedPluginInRecord(
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  targetRecord: LinkableFileRecord,
  exportName: string,
  isFpWrapped: boolean,
  visited: Set<string>,
): ResolvedPluginTarget | null {
  const visitKey = `${targetRecord.relPath}::export:${exportName}`;
  if (visited.has(visitKey)) {
    return null;
  }
  visited.add(visitKey);

  const localName = targetRecord.exportToLocal.get(exportName);
  if (localName) {
    // Check `callInits` before `fnBySymbol` so `export const p = fp(fn)` unwraps `fp(...)`.
    const localInit = targetRecord.fragment.callInits?.[localName];
    if (localInit) {
      return resolvePluginTarget(
        allFileRecords,
        targetRecord,
        localInit,
        isFpWrapped,
        visited,
      );
    }
    if (targetRecord.fnBySymbol.has(localName)) {
      return {
        targetRecord,
        fnSymbol: localName,
        isFpWrapped: isFpWrapped || hasSkipOverride(targetRecord.fragment, localName),
      };
    }
  }

  const callInit = targetRecord.fragment.callInits?.[exportName];
  if (callInit) {
    return resolvePluginTarget(
      allFileRecords,
      targetRecord,
      callInit,
      isFpWrapped,
      visited,
    );
  }

  const reexports = targetRecord.fragment.reexports ?? [];
  for (const reexp of reexports) {
    if (reexp.exportedName !== exportName) {
      continue;
    }
    const nextInfo = targetRecord.resolvedImportTargets.get(reexp.specifier);
    const nextRecord = nextInfo?.targetRel
      ? allFileRecords.get(nextInfo.targetRel)
      : undefined;
    if (!nextRecord) {
      return null;
    }
    return resolveExportedPluginInRecord(
      allFileRecords,
      nextRecord,
      reexp.importedName,
      isFpWrapped,
      visited,
    );
  }

  // ECMA-262: `export * from` never forwards `default`.
  if (exportName !== "default") {
    for (const reexp of reexports) {
      if (reexp.exportedName !== "*") {
        continue;
      }
      const nextInfo = targetRecord.resolvedImportTargets.get(reexp.specifier);
      const nextRecord = nextInfo?.targetRel
        ? allFileRecords.get(nextInfo.targetRel)
        : undefined;
      if (!nextRecord) {
        continue;
      }
      const resolved = resolveExportedPluginInRecord(
        allFileRecords,
        nextRecord,
        exportName,
        isFpWrapped,
        visited,
      );
      if (resolved) {
        return resolved;
      }
    }
  }

  return null;
}

/** Collect all local `fp(...)`-wrapped or `Symbol.for("skip-override")` function symbols inside a single file fragment. */
export function collectLocalFpFnSymbols(
  fragment: ParsedFileFragment,
): Set<string> {
  const symbols = new Set<string>();
  const fnSymbols = new Set(fragment.functions.map((f) => f.symbol));
  for (const [sym, props] of Object.entries(fragment.symbolProperties ?? {})) {
    if (fnSymbols.has(sym) && props.includes("skip-override")) {
      symbols.add(sym);
    }
  }
  const fpNames = collectFpNames(fragment);
  if (fpNames.size === 0) {
    return symbols;
  }
  const visitRef = (ref: RawExprRef): void => {
    if (ref.kind === "inline_fn" && fnSymbols.has(ref.name)) {
      symbols.add(ref.name);
    } else if (ref.kind === "identifier" && fnSymbols.has(ref.name)) {
      symbols.add(ref.name);
    }
  };
  for (const ref of Object.values(fragment.callInits ?? {})) {
    if (isFpCallRef(ref, fpNames) && ref.kind === "call" && ref.args[0]) {
      visitRef(ref.args[0]);
    }
  }
  return symbols;
}
