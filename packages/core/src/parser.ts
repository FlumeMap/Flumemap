import { createHash } from "node:crypto";
import { parseSync, Visitor } from "oxc-parser";
import {
  buildRawCall,
  collectConstructorPropTypes,
  collectDestructuredBindings,
  collectParamTypes,
  extractRootReceiverIdentifier,
  extractTypeReferenceName,
} from "./parser-calls.js";
import {
  handleCjsAssignment, handleCjsCallExpression,
  handleRequireVariableDeclarator, recordFunctionExports,
  type CjsExtractionContext,
} from "./parser-cjs.js";
import {
  EXPRESS_HTTP_METHODS,
  extractChainedRouteCall,
  extractExpressHandlerRefs,
  extractMountTargetVars,
  extractRouterVarName,
  isRouterFactoryCall,
  registerObjectPropertyNames,
  registerWrappedHandlerName,
} from "./parser-express.js";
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
    const expressRoutes: RawExpressRoute[] = [];
    const expressMounts: RawExpressMount[] = [];
    const expressVars = new Set<string>();
    const handledExpressCalls = new WeakSet<object>();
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
      recordFunctionExports(node, symbol, cjsCtx);
      fnStack.push({ symbol, ...(className ? { className } : {}) });
    };

    const extractHandlerRefs = (args: readonly unknown[]): RawExpressHandlerRef[] =>
      extractExpressHandlerRefs(args, {
        lineStarts,
        reserveSymbol,
        preassignedInlineSymbols,
        getCurrentClassName: () => classStack[classStack.length - 1],
      });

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
        if (node.operator === "=") handleCjsAssignment(node.left, node.right, fnStack.length === 0, cjsCtx);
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
            registerWrappedHandlerName(unwrapped, node.id.name, assignedFnNames);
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
            registerObjectPropertyNames(
              unwrapped,
              node.id.name,
              assignedFnNames,
              outerStartMap,
            );
            if (isRouterFactoryCall(unwrapped)) {
              expressVars.add(node.id.name);
            }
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
          }
          if (isRouterFactoryCall(unwrapped)) {
            expressVars.add(`this.${keyName}`);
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
        if (handledExpressCalls.has(node)) {
          return;
        }
        const { line } = getLineCol(lineStarts, node.start);
        const codeSnippet = extractLineSnippet(source, node.start, node.end);

        const chainedRoute = extractChainedRouteCall(node, EXPRESS_HTTP_METHODS);
        if (chainedRoute) {
          hasRouteSignals = true;
          expressVars.add(chainedRoute.routerVar);
          handledExpressCalls.add(chainedRoute.routeCallNode);
          expressRoutes.push({
            routerVar: chainedRoute.routerVar,
            method: chainedRoute.method,
            path: chainedRoute.path,
            handlers: extractHandlerRefs(node.arguments),
            line,
            codeSnippet,
          });
          return;
        }

        const routerVar =
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.property.type === "Identifier" &&
          EXPRESS_HTTP_METHODS.has(node.callee.property.name)
            ? extractRouterVarName(node.callee.object)
            : null;
        if (
          routerVar &&
          node.callee.type === "MemberExpression" &&
          node.callee.property.type === "Identifier" &&
          (node.arguments.length >= 2 ||
            (node.callee.property.name === "use" &&
              node.arguments.length === 1 &&
              expressVars.has(routerVar)))
        ) {
          const methodName = node.callee.property.name;
          const firstArg = node.arguments[0];
          const isLiteralSlashPath =
            firstArg?.type === "Literal" &&
            typeof firstArg.value === "string" &&
            firstArg.value.startsWith("/");

          if (expressVars.has(routerVar)) {
            hasRouteSignals = true;
            const pathValue = isLiteralSlashPath
              ? (firstArg as { value: string }).value
              : methodName === "use" && node.arguments.length === 1
                ? "/"
                : null;

            if (methodName === "use") {
              const targetArgs =
                node.arguments.length === 1 && !isLiteralSlashPath
                  ? node.arguments
                  : node.arguments.slice(1);
              expressMounts.push({
                parentRouterVar: routerVar,
                prefix: pathValue,
                targetRouterVars: extractMountTargetVars(targetArgs),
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
        const cjsCall = handleCjsCallExpression(node, fromSymbol, line, codeSnippet, cjsCtx);
        if (cjsCall.handled) {
          if (cjsCall.call) calls.push(cjsCall.call);
          return;
        }
        calls.push(
          buildRawCall(
            node.callee as Parameters<typeof buildRawCall>[0],
            fromSymbol,
            line,
            codeSnippet,
            lookupScopedType,
          ),
        );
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
      expressRoutes,
      expressMounts,
      hasRouteSignals,
      ...(Object.keys(instanceClasses).length > 0 ? { instanceClasses } : {}),
      ...(Object.keys(bindingOrigins).length > 0 ? { bindingOrigins } : {}),
      ...(Object.keys(destructuredBindings).length > 0
        ? { destructuredBindings }
        : {}),
    };
  }
}
