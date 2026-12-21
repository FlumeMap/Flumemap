import {
  extractLineSnippet,
  getLineCol,
  getStaticPropertyKeyName,
  unwrapTsExpression,
  type RawCall,
  type RawExport,
  type RawImport,
  type RawImportBinding,
  type RawReexport,
} from "./parser-metadata.js";

export interface CjsExtractionContext {
  source: string;
  lineStarts: readonly number[];
  imports: RawImport[];
  importBindings: RawImportBinding[];
  exports: RawExport[];
  reexports: RawReexport[];
  instanceClasses: Record<string, string>;
  assignedFnNames: WeakMap<object, string>;
  pendingExportSymbols: WeakMap<object, string[]>;
  defaultExportFnNodes: WeakSet<object>;
  exportsReassigned: boolean;
}

/** Flush any deferred CJS/default export names once a function's final symbol is reserved. */
export function recordFunctionExports(
  node: object,
  symbol: string,
  ctx: CjsExtractionContext,
): void {
  if (
    ctx.defaultExportFnNodes.has(node) &&
    !ctx.exports.some((e) => e.exportedName === "default")
  ) {
    ctx.exports.push({ exportedName: "default", localName: symbol });
  }
  for (const expName of ctx.pendingExportSymbols.get(node) ?? []) {
    if (!ctx.exports.some((e) => e.exportedName === expName)) {
      ctx.exports.push({ exportedName: expName, localName: symbol });
    }
  }
}

interface AstNode {
  type?: string;
  name?: string;
  value?: unknown;
  start?: number;
  end?: number;
  computed?: boolean;
  callee?: AstNode;
  arguments?: AstNode[];
  object?: AstNode;
  property?: AstNode;
  id?: AstNode;
  left?: AstNode;
  right?: AstNode;
  key?: AstNode;
  properties?: AstNode[];
  argument?: AstNode;
  expression?: AstNode;
}

function asAstNode(value: unknown): AstNode | null {
  return value && typeof value === "object" ? (value as AstNode) : null;
}

/** Return whether a File path uses an explicit CommonJS extension (`.cjs` or `.cts`). */
export function isCjsPath(filePath: string): boolean {
  return filePath.endsWith(".cjs") || filePath.endsWith(".cts");
}

/** Check whether a call expression is `require(...)` and return its static string specifier (or `null` if dynamic). */
export function matchRequireCall(
  node: unknown,
): { isRequire: true; specifier: string | null } | null {
  const unwrapped = unwrapTsExpression(node) as AstNode | null | undefined;
  if (
    !unwrapped ||
    unwrapped.type !== "CallExpression" ||
    unwrapped.callee?.type !== "Identifier" ||
    unwrapped.callee.name !== "require"
  ) {
    return null;
  }
  const firstArg = unwrapped.arguments?.[0];
  if (firstArg?.type === "Literal" && typeof firstArg.value === "string") {
    return { isRequire: true, specifier: firstArg.value };
  }
  return { isRequire: true, specifier: null };
}

/** Match `require('./mod').prop` and return the specifier and property name. */
export function matchRequireMemberAccess(
  node: unknown,
): { specifier: string; memberName: string } | null {
  const unwrapped = unwrapTsExpression(node) as AstNode | null | undefined;
  if (!unwrapped || unwrapped.type !== "MemberExpression" || unwrapped.computed) {
    return null;
  }
  const req = matchRequireCall(unwrapped.object);
  if (!req || req.specifier === null) {
    return null;
  }
  const memberName = getStaticPropertyKeyName(unwrapped.property);
  if (!memberName) {
    return null;
  }
  return { specifier: req.specifier, memberName };
}

/** Detect transpiler-emitted `Object.defineProperty(exports, '__esModule', ...)`. */
export function isEsModuleMarkerCall(node: unknown): boolean {
  const n = node as AstNode | null | undefined;
  if (
    !n ||
    n.type !== "CallExpression" ||
    n.callee?.type !== "MemberExpression" ||
    n.callee.computed ||
    n.callee.object?.type !== "Identifier" ||
    n.callee.object.name !== "Object" ||
    n.callee.property?.type !== "Identifier" ||
    n.callee.property.name !== "defineProperty"
  ) {
    return false;
  }
  const target = n.arguments?.[0];
  const isExportsTarget =
    isExportsIdentifier(target) || isModuleExportsExpr(target);
  const key = n.arguments?.[1];
  return (
    isExportsTarget &&
    key?.type === "Literal" &&
    key.value === "__esModule"
  );
}

function isExportsIdentifier(node: AstNode | null | undefined): boolean {
  return node?.type === "Identifier" && node.name === "exports";
}

function isModuleExportsExpr(node: AstNode | null | undefined): boolean {
  return (
    Boolean(node) &&
    node?.type === "MemberExpression" &&
    !node.computed &&
    node.object?.type === "Identifier" &&
    node.object.name === "module" &&
    node.property?.type === "Identifier" &&
    node.property.name === "exports"
  );
}

function isFunctionLikeNode(node: AstNode | null | undefined): boolean {
  return (
    node?.type === "FunctionExpression" ||
    node?.type === "ArrowFunctionExpression"
  );
}

function recordPendingExportSymbol(
  ctx: CjsExtractionContext,
  node: object,
  exportedName: string,
): void {
  const existing = ctx.pendingExportSymbols.get(node);
  if (existing) {
    existing.push(exportedName);
  } else {
    ctx.pendingExportSymbols.set(node, [exportedName]);
  }
}

/** Record a `require()` call into `imports` (deduping handled downstream by edge keys). */
export function recordRequireImport(
  node: { start: number; end: number },
  specifier: string | null,
  ctx: CjsExtractionContext,
): void {
  ctx.imports.push({
    specifier,
    line: getLineCol(ctx.lineStarts, node.start).line,
    codeSnippet: extractLineSnippet(ctx.source, node.start, node.end),
    isDynamic: specifier === null,
    isRequire: true,
  });
}

/**
 * Extract `importBindings` from `const x = require('./m')`, `const { a, b: alias } = require('./m')`,
 * or `const a = require('./m').a`. Returns `true` if handled.
 */
export function handleRequireVariableDeclarator(
  id: unknown,
  init: unknown,
  isFileScope: boolean,
  ctx: CjsExtractionContext,
): boolean {
  const idNode = id as AstNode | null | undefined;
  if (!idNode) {
    return false;
  }
  if (isFileScope && isExportsIdentifier(idNode)) {
    ctx.exportsReassigned = true;
    return false;
  }
  if (!init) {
    return false;
  }

  const req = matchRequireCall(init);
  if (req && req.specifier !== null) {
    if (idNode.type === "Identifier" && idNode.name) {
      ctx.importBindings.push({
        localName: idNode.name,
        specifier: req.specifier,
        importedName: "default",
        isRequire: true,
      });
      return true;
    }
    if (idNode.type === "ObjectPattern" && Array.isArray(idNode.properties)) {
      for (const prop of idNode.properties) {
        if (prop.type !== "Property" || prop.computed || !prop.key || !prop.value) {
          continue;
        }
        const importedName = getStaticPropertyKeyName(prop.key);
        const propVal = asAstNode(prop.value);
        const target =
          propVal?.type === "AssignmentPattern" ? propVal.left : propVal;
        if (importedName && target?.type === "Identifier" && target.name) {
          ctx.importBindings.push({
            localName: target.name,
            specifier: req.specifier,
            importedName,
            isRequire: true,
          });
        }
      }
      return true;
    }
    return false;
  }

  const memberReq = matchRequireMemberAccess(init);
  if (memberReq && idNode.type === "Identifier" && idNode.name) {
    ctx.importBindings.push({
      localName: idNode.name,
      specifier: memberReq.specifier,
      importedName: memberReq.memberName,
      isRequire: true,
    });
    return true;
  }

  return false;
}

function recordNamedCjsExportValue(
  exportedName: string,
  rawValue: AstNode | null | undefined,
  ctx: CjsExtractionContext,
): void {
  const value = unwrapTsExpression(rawValue) as AstNode | null | undefined;
  if (!value) {
    return;
  }
  const req = matchRequireCall(value);
  if (req && req.specifier !== null) {
    ctx.reexports.push({
      exportedName,
      importedName: "default",
      specifier: req.specifier,
    });
    return;
  }
  const memberReq = matchRequireMemberAccess(value);
  if (memberReq) {
    ctx.reexports.push({
      exportedName,
      importedName: memberReq.memberName,
      specifier: memberReq.specifier,
    });
    return;
  }
  if (value.type === "Identifier" && value.name) {
    ctx.exports.push({ exportedName, localName: value.name });
    return;
  }
  if (isFunctionLikeNode(value)) {
    if (!value.id?.name) {
      ctx.assignedFnNames.set(value, exportedName);
    }
    recordPendingExportSymbol(ctx, value, exportedName);
    return;
  }
  if (
    value.type === "NewExpression" &&
    value.callee?.type === "Identifier" &&
    value.callee.name
  ) {
    ctx.instanceClasses[exportedName] = value.callee.name;
    return;
  }
  if (value.type === "ClassExpression") {
    ctx.exports.push({
      exportedName,
      localName: value.id?.name ?? "AnonymousClass",
    });
  }
}

/**
 * Handle `module.exports = ...`, `module.exports.x = ...`, `exports.x = ...`,
 * and file-scope `exports = ...` reassignment.
 */
export function handleCjsAssignment(
  left: unknown,
  right: unknown,
  isFileScope: boolean,
  ctx: CjsExtractionContext,
): void {
  const lhs = left as AstNode | null | undefined;
  const rhs = unwrapTsExpression(right) as AstNode | null | undefined;
  if (!lhs || !rhs) {
    return;
  }

  // `exports = ...` in file scope breaks the alias to `module.exports` for subsequent `exports.x = ...`.
  if (isFileScope && isExportsIdentifier(lhs)) {
    ctx.exportsReassigned = true;
    return;
  }

  // `module.exports = ...`
  if (isModuleExportsExpr(lhs)) {
    const req = matchRequireCall(rhs);
    if (req && req.specifier !== null) {
      ctx.reexports.push({
        exportedName: "default",
        importedName: "default",
        specifier: req.specifier,
      });
      ctx.reexports.push({
        exportedName: "*",
        importedName: "*",
        specifier: req.specifier,
      });
      return;
    }
    if (isFunctionLikeNode(rhs)) {
      ctx.defaultExportFnNodes.add(rhs);
      return;
    }
    if (rhs.type === "ObjectExpression" && Array.isArray(rhs.properties)) {
      for (const prop of rhs.properties) {
        if (prop.type === "SpreadElement") {
          const spreadReq = matchRequireCall(prop.argument);
          if (spreadReq && spreadReq.specifier !== null) {
            ctx.reexports.push({
              exportedName: "*",
              importedName: "*",
              specifier: spreadReq.specifier,
            });
          }
          continue;
        }
        if (prop.type !== "Property" || prop.computed || !prop.key) {
          continue;
        }
        const keyName = getStaticPropertyKeyName(prop.key);
        if (!keyName) {
          continue;
        }
        recordNamedCjsExportValue(keyName, asAstNode(prop.value), ctx);
      }
      return;
    }
    recordNamedCjsExportValue("default", rhs, ctx);
    return;
  }

  // `module.exports.x = ...` or `exports.x = ...` (only while `exports` has not been reassigned)
  if (lhs.type === "MemberExpression" && !lhs.computed) {
    const propName = getStaticPropertyKeyName(lhs.property);
    if (!propName) {
      return;
    }
    const isModuleExportsMember = isModuleExportsExpr(lhs.object);
    const isExportsMember =
      !ctx.exportsReassigned && isExportsIdentifier(lhs.object);
    if (isModuleExportsMember || isExportsMember) {
      recordNamedCjsExportValue(propName, rhs, ctx);
    }
  }
}

/**
 * Inspect a `CallExpression` for CJS patterns: `__esModule` marker, `require(...)`,
 * `require('./x').foo()`, or `require('./x')()`. Returns `{ handled: true, call? }`.
 */
export function handleCjsCallExpression(
  node: { start: number; end: number; callee: unknown },
  fromSymbol: string | null,
  line: number,
  codeSnippet: string,
  ctx: CjsExtractionContext,
): { handled: false } | { handled: true; call?: RawCall } {
  if (isEsModuleMarkerCall(node)) {
    return { handled: true };
  }
  const req = matchRequireCall(node);
  if (req) {
    recordRequireImport(node, req.specifier, ctx);
    return { handled: true };
  }
  const memberReq = matchRequireMemberAccess(node.callee);
  if (memberReq) {
    return {
      handled: true,
      call: {
        fromSymbol,
        calleeKind: "member",
        calleeName: memberReq.memberName,
        requireSpecifier: memberReq.specifier,
        line,
        codeSnippet,
      },
    };
  }
  const calleeReq = matchRequireCall(node.callee);
  if (calleeReq && calleeReq.specifier !== null) {
    return {
      handled: true,
      call: {
        fromSymbol,
        calleeKind: "identifier",
        calleeName: "default",
        requireSpecifier: calleeReq.specifier,
        line,
        codeSnippet,
      },
    };
  }
  return { handled: false };
}
