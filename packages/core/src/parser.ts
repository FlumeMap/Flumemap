import { createHash } from "node:crypto";
import { parseSync, Visitor } from "oxc-parser";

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

export interface RawFunction {
  symbol: string;
  hash: string;
  startLine: number;
  endLine: number;
  isAnonymous: boolean;
  className?: string;
}

export interface RawCall {
  fromSymbol: string | null;
  calleeKind: "identifier" | "this_member" | "member" | "dynamic";
  objectName?: string;
  calleeName?: string;
  line: number;
  codeSnippet: string;
}

export interface RawExpressHandlerRef {
  kind: "identifier" | "inline_fn" | "unknown";
  name: string;
}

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
  functions: RawFunction[];
  calls: RawCall[];
  expressRoutes: RawExpressRoute[];
  expressMounts: RawExpressMount[];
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

function buildLineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function getLineCol(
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

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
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

function unwrapTsExpression(node: unknown): unknown {
  let cur = node as { type?: string; expression?: unknown } | null | undefined;
  while (
    cur &&
    (cur.type === "TSAsExpression" ||
      cur.type === "TSSatisfiesExpression" ||
      cur.type === "TSNonNullExpression" ||
      cur.type === "ParenthesizedExpression")
  ) {
    cur = cur.expression as { type?: string; expression?: unknown } | null | undefined;
  }
  return cur;
}

/** Primary Phase 1 parser backed by `oxc-parser` for `.ts`, `.tsx`, and `.js`. */
export class OxcLanguageParser implements LanguageParser {
  readonly extensions = [".ts", ".tsx", ".js"] as const;

  parseFile(filePath: string, source: string): ParsedFileFragment {
    const result = parseSync(filePath, source);
    const lineStarts = buildLineStarts(source);
    const imports: RawImport[] = [];
    const importBindings: RawImportBinding[] = [];

    for (const imp of result.module.staticImports) {
      const specifier = imp.moduleRequest.value;
      imports.push({
        specifier,
        line: getLineCol(lineStarts, imp.start).line,
        codeSnippet: extractLineSnippet(source, imp.start, imp.end),
        isDynamic: false,
      });

      for (const entry of imp.entries) {
        if (entry.isType) {
          continue;
        }
        const importedName =
          entry.importName.kind === "Default"
            ? "default"
            : entry.importName.kind === "NamespaceObject"
              ? "*"
              : (entry.importName.name ?? entry.localName.value);
        importBindings.push({
          localName: entry.localName.value,
          specifier,
          importedName,
        });
      }
    }

    for (const imp of result.module.dynamicImports) {
      const rawReq = source.slice(imp.moduleRequest.start, imp.moduleRequest.end).trim();
      const literal = unquoteStringLiteral(rawReq);
      imports.push({
        specifier: literal,
        line: getLineCol(lineStarts, imp.start).line,
        codeSnippet: extractLineSnippet(source, imp.start, imp.end),
        isDynamic: literal === null,
      });
    }

    const exports: RawExport[] = [];
    for (const exp of result.module.staticExports) {
      for (const entry of exp.entries) {
        if (entry.isType || entry.moduleRequest !== null) {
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

    const functions: RawFunction[] = [];
    const calls: RawCall[] = [];
    const expressRoutes: RawExpressRoute[] = [];
    const expressMounts: RawExpressMount[] = [];
    const expressVars = new Set<string>();
    const usedSymbols = new Set<string>();
    const classStack: string[] = [];
    const fnStack: Array<{ symbol: string; className?: string }> = [];
    const assignedFnNames = new WeakMap<object, string>();
    const methodFnNodes = new WeakSet<object>();

    const preassignedInlineSymbols = new WeakMap<object, string>();

    const reserveSymbol = (base: string, startOffset: number): string => {
      if (!usedSymbols.has(base)) {
        usedSymbols.add(base);
        return base;
      }
      const { line, col } = getLineCol(lineStarts, startOffset);
      const disambiguated = `${base}@L${line}:C${col}`;
      usedSymbols.add(disambiguated);
      return disambiguated;
    };

    const registerFunction = (
      node: { start: number; end: number },
      explicitName?: string,
      className?: string,
    ): void => {
      const preassigned = preassignedInlineSymbols.get(node);
      const { line, col } = getLineCol(lineStarts, node.start);
      const isAnonymous = !explicitName;
      const symbol =
        preassigned ??
        reserveSymbol(explicitName ?? `anonymous@L${line}:C${col}`, node.start);
      const { line: startLine } = getLineCol(lineStarts, node.start);
      const { line: endLine } = getLineCol(
        lineStarts,
        Math.max(node.start, node.end - 1),
      );
      functions.push({
        symbol,
        hash: sha256Hex(source.slice(node.start, node.end)),
        startLine,
        endLine,
        isAnonymous,
        ...(className ? { className } : {}),
      });
      fnStack.push({ symbol, ...(className ? { className } : {}) });
    };

    const extractHandlerRefs = (
      args: readonly unknown[],
    ): RawExpressHandlerRef[] => {
      const refs: RawExpressHandlerRef[] = [];
      for (const rawArg of args) {
        const arg = unwrapTsExpression(rawArg) as {
          type?: string;
          name?: string;
          id?: { name?: string };
          start?: number;
        } | null;
        if (!arg) {
          continue;
        }
        if (arg.type === "Identifier" && arg.name) {
          refs.push({ kind: "identifier", name: arg.name });
        } else if (
          (arg.type === "ArrowFunctionExpression" ||
            arg.type === "FunctionExpression") &&
          typeof arg.start === "number"
        ) {
          const { line, col } = getLineCol(lineStarts, arg.start);
          const base = arg.id?.name ?? `anonymous@L${line}:C${col}`;
          const symbol = reserveSymbol(base, arg.start);
          preassignedInlineSymbols.set(arg, symbol);
          refs.push({ kind: "inline_fn", name: symbol });
        } else if (typeof arg.start === "number") {
          refs.push({ kind: "unknown", name: "<expression>" });
        }
      }
      return refs;
    };

    let hasRouteSignals = false;
    const visitor = new Visitor({
      ClassDeclaration(node) {
        classStack.push(node.id?.name ?? "AnonymousClass");
      },
      "ClassDeclaration:exit"() {
        classStack.pop();
      },
      ClassExpression(node) {
        classStack.push(node.id?.name ?? "AnonymousClass");
      },
      "ClassExpression:exit"() {
        classStack.pop();
      },
      VariableDeclarator(node) {
        if (node.id.type === "Identifier" && node.init) {
          const unwrapped = unwrapTsExpression(node.init) as {
            type?: string;
            callee?: {
              type?: string;
              name?: string;
              property?: { type?: string; name?: string };
            };
          } | null;
          if (unwrapped) {
            assignedFnNames.set(unwrapped, node.id.name);
            if (
              unwrapped.type === "CallExpression" &&
              ((unwrapped.callee?.type === "Identifier" &&
                (unwrapped.callee.name === "express" ||
                  unwrapped.callee.name === "Router")) ||
                (unwrapped.callee?.type === "MemberExpression" &&
                  unwrapped.callee.property?.type === "Identifier" &&
                  unwrapped.callee.property.name === "Router"))
            ) {
              expressVars.add(node.id.name);
            }
          }
        }
      },
      MethodDefinition(node) {
        if (node.kind === "constructor") {
          return;
        }
        const className = classStack[classStack.length - 1];
        const keyName =
          node.key.type === "Identifier"
            ? node.key.name
            : node.key.type === "Literal" && typeof node.key.value === "string"
              ? node.key.value
              : null;
        if (!className || !keyName || !node.value) {
          return;
        }
        methodFnNodes.add(node.value);
        registerFunction(node.value, `${className}.${keyName}`, className);
      },
      "MethodDefinition:exit"(node) {
        if (node.kind === "constructor") {
          return;
        }
        if (methodFnNodes.has(node.value)) {
          fnStack.pop();
        }
      },
      FunctionDeclaration(node) {
        registerFunction(node, node.id?.name);
      },
      "FunctionDeclaration:exit"() {
        fnStack.pop();
      },
      FunctionExpression(node) {
        if (methodFnNodes.has(node)) {
          return;
        }
        registerFunction(node, assignedFnNames.get(node) ?? node.id?.name);
      },
      "FunctionExpression:exit"(node) {
        if (methodFnNodes.has(node)) {
          return;
        }
        fnStack.pop();
      },
      ArrowFunctionExpression(node) {
        registerFunction(
          node,
          assignedFnNames.get(node),
          classStack[classStack.length - 1],
        );
      },
      "ArrowFunctionExpression:exit"() {
        fnStack.pop();
      },
      CallExpression(node) {
        const { line } = getLineCol(lineStarts, node.start);
        const codeSnippet = extractLineSnippet(source, node.start, node.end);

        if (
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.object.type === "Identifier" &&
          node.callee.property.type === "Identifier" &&
          HTTP_METHODS.has(node.callee.property.name) &&
          node.arguments.length >= 2
        ) {
          const routerVar = node.callee.object.name;
          const methodName = node.callee.property.name;
          const firstArg = node.arguments[0];
          const isLiteralSlashPath =
            firstArg?.type === "Literal" &&
            typeof firstArg.value === "string" &&
            firstArg.value.startsWith("/");

          if (isLiteralSlashPath || expressVars.has(routerVar)) {
            hasRouteSignals = true;
            expressVars.add(routerVar);
            const pathValue = isLiteralSlashPath
              ? (firstArg as { value: string }).value
              : null;

            if (methodName === "use") {
              const targetRouterVars: string[] = [];
              for (const rawArg of node.arguments.slice(1)) {
                const arg = unwrapTsExpression(rawArg) as {
                  type?: string;
                  name?: string;
                } | null;
                if (arg?.type === "Identifier" && arg.name) {
                  targetRouterVars.push(arg.name);
                }
              }
              expressMounts.push({
                parentRouterVar: routerVar,
                prefix: pathValue,
                targetRouterVars,
                line,
                codeSnippet,
              });
            } else {
              expressRoutes.push({
                routerVar,
                method: methodName.toUpperCase(),
                path: pathValue,
                handlers: extractHandlerRefs(node.arguments.slice(1)),
                line,
                codeSnippet,
              });
            }
            return;
          }
        }

        if (node.callee.type === "Super") {
          return;
        }

        const fromSymbol = fnStack[fnStack.length - 1]?.symbol ?? null;

        if (node.callee.type === "Identifier") {
          calls.push({
            fromSymbol,
            calleeKind: "identifier",
            calleeName: node.callee.name,
            line,
            codeSnippet,
          });
          return;
        }

        if (
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.property.type === "Identifier"
        ) {
          if (node.callee.object.type === "ThisExpression") {
            calls.push({
              fromSymbol,
              calleeKind: "this_member",
              calleeName: node.callee.property.name,
              line,
              codeSnippet,
            });
            return;
          }
          if (node.callee.object.type === "Identifier") {
            calls.push({
              fromSymbol,
              calleeKind: "member",
              objectName: node.callee.object.name,
              calleeName: node.callee.property.name,
              line,
              codeSnippet,
            });
            return;
          }
        }

        calls.push({
          fromSymbol,
          calleeKind: "dynamic",
          line,
          codeSnippet,
        });
      },
    });
    visitor.visit(result.program);

    return {
      imports,
      importBindings,
      exports,
      functions,
      calls,
      expressRoutes,
      expressMounts,
      hasRouteSignals,
    };
  }
}
