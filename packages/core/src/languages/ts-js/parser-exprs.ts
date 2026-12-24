import {
  getLineCol,
  getStaticPropertyKeyName,
  unwrapTsExpression,
  type RawCallChainStep,
  type RawDirective,
  type RawExprRef,
} from "./parser-metadata.js";

export interface ExprExtractionContext {
  lineStarts: readonly number[];
  reserveSymbol: (base: string, startOffset: number) => string;
  preassignedInlineSymbols: WeakMap<object, string>;
  getCurrentClassName: () => string | undefined;
  getAssignedName?: (node: object) => string | undefined;
}

interface AstLike {
  type?: string;
  name?: string;
  value?: unknown;
  start?: number;
  computed?: boolean;
  directive?: string;
  expression?: unknown;
  id?: { name?: string };
  object?: unknown;
  meta?: { type?: string; name?: string };
  property?: { type?: string; name?: string };
  callee?: unknown;
  arguments?: readonly unknown[];
  elements?: readonly unknown[];
  source?: unknown;
  properties?: readonly {
    type?: string;
    computed?: boolean;
    key?: unknown;
    value?: unknown;
  }[];
}

/** Resolve an identifier or `this.<prop>` receiver expression to a local key name. */
export function extractReceiverName(rawObject: unknown): string | null {
  const obj = unwrapTsExpression(rawObject) as AstLike | null;
  if (!obj) {
    return null;
  }
  if (obj.type === "Identifier" && obj.name) {
    return obj.name;
  }
  if (
    obj.type === "MemberExpression" &&
    !obj.computed &&
    obj.property?.type === "Identifier" &&
    obj.property.name
  ) {
    const inner = unwrapTsExpression(obj.object) as AstLike | null;
    if (inner?.type === "ThisExpression") {
      return `this.${obj.property.name}`;
    }
  }
  return null;
}

/** Resolve a static callee expression (`fn` or `obj.method`) to a dotted name. */
export function extractStaticCalleeName(rawCallee: unknown): string | null {
  const callee = unwrapTsExpression(rawCallee) as AstLike | null;
  if (!callee) {
    return null;
  }
  if (callee.type === "Identifier" && callee.name) {
    return callee.name;
  }
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property?.type === "Identifier" &&
    callee.property.name
  ) {
    const obj = unwrapTsExpression(callee.object) as AstLike | null;
    if (obj?.type === "Identifier" && obj.name) {
      return `${obj.name}.${callee.property.name}`;
    }
  }
  return null;
}

/** Extract a single normalized `RawExprRef` from an AST expression node. */
export function extractSingleExprRef(
  rawNode: unknown,
  ctx: ExprExtractionContext,
): RawExprRef | null {
  const node = unwrapTsExpression(rawNode) as AstLike | null;
  if (!node || typeof node !== "object") {
    return null;
  }
  if (node.type === "Literal" && typeof node.value === "string") {
    return { kind: "string_literal", value: node.value };
  }
  if (node.type === "Literal" && typeof node.value === "boolean") {
    return { kind: "boolean_literal", value: node.value };
  }
  if (node.type === "Identifier" && node.name) {
    return { kind: "identifier", name: node.name };
  }
  if (
    (node.type === "ArrowFunctionExpression" ||
      node.type === "FunctionExpression") &&
    typeof node.start === "number"
  ) {
    const existing = ctx.preassignedInlineSymbols.get(node);
    if (existing) {
      return { kind: "inline_fn", name: existing };
    }
    const { line, col } = getLineCol(ctx.lineStarts, node.start);
    const base =
      ctx.getAssignedName?.(node) ??
      node.id?.name ??
      `anonymous@L${line}:C${col}`;
    const symbol = ctx.reserveSymbol(base, node.start);
    ctx.preassignedInlineSymbols.set(node, symbol);
    return { kind: "inline_fn", name: symbol };
  }
  if (node.type === "ArrayExpression") {
    const elements: RawExprRef[] = [];
    for (const el of node.elements ?? []) {
      const ref = extractSingleExprRef(el, ctx);
      if (ref) {
        elements.push(ref);
      }
    }
    return { kind: "array", elements };
  }
  if (node.type === "ObjectExpression") {
    const properties: Record<string, RawExprRef> = {};
    for (const prop of node.properties ?? []) {
      if (prop.type !== "Property" || prop.computed || !prop.key) {
        continue;
      }
      const keyName = getStaticPropertyKeyName(prop.key);
      if (!keyName) {
        continue;
      }
      const valueRef = extractSingleExprRef(prop.value, ctx);
      if (valueRef) {
        properties[keyName] = valueRef;
      }
    }
    return { kind: "object", properties };
  }
  if (node.type === "ImportExpression") {
    const sourceNode = unwrapTsExpression(node.source) as AstLike | null;
    const specifier =
      sourceNode?.type === "Literal" && typeof sourceNode.value === "string"
        ? sourceNode.value
        : null;
    return { kind: "dynamic_import", specifier };
  }
  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.property?.type === "Identifier" &&
    node.property.name
  ) {
    const obj = unwrapTsExpression(node.object) as AstLike | null;
    if (obj?.type === "ThisExpression") {
      const className = ctx.getCurrentClassName();
      return {
        kind: "member",
        objectName: "this",
        memberName: node.property.name,
        ...(className ? { className } : {}),
      };
    }
    if (obj?.type === "Identifier" && obj.name) {
      return {
        kind: "member",
        objectName: obj.name,
        memberName: node.property.name,
      };
    }
    if (
      obj?.type === "MetaProperty" &&
      obj.meta?.name === "import" &&
      obj.property?.name === "meta"
    ) {
      return {
        kind: "member",
        objectName: "import.meta",
        memberName: node.property.name,
      };
    }
  }
  if (node.type === "NewExpression") {
    const calleeRef = extractSingleExprRef(node.callee, ctx);
    const argRefs = extractExprRefs(node.arguments ?? [], ctx);
    if (calleeRef) {
      return { kind: "new", callee: calleeRef, args: argRefs };
    }
  }
  if (node.type === "CallExpression") {
    const callee = unwrapTsExpression(node.callee) as AstLike | null;
    if (
      callee?.type === "MemberExpression" &&
      !callee.computed &&
      callee.property?.type === "Identifier" &&
      callee.property.name === "bind"
    ) {
      return extractSingleExprRef(callee.object, ctx);
    }
    const calleeRef = extractSingleExprRef(node.callee, ctx);
    const argRefs = extractExprRefs(node.arguments ?? [], ctx);
    if (calleeRef) {
      return { kind: "call", callee: calleeRef, args: argRefs };
    }
  }
  if (typeof node.start === "number") {
    return { kind: "unknown", name: "<expression>" };
  }
  return null;
}

/** Extract `ident[Symbol.for("name")] = true` assignments for framework metadata (e.g. Fastify `skip-override`). */
export function extractSymbolPropertyAssignment(
  rawLeft: unknown,
  rawRight: unknown,
): { objectName: string; symbolName: string } | null {
  const right = unwrapTsExpression(rawRight) as AstLike | null;
  if (right?.type !== "Literal" || right.value !== true) {
    return null;
  }
  const left = unwrapTsExpression(rawLeft) as AstLike | null;
  if (!left || left.type !== "MemberExpression" || !left.computed) {
    return null;
  }
  const obj = unwrapTsExpression(left.object) as AstLike | null;
  if (obj?.type !== "Identifier" || !obj.name) {
    return null;
  }
  const prop = unwrapTsExpression(left.property) as AstLike | null;
  if (!prop || prop.type !== "CallExpression") {
    return null;
  }
  if (extractStaticCalleeName(prop.callee) !== "Symbol.for") {
    return null;
  }
  const firstArg = unwrapTsExpression(prop.arguments?.[0]) as AstLike | null;
  if (firstArg?.type !== "Literal" || typeof firstArg.value !== "string") {
    return null;
  }
  return { objectName: obj.name, symbolName: firstArg.value };
}

/** Extract normalized `RawExprRef` entries for a call's argument list. */
export function extractExprRefs(
  args: readonly unknown[],
  ctx: ExprExtractionContext,
): RawExprRef[] {
  const refs: RawExprRef[] = [];
  for (const rawArg of args) {
    const ref = extractSingleExprRef(rawArg, ctx);
    if (ref) {
      refs.push(ref);
    }
  }
  return refs;
}

/**
 * Walk preceding chained member calls (`root.step1(...).step2(...).current(...)`)
 * and return the root receiver name and ordered preceding steps.
 */
export function extractMemberCallChain(
  rawCalleeObject: unknown,
  ctx: ExprExtractionContext,
): { rootName: string; steps: RawCallChainStep[] } | null {
  const steps: RawCallChainStep[] = [];
  let cur = unwrapTsExpression(rawCalleeObject) as AstLike | null;
  while (cur && cur.type === "CallExpression") {
    const curCallee = unwrapTsExpression(cur.callee) as AstLike | null;
    if (
      !curCallee ||
      curCallee.type !== "MemberExpression" ||
      curCallee.computed ||
      curCallee.property?.type !== "Identifier" ||
      !curCallee.property.name
    ) {
      return null;
    }
    steps.unshift({
      method: curCallee.property.name,
      args: extractExprRefs(cur.arguments ?? [], ctx),
    });
    const receiver = extractReceiverName(curCallee.object);
    if (receiver) {
      return { rootName: receiver, steps };
    }
    cur = unwrapTsExpression(curCallee.object) as AstLike | null;
  }
  return null;
}

/** Extract leading directive prologues (e.g. `"use server"`, `"use client"`) from a statement list. */
export function extractLeadingDirectives(
  statements: readonly unknown[] | undefined,
  symbol: string | null,
): RawDirective[] {
  if (!statements || statements.length === 0) {
    return [];
  }
  const directives: RawDirective[] = [];
  for (const rawStmt of statements) {
    const stmt = rawStmt as AstLike | null;
    if (!stmt || stmt.type !== "ExpressionStatement") {
      break;
    }
    if (typeof stmt.directive === "string") {
      directives.push({ value: stmt.directive, symbol });
      continue;
    }
    // Check raw `stmt.expression` without unwrapping parens so `("use server");`
    // is not misclassified as a directive prologue.
    const expr = stmt.expression as AstLike | null;
    if (expr?.type === "Literal" && typeof expr.value === "string") {
      directives.push({ value: expr.value, symbol });
      continue;
    }
    break;
  }
  return directives;
}

/** Register `${ownerName}.${propKey}` names for object-literal function/arrow properties. */
export function registerObjectPropertyNames(
  unwrapped: unknown,
  ownerName: string,
  assignedFnNames: WeakMap<object, string>,
  outerStartMap: WeakMap<object, number>,
): void {
  const obj = unwrapped as {
    type?: string;
    properties?: readonly {
      type?: string;
      computed?: boolean;
      start?: number;
      key?: unknown;
      value?: unknown;
    }[];
  } | null;
  if (obj?.type !== "ObjectExpression" || !obj.properties) {
    return;
  }
  for (const prop of obj.properties) {
    if (prop.type !== "Property" || prop.computed || !prop.key) {
      continue;
    }
    const propKey = getStaticPropertyKeyName(prop.key);
    const propVal = unwrapTsExpression(prop.value);
    if (propKey && propVal && typeof propVal === "object") {
      assignedFnNames.set(propVal, `${ownerName}.${propKey}`);
      if (typeof prop.start === "number") {
        outerStartMap.set(propVal, prop.start);
      }
    }
  }
}

/** Propagate a variable name to the sole inline function argument of a wrapper call (e.g. `asyncHandler(async () => ...)`). */
export function registerWrappedHandlerName(
  unwrapped: unknown,
  name: string,
  assignedFnNames: WeakMap<object, string>,
): void {
  const node = unwrapped as AstLike | null;
  if (node?.type !== "CallExpression" || !node.arguments) {
    return;
  }
  const fnArgs: object[] = [];
  const callArgs: object[] = [];
  for (const rawArg of node.arguments) {
    const arg = unwrapTsExpression(rawArg) as AstLike | null;
    if (!arg || typeof arg !== "object") {
      continue;
    }
    if (
      arg.type === "ArrowFunctionExpression" ||
      arg.type === "FunctionExpression"
    ) {
      fnArgs.push(arg);
    } else if (arg.type === "CallExpression") {
      callArgs.push(arg);
    }
  }
  if (fnArgs.length === 1 && callArgs.length === 0) {
    assignedFnNames.set(fnArgs[0]!, name);
  } else if (fnArgs.length === 0 && callArgs.length === 1) {
    registerWrappedHandlerName(callArgs[0], name, assignedFnNames);
  }
}
