import { createHash } from "node:crypto";
import { parseSync, Visitor } from "oxc-parser";
import {
  buildRawCall,
  collectConstructorPropTypes,
  collectDestructuredBindings,
  collectParamTypes,
  extractFirstParamName,
  extractRootReceiverIdentifier,
  extractTypeReferenceName,
} from "./parser-calls.js";
import {
  handleCjsAssignment, handleCjsCallExpression,
  handleRequireVariableDeclarator, recordFunctionExports,
  type CjsExtractionContext,
} from "./parser-cjs.js";
import {
  extractExprRefs,
  extractLeadingDirectives,
  extractMemberCallChain,
  extractSingleExprRef,
  extractStaticCalleeName,
  extractSymbolPropertyAssignment,
  registerObjectPropertyNames,
  registerWrappedHandlerName,
} from "./parser-exprs.js";
import {
  buildLineStarts,
  extractLineSnippet,
  extractModuleImportsAndExports,
  extractSignature,
  findPrecedingJsdoc,
  getLineCol,
  getStaticPropertyKeyName,
  unwrapTsExpression,
  type JsdocComment,
  type LanguageParser,
  type ParsedFileFragment,
  type RawCall,
  type RawCallChainStep,
  type RawDirective,
  type RawExport,
  type RawExprRef,
  type RawFunction,
  type RawImport,
  type RawImportBinding,
  type RawReexport,
} from "./parser-metadata.js";

export type {
  LanguageParser,
  ParsedFileFragment,
  RawCall,
  RawCallChainStep,
  RawDirective,
  RawExport,
  RawExprRef,
  RawFunction,
  RawImport,
  RawImportBinding,
  RawReexport,
};

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Primary parser backed by `oxc-parser` for JS/TS source extensions. */
export class OxcLanguageParser implements LanguageParser {
  readonly extensions = [
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".mts",
    ".cts",
  ] as const;

  parseFile(filePath: string, source: string): ParsedFileFragment {
    const result = parseSync(filePath, source);
    if (result.errors.length > 0) {
      throw new Error(result.errors[0]?.message ?? "Syntax error");
    }
    const lineStarts = buildLineStarts(source);
    const {
      imports,
      importBindings,
      typeImportBindings,
      exports,
      reexports,
    } = extractModuleImportsAndExports(result.module, source, lineStarts);

    const functions: RawFunction[] = [];
    const calls: RawCall[] = [];
    const directives: RawDirective[] = extractLeadingDirectives(
      result.program.body,
      null,
    );
    const varInits: Record<string, string> = {};
    const callInits: Record<string, RawExprRef> = {};
    const symbolProperties: Record<string, string[]> = {};
    const instanceClasses: Record<string, string> = {};
    const bindingOrigins: Record<string, string> = {};
    const destructuredBindings: Record<
      string,
      { objectName: string; memberName: string }
    > = {};
    const usedSymbols = new Set<string>();
    const classStack: string[] = [];
    const fnStack: Array<{ symbol: string; className?: string }> = [];
    const typeScopeStack: Array<Map<string, string>> = [new Map()];
    const lookupScopedType = (name: string): string | undefined => {
      for (let i = typeScopeStack.length - 1; i >= 0; i--) {
        const found = typeScopeStack[i]?.get(name);
        if (found) {
          return found;
        }
      }
      return undefined;
    };
    const pushTypeScope = (params: readonly unknown[] | undefined): void => {
      const scope = new Map<string, string>();
      collectParamTypes(params, scope);
      typeScopeStack.push(scope);
    };
    const assignedFnNames = new WeakMap<object, string>();
    const methodFnNodes = new WeakSet<object>();
    const outerStartMap = new WeakMap<object, number>();
    const defaultExportFnNodes = new WeakSet<object>();
    const pendingExportSymbols = new WeakMap<object, string[]>();
    const cjsCtx: CjsExtractionContext = {
      source, lineStarts, imports, importBindings, exports, reexports,
      instanceClasses, assignedFnNames, pendingExportSymbols,
      defaultExportFnNodes, exportsReassigned: false,
    };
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

    const exprCtx = {
      lineStarts,
      reserveSymbol,
      preassignedInlineSymbols,
      getCurrentClassName: () => classStack[classStack.length - 1],
      getAssignedName: (node: object) => assignedFnNames.get(node),
    };

    const registerFunction = (
      node: {
        start: number;
        end: number;
        async?: boolean;
        params?: readonly unknown[];
        body?: { start: number; type?: string; body?: unknown } | null;
      },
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
      const firstParam = extractFirstParamName(node.params);
      functions.push({
        symbol,
        hash: sha256Hex(source.slice(node.start, node.end)),
        startLine,
        endLine,
        isAnonymous,
        ...(node.async ? { isAsync: true } : {}),
        ...(className ? { className } : {}),
        ...(signature ? { signature } : {}),
        ...(jsdoc ? { jsdoc } : {}),
        ...(firstParam ? { firstParam } : {}),
      });
      if (
        node.body?.type === "BlockStatement" &&
        Array.isArray(node.body.body)
      ) {
        directives.push(...extractLeadingDirectives(node.body.body, symbol));
      }
      recordFunctionExports(node, symbol, cjsCtx);
      fnStack.push({ symbol, ...(className ? { className } : {}) });
    };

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
          const unwrapped = unwrapTsExpression(node.declaration) as {
            type?: string;
            callee?: { type?: string; name?: string };
          } | null;
          if (
            unwrapped?.type === "NewExpression" &&
            unwrapped.callee?.type === "Identifier" &&
            unwrapped.callee.name
          ) {
            instanceClasses.default = unwrapped.callee.name;
            bindingOrigins.default = unwrapped.callee.name;
          } else if (unwrapped?.type === "CallExpression") {
            const origin = extractRootReceiverIdentifier(unwrapped.callee);
            if (origin) {
              bindingOrigins.default = origin;
            }
            const ref = extractSingleExprRef(unwrapped, exprCtx);
            if (ref) {
              callInits.default = ref;
            }
          } else if (
            unwrapped?.type === "FunctionDeclaration" ||
            unwrapped?.type === "FunctionExpression" ||
            unwrapped?.type === "ArrowFunctionExpression"
          ) {
            defaultExportFnNodes.add(unwrapped);
          }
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
      AssignmentExpression(node) {
        if (node.operator === "=") {
          handleCjsAssignment(node.left, node.right, fnStack.length === 0, cjsCtx);
          const symProp = extractSymbolPropertyAssignment(node.left, node.right);
          if (symProp) {
            const existing = symbolProperties[symProp.objectName] ?? [];
            if (!existing.includes(symProp.symbolName)) {
              existing.push(symProp.symbolName);
              symbolProperties[symProp.objectName] = existing;
            }
          }
        }
      },
      VariableDeclarator(node) {
        if (handleRequireVariableDeclarator(node.id, node.init, fnStack.length === 0, cjsCtx)) return;
        if (node.id.type === "Identifier") {
          const annotatedType = extractTypeReferenceName(
            (node.id as { typeAnnotation?: unknown }).typeAnnotation,
          );
          if (annotatedType) {
            typeScopeStack[typeScopeStack.length - 1]?.set(
              node.id.name,
              annotatedType,
            );
          }
        }
        if (node.id.type === "Identifier" && node.init) {
          const unwrapped = unwrapTsExpression(node.init) as {
            type?: string;
            callee?: { type?: string; name?: string };
          } | null;
          if (unwrapped) {
            assignedFnNames.set(unwrapped, node.id.name);
            registerWrappedHandlerName(
              unwrapped,
              node.id.name,
              assignedFnNames,
            );
            // Restrict to module-level singletons so function-local `new Class()` stays `dynamic` for ts-morph-fallback.test.ts.
            if (
              fnStack.length === 0 &&
              unwrapped.type === "NewExpression" &&
              unwrapped.callee?.type === "Identifier" &&
              unwrapped.callee.name
            ) {
              instanceClasses[node.id.name] = unwrapped.callee.name;
            }
            if (
              unwrapped.type === "CallExpression" ||
              unwrapped.type === "NewExpression"
            ) {
              const origin = extractRootReceiverIdentifier(unwrapped.callee);
              if (origin) {
                bindingOrigins[node.id.name] = origin;
              }
            }
            if (unwrapped.type === "CallExpression") {
              const calleeName = extractStaticCalleeName(unwrapped.callee);
              if (calleeName) {
                varInits[node.id.name] = calleeName;
              }
              if (fnStack.length === 0) {
                const ref = extractSingleExprRef(unwrapped, exprCtx);
                if (ref) {
                  callInits[node.id.name] = ref;
                }
              }
            }
            registerObjectPropertyNames(
              unwrapped,
              node.id.name,
              assignedFnNames,
              outerStartMap,
            );
          }
        } else if (node.id.type === "ObjectPattern" && node.init) {
          collectDestructuredBindings(
            node.id.properties as Parameters<typeof collectDestructuredBindings>[0],
            node.init,
            classStack[classStack.length - 1],
            destructuredBindings,
          );
        }
      },
      PropertyDefinition(node) {
        const className = classStack[classStack.length - 1];
        const keyName = getStaticPropertyKeyName(node.key);
        if (!className || !keyName) {
          return;
        }
        const propKey = `${className}.${keyName}`;
        const annotatedType = extractTypeReferenceName(
          (node as { typeAnnotation?: unknown }).typeAnnotation,
        );
        if (annotatedType) {
          instanceClasses[propKey] = annotatedType;
        }
        if (!node.value) {
          return;
        }
        const unwrapped = unwrapTsExpression(node.value) as {
          type?: string;
          name?: string;
          callee?: { type?: string; name?: string };
        } | null;
        if (unwrapped && typeof unwrapped === "object") {
          assignedFnNames.set(unwrapped, propKey);
          outerStartMap.set(unwrapped, node.start);
          if (
            unwrapped.type === "NewExpression" &&
            unwrapped.callee?.type === "Identifier" &&
            unwrapped.callee.name
          ) {
            instanceClasses[propKey] = unwrapped.callee.name;
          } else if (unwrapped.type === "Identifier" && unwrapped.name) {
            instanceClasses[propKey] = unwrapped.name;
          } else if (unwrapped.type === "CallExpression") {
            const calleeName = extractStaticCalleeName(unwrapped.callee);
            if (calleeName) {
              varInits[`this.${keyName}`] = calleeName;
            }
          }
        }
      },
      MethodDefinition(node) {
        const className = classStack[classStack.length - 1];
        if (node.kind === "constructor") {
          collectConstructorPropTypes(className, node.value, instanceClasses);
          return;
        }
        const keyName = getStaticPropertyKeyName(node.key);
        if (!className || !keyName || !node.value) {
          return;
        }
        methodFnNodes.add(node.value);
        pushTypeScope((node.value as { params?: unknown[] }).params);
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
          typeScopeStack.pop();
          fnStack.pop();
        }
      },
      FunctionDeclaration(node) {
        pushTypeScope(node.params);
        registerFunction(node, node.id?.name);
      },
      "FunctionDeclaration:exit"() {
        typeScopeStack.pop();
        fnStack.pop();
      },
      FunctionExpression(node) {
        if (methodFnNodes.has(node)) {
          return;
        }
        pushTypeScope(node.params);
        registerFunction(
          node,
          assignedFnNames.get(node) ?? node.id?.name,
          classStack[classStack.length - 1],
        );
      },
      "FunctionExpression:exit"(node) {
        if (methodFnNodes.has(node)) {
          return;
        }
        typeScopeStack.pop();
        fnStack.pop();
      },
      ArrowFunctionExpression(node) {
        pushTypeScope(node.params);
        registerFunction(
          node,
          assignedFnNames.get(node),
          classStack[classStack.length - 1],
        );
      },
      "ArrowFunctionExpression:exit"() {
        typeScopeStack.pop();
        fnStack.pop();
      },
      CallExpression(node) {
        if (node.callee.type === "Super") {
          return;
        }
        const startLine = getLineCol(lineStarts, node.start).line;
        const propLine =
          node.callee.type === "MemberExpression" && !node.callee.computed
            ? getLineCol(lineStarts, node.callee.property.start).line
            : startLine;
        const isMultilineChain = propLine !== startLine;
        const line = isMultilineChain ? propLine : startLine;
        const codeSnippet =
          isMultilineChain && node.callee.type === "MemberExpression"
            ? `.${extractLineSnippet(source, node.callee.property.start, node.end)}`
            : extractLineSnippet(source, node.start, node.end);
        const fromSymbol = fnStack[fnStack.length - 1]?.symbol ?? null;
        const cjsCall = handleCjsCallExpression(node, fromSymbol, line, codeSnippet, cjsCtx);
        if (cjsCall.handled) {
          if (cjsCall.call) calls.push(cjsCall.call);
          return;
        }
        const rawCall = buildRawCall(
          node.callee as Parameters<typeof buildRawCall>[0],
          fromSymbol,
          line,
          codeSnippet,
          lookupScopedType,
        );
        const isMemberCall =
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.property.type === "Identifier";
        if (isMemberCall && node.arguments.length > 0) {
          rawCall.args = extractExprRefs(node.arguments, exprCtx);
        }
        if (
          isMemberCall &&
          rawCall.calleeKind === "dynamic" &&
          node.callee.type === "MemberExpression" &&
          node.callee.property.type === "Identifier"
        ) {
          const chainInfo = extractMemberCallChain(node.callee.object, exprCtx);
          if (chainInfo && chainInfo.steps.length > 0) {
            rawCall.rootObjectName = chainInfo.rootName;
            rawCall.calleeName = node.callee.property.name;
            rawCall.chain = chainInfo.steps;
          }
        }
        calls.push(rawCall);
      },
    });
    visitor.visit(result.program);

    return {
      imports,
      importBindings,
      ...(typeImportBindings.length > 0 ? { typeImportBindings } : {}),
      exports,
      reexports,
      functions,
      calls,
      ...(directives.length > 0 ? { directives } : {}),
      ...(Object.keys(varInits).length > 0 ? { varInits } : {}),
      ...(Object.keys(callInits).length > 0 ? { callInits } : {}),
      ...(Object.keys(symbolProperties).length > 0 ? { symbolProperties } : {}),
      ...(Object.keys(instanceClasses).length > 0 ? { instanceClasses } : {}),
      ...(Object.keys(bindingOrigins).length > 0 ? { bindingOrigins } : {}),
      ...(Object.keys(destructuredBindings).length > 0
        ? { destructuredBindings }
        : {}),
    };
  }
}
