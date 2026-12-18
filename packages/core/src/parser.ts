import { createHash } from "node:crypto";
import { parseSync, Visitor } from "oxc-parser";
import {
  buildLineStarts,
  extractLineSnippet,
  extractSignature,
  findPrecedingJsdoc,
  getLineCol,
  unquoteStringLiteral,
  unwrapTsExpression,
  type JsdocComment,
  type LanguageParser,
  type ParsedFileFragment,
  type RawCall,
  type RawExport,
  type RawExpressHandlerRef,
  type RawExpressMount,
  type RawExpressRoute,
  type RawFunction,
  type RawImport,
  type RawImportBinding,
  type RawReexport,
} from "./parser-metadata.js";

export type {
  LanguageParser,
  ParsedFileFragment,
  RawCall,
  RawExport,
  RawExpressHandlerRef,
  RawExpressMount,
  RawExpressRoute,
  RawFunction,
  RawImport,
  RawImportBinding,
  RawReexport,
};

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

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Primary Phase 1 parser backed by `oxc-parser` for `.ts`, `.tsx`, and `.js`. */
export class OxcLanguageParser implements LanguageParser {
  readonly extensions = [".ts", ".tsx", ".js"] as const;

  parseFile(filePath: string, source: string): ParsedFileFragment {
    const result = parseSync(filePath, source);
    if (result.errors.length > 0) {
      throw new Error(result.errors[0]?.message ?? "Syntax error");
    }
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
    const reexports: RawReexport[] = [];
    for (const exp of result.module.staticExports) {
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
    const outerStartMap = new WeakMap<object, number>();
    const jsdocComments: JsdocComment[] = result.comments
      .filter((c) => c.type === "Block" && c.value.startsWith("*"))
      .map((c) => ({ start: c.start, end: c.end, value: c.value }));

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
      node: { start: number; end: number; body?: { start: number } | null },
      explicitName?: string,
      className?: string,
      sigStart?: number,
      jsdocTargetStart?: number,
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
      const signature = extractSignature(
        source,
        sigStart ?? node.start,
        node.body?.start ?? node.end,
      );
      const jsdoc = findPrecedingJsdoc(
        source,
        jsdocComments,
        jsdocTargetStart ?? outerStartMap.get(node) ?? node.start,
      );
      functions.push({
        symbol,
        hash: sha256Hex(source.slice(node.start, node.end)),
        startLine,
        endLine,
        isAnonymous,
        ...(className ? { className } : {}),
        ...(signature ? { signature } : {}),
        ...(jsdoc ? { jsdoc } : {}),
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
      ExportNamedDeclaration(node) {
        if (node.declaration) {
          outerStartMap.set(node.declaration, node.start);
        }
      },
      ExportDefaultDeclaration(node) {
        if (node.declaration) {
          outerStartMap.set(node.declaration, node.start);
        }
      },
      VariableDeclaration(node) {
        const outerStart = outerStartMap.get(node) ?? node.start;
        if (node.declarations.length === 1 && node.declarations[0]?.init) {
          const unwrapped = unwrapTsExpression(node.declarations[0].init);
          if (unwrapped && typeof unwrapped === "object") {
            outerStartMap.set(unwrapped, outerStart);
          }
        }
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
        registerFunction(
          node.value,
          `${className}.${keyName}`,
          className,
          node.start,
          node.start,
        );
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
      reexports,
      functions,
      calls,
      expressRoutes,
      expressMounts,
      hasRouteSignals,
    };
  }
}
