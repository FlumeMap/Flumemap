import { posix } from "node:path";
import type { RawExprRef } from "../../languages/ts-js/parser.js";
import { compareAscii } from "../../schema.js";
import type { LinkableFileRecord } from "../../symbol-linker.js";
import { joinRoutePaths } from "../shared.js";
import type { ExtractedFastifyRegister } from "./extract.js";
import {
  resolveExportedPluginInRecord,
  type ResolvedPluginTarget,
} from "./plugins.js";

const AUTOLOAD_PACKAGES = new Set(["@fastify/autoload", "fastify-autoload"]);

export interface AutoloadTarget {
  target: ResolvedPluginTarget;
  prefix: string;
}

export interface AutoloadResolution {
  resolved: boolean;
  targets: AutoloadTarget[];
}

function isAutoloadBinding(
  record: LinkableFileRecord,
  pluginRef: RawExprRef,
): boolean {
  if (pluginRef.kind !== "identifier") {
    return false;
  }
  const binding = record.bindingsByLocal.get(pluginRef.name);
  return Boolean(
    binding &&
      binding.importedName === "default" &&
      AUTOLOAD_PACKAGES.has(binding.specifier),
  );
}

function joinPosixDir(baseDir: string, ...segments: string[]): string {
  const joined = baseDir ? posix.join(baseDir, ...segments) : posix.join(...segments);
  const normalized = posix.normalize(joined).replace(/^\.\//, "").replace(/\/+$/, "");
  return normalized === "." ? "" : normalized;
}

function isPathJoinCall(callee: RawExprRef): boolean {
  if (callee.kind === "identifier" && callee.name === "join") {
    return true;
  }
  return (
    callee.kind === "member" &&
    callee.memberName === "join" &&
    callee.objectName === "path"
  );
}

function resolveAutoloadDir(
  callerRelPath: string,
  dirRef: RawExprRef | undefined,
): string | null {
  if (!dirRef) {
    return null;
  }
  const rawCallerDir = posix.dirname(callerRelPath);
  const callerDir = rawCallerDir === "." ? "" : rawCallerDir;

  if (dirRef.kind === "string_literal") {
    return joinPosixDir(callerDir, dirRef.value);
  }

  if (dirRef.kind === "call" && isPathJoinCall(dirRef.callee)) {
    const first = dirRef.args[0];
    if (first?.kind === "identifier" && first.name === "__dirname") {
      const segments: string[] = [];
      for (let i = 1; i < dirRef.args.length; i++) {
        const arg = dirRef.args[i];
        if (arg?.kind !== "string_literal") {
          return null;
        }
        segments.push(arg.value);
      }
      return joinPosixDir(callerDir, ...segments);
    }
  }

  // `import.meta.dirname` and `new URL(...)` currently collapse to `{ kind: "unknown" }` in `RawExprRef`.
  return null;
}

function extractAutoloadOptions(
  optsRef: RawExprRef | undefined,
  codeSnippet: string,
): {
  dirRef: RawExprRef | undefined;
  dirNameRoutePrefix: boolean;
  explicitPrefix: string;
} | null {
  if (!optsRef || optsRef.kind !== "object") {
    return null;
  }

  // `RawExprRef` does not yet carry a boolean literal variant, so fall back to single-line snippet inspection.
  let dirNameRoutePrefix = true;
  if ("dirNameRoutePrefix" in optsRef.properties) {
    if (/\bdirNameRoutePrefix\s*:\s*false\b/.test(codeSnippet)) {
      dirNameRoutePrefix = false;
    }
  }

  let explicitPrefix = "";
  const optionsProp = optsRef.properties.options;
  if (optionsProp?.kind === "object" && "prefix" in optionsProp.properties) {
    const prefixRef = optionsProp.properties.prefix;
    if (prefixRef?.kind === "string_literal") {
      explicitPrefix = prefixRef.value;
    }
  }

  return {
    dirRef: optsRef.properties.dir,
    dirNameRoutePrefix,
    explicitPrefix,
  };
}

/**
 * Resolve an `app.register(AutoLoad, opts)` call to matching default-exported plugins
 * under `opts.dir`. Returns `null` when `reg.pluginRef` is not an `@fastify/autoload` import.
 */
export function resolveAutoloadTargets(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  allFileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  reg: ExtractedFastifyRegister,
): AutoloadResolution | null {
  if (!reg.pluginRef || !isAutoloadBinding(record, reg.pluginRef)) {
    return null;
  }

  const opts = extractAutoloadOptions(reg.optsRef, reg.codeSnippet);
  if (!opts) {
    return { resolved: false, targets: [] };
  }

  const targetDir = resolveAutoloadDir(record.relPath, opts.dirRef);
  if (targetDir === null) {
    return { resolved: false, targets: [] };
  }

  const candidates = [...fileRecords.values()]
    .filter((candidate) => {
      if (candidate.relPath === record.relPath) {
        return false;
      }
      return targetDir === ""
        ? true
        : candidate.relPath.startsWith(`${targetDir}/`);
    })
    .sort((a, b) => compareAscii(a.relPath, b.relPath));

  const targets: AutoloadTarget[] = [];
  for (const candidate of candidates) {
    const target = resolveExportedPluginInRecord(
      allFileRecords,
      candidate,
      "default",
      false,
      new Set(),
    );
    if (!target) {
      continue;
    }
    const subRel = targetDir
      ? candidate.relPath.slice(targetDir.length + 1)
      : candidate.relPath;
    const rawSubDir = posix.dirname(subRel);
    const subDir = rawSubDir === "." ? "" : rawSubDir;
    const prefix =
      opts.dirNameRoutePrefix && subDir
        ? joinRoutePaths(opts.explicitPrefix, `/${subDir}`)
        : opts.explicitPrefix;
    targets.push({ target, prefix });
  }

  return { resolved: true, targets };
}
