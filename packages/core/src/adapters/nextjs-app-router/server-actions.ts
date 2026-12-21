import type { ParsedFileFragment } from "../../languages/ts-js/parser.js";
import { compareAscii, type Edge, type EntryPointNode } from "../../schema.js";
import type { LinkableFileRecord } from "../../symbol-linker.js";
import { resolveHandlerRef } from "../shared.js";

const USE_SERVER_DIRECTIVE = "use server";

/** Return true when a file begins with a module-level `"use server"` directive prologue. */
export function hasFileLevelUseServer(fragment: ParsedFileFragment): boolean {
  return (
    fragment.directives?.some(
      (d) => d.symbol === null && d.value === USE_SERVER_DIRECTIVE,
    ) ?? false
  );
}

/**
 * Emit `entry:action:` Entry Points and `handles` Edges for file-level exported async functions
 * and function-level `"use server"` async functions (including `<anon>@line` inline actions).
 */
export function emitServerActionEntryPoints(
  record: LinkableFileRecord,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
): void {
  const emittedFnIds = new Set<string>();
  const fileLevel = hasFileLevelUseServer(record.fragment);

  if (fileLevel) {
    const sortedExports = [...record.fragment.exports].sort((a, b) =>
      compareAscii(a.exportedName, b.exportedName),
    );
    for (const exp of sortedExports) {
      let fnIds: Array<`fn:${string}`> = [];
      const localFn = record.fnBySymbol.get(exp.localName);
      if (localFn) {
        if (!localFn.isAsync) {
          continue;
        }
        fnIds = [`fn:${record.relPath}#${exp.localName}`];
      } else {
        const initCall = record.fragment.callInits?.[exp.localName];
        if (initCall) {
          // Only same-file targets can be defined as actions inside a `"use server"` file.
          fnIds = resolveHandlerRef(allFileRecords, record, initCall)
            .map((r) => r.fnId)
            .filter(
              (id): id is `fn:${string}` =>
                id !== undefined && id.startsWith(`fn:${record.relPath}#`),
            );
        }
      }
      if (fnIds.length === 0) {
        continue;
      }
      const entryPointId: `entry:${string}` = `entry:action:${record.relPath}#${exp.exportedName}`;
      if (!entryPointNodes.has(entryPointId)) {
        entryPointNodes.set(entryPointId, {
          id: entryPointId,
          kind: "entry_point",
          parentId: record.fileId,
          label: `ACTION ${exp.exportedName}`,
        });
      }
      fnIds.forEach((fnId, order) => {
        emittedFnIds.add(fnId);
        addEdge({
          kind: "handles",
          from: entryPointId,
          to: fnId,
          order,
        });
      });
    }
  }

  for (const directive of record.fragment.directives ?? []) {
    if (directive.value !== USE_SERVER_DIRECTIVE || directive.symbol === null) {
      continue;
    }
    const fn = record.fnBySymbol.get(directive.symbol);
    // Next.js only treats `"use server"` as a Server Action inside an `async` function body.
    if (!fn || !fn.isAsync) {
      continue;
    }
    const fnId: `fn:${string}` = `fn:${record.relPath}#${fn.symbol}`;
    if (emittedFnIds.has(fnId)) {
      continue;
    }
    let actionName = fn.isAnonymous ? `<anon>@${fn.startLine}` : fn.symbol;
    let entryPointId: `entry:${string}` = `entry:action:${record.relPath}#${actionName}`;
    if (entryPointNodes.has(entryPointId)) {
      const colMatch = /:C(\d+)$/.exec(fn.symbol);
      actionName = colMatch ? `${actionName}:${colMatch[1]}` : fn.symbol;
      entryPointId = `entry:action:${record.relPath}#${actionName}`;
    }
    entryPointNodes.set(entryPointId, {
      id: entryPointId,
      kind: "entry_point",
      parentId: record.fileId,
      label: `ACTION ${actionName}`,
    });
    emittedFnIds.add(fnId);
    addEdge({
      kind: "handles",
      from: entryPointId,
      to: fnId,
      order: 0,
    });
  }
}
