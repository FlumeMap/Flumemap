import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RawExprRef } from "../languages/ts-js/parser.js";
import {
  resolveIdentifierToFunctionId,
  resolveMemberHandlerToFunctionId,
  type LinkableFileRecord,
} from "../symbol-linker.js";

/** Resolve a normalized `RawExprRef` handler expression (inline fn, identifier, member, or wrapper call) to Function IDs. */
export function resolveHandlerRef(
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  record: LinkableFileRecord,
  handler: RawExprRef,
): Array<{ fnId?: `fn:${string}`; isExternal: boolean }> {
  if (handler.kind === "inline_fn") {
    return record.fnBySymbol.has(handler.name)
      ? [{ fnId: `fn:${record.relPath}#${handler.name}`, isExternal: false }]
      : [{ isExternal: false }];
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
    return resolvedArgs.length > 0
      ? resolvedArgs
      : resolveHandlerRef(fileRecords, record, handler.callee);
  }
  return [{ isExternal: false }];
}

/** Format a `RawExprRef` into a compact readable snippet for `UnresolvedReference` entries. */
export function formatHandlerRef(handler: RawExprRef): string {
  switch (handler.kind) {
    case "string_literal":
      return JSON.stringify(handler.value);
    case "boolean_literal":
      return String(handler.value);
    case "identifier":
    case "inline_fn":
    case "unknown":
      return handler.name;
    case "member":
      return `${handler.objectName}.${handler.memberName}`;
    case "array":
      return `[${handler.elements.map(formatHandlerRef).join(", ")}]`;
    case "object":
      return `{${Object.entries(handler.properties)
        .map(([k, v]) => `${k}: ${formatHandlerRef(v)}`)
        .join(", ")}}`;
    case "dynamic_import":
      return `import(${handler.specifier ? JSON.stringify(handler.specifier) : "<dynamic>"})`;
    case "call":
      return `${formatHandlerRef(handler.callee)}(${handler.args.map(formatHandlerRef).join(", ")})`;
    case "new":
      return `new ${formatHandlerRef(handler.callee)}(${handler.args.map(formatHandlerRef).join(", ")})`;
  }
}

/** Join a route prefix and path while normalizing duplicate or trailing slashes. */
export function joinRoutePaths(prefix: string, routePath: string): string {
  const cleanPrefix = prefix === "/" ? "" : prefix.replace(/\/+$/, "");
  const cleanRoute = routePath === "/" ? "" : routePath.replace(/^\/+/, "");
  if (!cleanPrefix && !cleanRoute) return "/";
  if (!cleanRoute) {
    return cleanPrefix.startsWith("/") ? cleanPrefix : `/${cleanPrefix}`;
  }
  return `${cleanPrefix}/${cleanRoute}`.replace(/\/+/g, "/");
}

/** Check whether any workspace `package.json` declares `pkgName` in `dependencies` or `devDependencies`. */
export function hasPackageDependency(
  repoRoot: string,
  workspaceDirs: readonly string[],
  pkgName: string,
): boolean {
  const dirs = workspaceDirs.length > 0 ? workspaceDirs : [""];
  for (const relDir of dirs) {
    const pkgPath = relDir
      ? join(repoRoot, relDir, "package.json")
      : join(repoRoot, "package.json");
    if (!existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.dependencies?.[pkgName] || pkg.devDependencies?.[pkgName]) {
        return true;
      }
    } catch {
      // Ignore unreadable package.json files during framework detection.
    }
  }
  return false;
}
