import type { Edge, EntryPointNode, UnresolvedReference } from "../../schema.js";
import type { LinkableFileRecord } from "../../symbol-linker.js";
import { formatHandlerRef, resolveHandlerRef } from "../shared.js";
import type { ExtractedFastifyHook } from "./extract.js";

function lifecycleEntryInfo(
  relPath: string,
  hook: ExtractedFastifyHook,
): { entryPointId: `entry:${string}`; label: string } {
  if (hook.kind === "hook") {
    const name = hook.hookName ?? "unknown";
    return {
      entryPointId: `entry:hook:${relPath}#${name}:${hook.line}`,
      label: `HOOK ${name}`,
    };
  }
  if (hook.kind === "error_handler") {
    return {
      entryPointId: `entry:error_handler:${relPath}:${hook.line}`,
      label: `ERROR_HANDLER ${relPath}`,
    };
  }
  return {
    entryPointId: `entry:not_found:${relPath}:${hook.line}`,
    label: `NOT_FOUND_HANDLER ${relPath}`,
  };
}

/** Emit entry points and `handles` edges (or unresolved entries) for Fastify lifecycle hooks and error/404 handlers. */
export function emitFastifyLifecycleHandlers(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  hooksByFile: ReadonlyMap<string, readonly ExtractedFastifyHook[]>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
): void {
  for (const record of fileRecords.values()) {
    const hooks = hooksByFile.get(record.relPath);
    if (!hooks || hooks.length === 0) continue;

    for (const hook of hooks) {
      const { entryPointId, label } = lifecycleEntryInfo(record.relPath, hook);
      if (!entryPointNodes.has(entryPointId)) {
        entryPointNodes.set(entryPointId, {
          id: entryPointId,
          kind: "entry_point",
          parentId: record.fileId,
          label,
        });
      }

      if (!hook.handler) {
        unresolved.push({
          kind: "route",
          from: record.fileId,
          codeSnippet: hook.codeSnippet,
          reason: "unresolvable",
          line: hook.line,
        });
        continue;
      }

      let order = 0;
      for (const resolved of resolveHandlerRef(allFileRecords, record, hook.handler)) {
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
            codeSnippet: `${hook.codeSnippet} [${formatHandlerRef(hook.handler)}]`,
            reason: resolved.isExternal ? "external" : "unresolvable",
            line: hook.line,
          });
        }
      }
    }
  }
}
