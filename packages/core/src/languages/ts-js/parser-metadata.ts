import type { parseSync } from "oxc-parser";

export interface RawImport {
  specifier: string | null;
  line: number;
  codeSnippet: string;
  isDynamic: boolean;
  isTypeOnly?: boolean;
  isRequire?: boolean;
}

export interface RawImportBinding {
  localName: string;
  specifier: string;
  importedName: string; // "default", "*", or named export
  isRequire?: boolean;
}

export interface RawExport {
  exportedName: string; // "default" or named export
  localName: string;
}

export interface RawReexport {
  exportedName: string; // "*" for `export *`, "default", or named export
  importedName: string; // "*", "default", or named import
  specifier: string;
}

export interface RawFunction {
  symbol: string;
  hash: string;
  startLine: number;
  endLine: number;
  isAnonymous: boolean;
  isAsync?: boolean;
  className?: string;
  signature?: string;
  jsdoc?: string;
  /** Name of the first identifier parameter, if any. */
  firstParam?: string;
}

export type RawExprRef =
  | { kind: "string_literal"; value: string }
  | { kind: "boolean_literal"; value: boolean }
  | { kind: "identifier"; name: string }
  | { kind: "inline_fn"; name: string }
  | {
      kind: "member";
      objectName: string;
      memberName: string;
      className?: string;
    }
  | {
      kind: "call";
      callee: RawExprRef;
      args: RawExprRef[];
    }
  | {
      kind: "new";
      callee: RawExprRef;
      args: RawExprRef[];
    }
  | { kind: "object"; properties: Record<string, RawExprRef> }
  | { kind: "dynamic_import"; specifier: string | null }
  | { kind: "array"; elements: RawExprRef[] }
  | { kind: "unknown"; name: string };

export interface RawCallChainStep {
  method: string;
  args: RawExprRef[];
}

export interface RawDirective {
  value: string;
  /** Enclosing function symbol for a function-level directive prologue, or `null` for file-level. */
  symbol: string | null;
}

export interface RawCall {
  fromSymbol: string | null;
  calleeKind:
    | "identifier"
    | "this_member"
    | "this_prop_member"
    | "member"
    | "dynamic";
  objectName?: string;
  calleeName?: string;
  rootObjectName?: string;
  objectTypeName?: string;
  /** Static `require(spec)` target for inline `require('./x')()` or `require('./x').foo()` calls. */
  requireSpecifier?: string;
  /** Normalized call argument references for member/chained calls consumed by framework adapters. */
  args?: RawExprRef[];
  /** Root receiver and preceding chained method calls (e.g. `router.route("/x").get(...)`). */
  chain?: RawCallChainStep[];
  line: number;
  codeSnippet: string;
}

/**
 * Cached per-file parse output; bump `CACHE_VERSION` in `../../cache.ts` and update
 * `pinnedVersion`/`pinnedShapeHash` in `../../cache.test.ts` when changing this shape.
 */
export interface ParsedFileFragment {
  imports: RawImport[];
  importBindings: RawImportBinding[];
  typeImportBindings?: RawImportBinding[];
  exports: RawExport[];
  reexports?: RawReexport[];
  functions: RawFunction[];
  calls: RawCall[];
  /** Directive prologues (e.g. `"use server"`, `"use client"`) from file or function body starts. */
  directives?: RawDirective[];
  /** Local variable or `this.<prop>` names initialized by a call expression, mapped to the callee text (e.g. `"Router"`, `"express.Router"`). */
  varInits?: Record<string, string>;
  /** Normalized call expression refs for module-level `const x = call(...)` and `export default call(...)` initializers. */
  callInits?: Record<string, RawExprRef>;
  /** Symbol property assignments set to `true` (e.g. `fn[Symbol.for("skip-override")] = true`). */
  symbolProperties?: Record<string, string[]>;
  instanceClasses?: Record<string, string>;
  /** Local variable names initialized by a factory call or `new` expression, mapped to the root callee identifier. */
  bindingOrigins?: Record<string, string>;
  destructuredBindings?: Record<
    string,
    { objectName: string; memberName: string }
  >;
}

/** Adapter boundary for language-specific source parsing. */
export interface LanguageParser {
  readonly extensions: readonly string[];
  parseFile(filePath: string, source: string): ParsedFileFragment;
}

export interface JsdocComment {
  start: number;
  end: number;
  value: string;
}

export function buildLineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

export function getLineCol(
  lineStarts: readonly number[],
  offset: number,
): { line: number; col: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = lineStarts[mid]!;
    if (start <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const lineIdx = Math.max(0, hi);
  return {
    line: lineIdx + 1,
    col: offset - lineStarts[lineIdx]! + 1,
  };
}

export function extractLineSnippet(
  source: string,
  start: number,
  end: number,
): string {
  const snippet = source.slice(start, end).trim();
  if (snippet.length > 0) {
    return snippet.split(/\r?\n/, 1)[0]?.trim() || snippet;
  }
  return "<unknown>";
}

export function unquoteStringLiteral(raw: string): string | null {
  if (raw.length >= 2) {
    const first = raw[0];
    const last = raw[raw.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return raw.slice(1, -1);
    }
  }
  return null;
}

export function unwrapTsExpression(node: unknown): unknown {
  let cur = node as { type?: string; expression?: unknown } | null | undefined;
  while (
    cur &&
    (cur.type === "TSAsExpression" ||
      cur.type === "TSSatisfiesExpression" ||
      cur.type === "TSNonNullExpression" ||
      cur.type === "ParenthesizedExpression")
  ) {
    cur = cur.expression as
      | { type?: string; expression?: unknown }
      | null
      | undefined;
  }
  return cur;
}

/** Extract a static Identifier or string Literal property/method key name. */
export function getStaticPropertyKeyName(key: unknown): string | null {
  const node = key as { type?: string; name?: string; value?: unknown } | null;
  if (!node) {
    return null;
  }
  if (node.type === "Identifier" && node.name) {
    return node.name;
  }
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  return null;
}

/** Normalize a raw function header slice into a single-line deterministic signature. */
export function normalizeSignatureText(
  header: string,
  stripExportPrefix = false,
): string | undefined {
  let cleaned = header.replace(/\s+/g, " ").trim();
  if (stripExportPrefix) {
    cleaned = cleaned.replace(/^export\s+(?:default\s+)?/, "");
  }
  cleaned = cleaned.replace(/(=>|\{)\s*$/, "").trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

/** Extract a deterministic function signature from source text between `start` and `bodyStart`. */
export function extractSignature(
  source: string,
  start: number,
  bodyStart: number,
): string | undefined {
  if (bodyStart <= start) {
    return undefined;
  }
  return normalizeSignatureText(source.slice(start, bodyStart));
}

function cleanJsdocComment(rawValue: string): string | undefined {
  const lines = rawValue.split(/\r?\n/);
  const cleaned = lines.map((line, index) => {
    if (index === 0) {
      return line.replace(/^\*+/, "").trim();
    }
    return line.replace(/^\s*\*\s?/, "").trimEnd();
  });
  while (cleaned.length > 0 && cleaned[0] === "") {
    cleaned.shift();
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === "") {
    cleaned.pop();
  }
  const text = cleaned.join("\n").trim();
  return text.length > 0 ? text : undefined;
}

/** Find and clean the JSDoc comment immediately preceding `targetStart`. */
export function findPrecedingJsdoc(
  source: string,
  comments: readonly JsdocComment[],
  targetStart: number,
): string | undefined {
  let lo = 0;
  let hi = comments.length - 1;
  let matchIdx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const comment = comments[mid]!;
    if (comment.end <= targetStart) {
      matchIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (matchIdx < 0) {
    return undefined;
  }
  const candidate = comments[matchIdx]!;
  if (!/^\s*$/.test(source.slice(candidate.end, targetStart))) {
    return undefined;
  }
  return cleanJsdocComment(candidate.value);
}

type ParsedModule = ReturnType<typeof parseSync>["module"];

/** Extract static/dynamic imports, import bindings, exports, and reexports from an oxc module record. */
export function extractModuleImportsAndExports(
  mod: ParsedModule,
  source: string,
  lineStarts: readonly number[],
): {
  imports: RawImport[];
  importBindings: RawImportBinding[];
  typeImportBindings: RawImportBinding[];
  exports: RawExport[];
  reexports: RawReexport[];
} {
  const imports: RawImport[] = [];
  const importBindings: RawImportBinding[] = [];
  const typeImportBindings: RawImportBinding[] = [];

  for (const imp of mod.staticImports) {
    const specifier = imp.moduleRequest.value;
    const isTypeOnly =
      imp.entries.length > 0 && imp.entries.every((entry) => entry.isType);
    imports.push({
      specifier,
      line: getLineCol(lineStarts, imp.start).line,
      codeSnippet: extractLineSnippet(source, imp.start, imp.end),
      isDynamic: false,
      ...(isTypeOnly ? { isTypeOnly: true } : {}),
    });

    for (const entry of imp.entries) {
      const importedName =
        entry.importName.kind === "Default"
          ? "default"
          : entry.importName.kind === "NamespaceObject"
            ? "*"
            : (entry.importName.name ?? entry.localName.value);
      const binding: RawImportBinding = {
        localName: entry.localName.value,
        specifier,
        importedName,
      };
      if (entry.isType) {
        typeImportBindings.push(binding);
      } else {
        importBindings.push(binding);
      }
    }
  }

  for (const imp of mod.dynamicImports) {
    const rawReq = source
      .slice(imp.moduleRequest.start, imp.moduleRequest.end)
      .trim();
    const literal = unquoteStringLiteral(rawReq);
    imports.push({
      specifier: literal,
      line: getLineCol(lineStarts, imp.start).line,
      codeSnippet: extractLineSnippet(source, imp.start, imp.end),
      isDynamic: literal === null,
    });
  }

  const exports: RawExport[] = [];
  const reexports: RawReexport[] = [];
  for (const exp of mod.staticExports) {
    const seenReexportSpecifiers = new Set<string>();
    for (const entry of exp.entries) {
      if (entry.isType) {
        continue;
      }
      if (
        entry.moduleRequest !== null &&
        entry.moduleRequest.start >= entry.start
      ) {
        const specifier = entry.moduleRequest.value;
        if (!seenReexportSpecifiers.has(specifier)) {
          seenReexportSpecifiers.add(specifier);
          imports.push({
            specifier,
            line: getLineCol(lineStarts, exp.start).line,
            codeSnippet: extractLineSnippet(source, exp.start, exp.end),
            isDynamic: false,
          });
        }
        if (entry.importName.kind === "AllButDefault") {
          reexports.push({
            exportedName: "*",
            importedName: "*",
            specifier,
          });
        } else if (entry.importName.kind === "All") {
          const exportedName = entry.exportName.name;
          if (exportedName) {
            reexports.push({
              exportedName,
              importedName: "*",
              specifier,
            });
          }
        } else {
          const exportedName =
            entry.exportName.kind === "Default"
              ? "default"
              : entry.exportName.name;
          const importedName = entry.importName.name ?? exportedName;
          if (exportedName && importedName) {
            reexports.push({
              exportedName,
              importedName,
              specifier,
            });
          }
        }
        continue;
      }
      const exportedName =
        entry.exportName.kind === "Default"
          ? "default"
          : entry.exportName.name;
      const localName = entry.localName.name;
      if (exportedName && localName) {
        exports.push({ exportedName, localName });
      }
    }
  }

  return { imports, importBindings, typeImportBindings, exports, reexports };
}
