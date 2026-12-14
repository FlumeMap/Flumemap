import { parseSync, Visitor } from "oxc-parser";

export interface RawImport {
  specifier: string | null;
  line: number;
  codeSnippet: string;
  isDynamic: boolean;
}

export interface ParsedFileFragment {
  imports: RawImport[];
  hasRouteSignals: boolean;
}

/** Adapter boundary for language-specific source parsing. */
export interface LanguageParser {
  readonly extensions: readonly string[];
  parseFile(filePath: string, source: string): ParsedFileFragment;
}

const HTTP_METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "options",
  "head",
  "all",
  "use",
]);

function offsetToLine(source: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, source.length);
  for (let i = 0; i < limit; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
    }
  }
  return line;
}

function extractLineSnippet(source: string, start: number, end: number): string {
  const snippet = source.slice(start, end).trim();
  if (snippet.length > 0) {
    return snippet.split(/\r?\n/, 1)[0]?.trim() || snippet;
  }
  return "<unknown>";
}

function unquoteStringLiteral(raw: string): string | null {
  if (raw.length >= 2) {
    const first = raw[0];
    const last = raw[raw.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return raw.slice(1, -1);
    }
  }
  return null;
}

/** Primary Phase 1 parser backed by `oxc-parser` for `.ts`, `.tsx`, and `.js`. */
export class OxcLanguageParser implements LanguageParser {
  readonly extensions = [".ts", ".tsx", ".js"] as const;

  parseFile(filePath: string, source: string): ParsedFileFragment {
    const result = parseSync(filePath, source);
    const imports: RawImport[] = [];

    for (const imp of result.module.staticImports) {
      imports.push({
        specifier: imp.moduleRequest.value,
        line: offsetToLine(source, imp.start),
        codeSnippet: extractLineSnippet(source, imp.start, imp.end),
        isDynamic: false,
      });
    }

    for (const imp of result.module.dynamicImports) {
      const rawReq = source.slice(imp.moduleRequest.start, imp.moduleRequest.end).trim();
      const literal = unquoteStringLiteral(rawReq);
      imports.push({
        specifier: literal,
        line: offsetToLine(source, imp.start),
        codeSnippet: extractLineSnippet(source, imp.start, imp.end),
        isDynamic: literal === null,
      });
    }

    let hasRouteSignals = false;
    const visitor = new Visitor({
      CallExpression(node) {
        if (hasRouteSignals) {
          return;
        }
        if (
          node.callee.type === "MemberExpression" &&
          node.callee.property.type === "Identifier" &&
          HTTP_METHODS.has(node.callee.property.name) &&
          node.arguments.length >= 2 &&
          node.arguments[0]?.type === "Literal" &&
          typeof node.arguments[0].value === "string" &&
          node.arguments[0].value.startsWith("/")
        ) {
          hasRouteSignals = true;
        }
      },
    });
    visitor.visit(result.program);

    return { imports, hasRouteSignals };
  }
}
