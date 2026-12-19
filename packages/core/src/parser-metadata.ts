export interface RawImport {
  specifier: string | null;
  line: number;
  codeSnippet: string;
  isDynamic: boolean;
}

export interface RawImportBinding {
  localName: string;
  specifier: string;
  importedName: string; // "default", "*", or named export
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
  className?: string;
  signature?: string;
  jsdoc?: string;
}

export interface RawCall {
  fromSymbol: string | null;
  calleeKind: "identifier" | "this_member" | "member" | "dynamic";
  objectName?: string;
  calleeName?: string;
  line: number;
  codeSnippet: string;
}

export type RawExpressHandlerRef =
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
      callee: RawExpressHandlerRef;
      args: RawExpressHandlerRef[];
    }
  | { kind: "unknown"; name: string };

export interface RawExpressRoute {
  routerVar: string;
  method: string;
  path: string | null;
  handlers: RawExpressHandlerRef[];
  line: number;
  codeSnippet: string;
}

export interface RawExpressMount {
  parentRouterVar: string;
  prefix: string | null;
  targetRouterVars: string[];
  line: number;
  codeSnippet: string;
}

export interface ParsedFileFragment {
  imports: RawImport[];
  importBindings: RawImportBinding[];
  exports: RawExport[];
  reexports?: RawReexport[];
  functions: RawFunction[];
  calls: RawCall[];
  expressRoutes: RawExpressRoute[];
  expressMounts: RawExpressMount[];
  hasRouteSignals: boolean;
  instanceClasses?: Record<string, string>;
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
