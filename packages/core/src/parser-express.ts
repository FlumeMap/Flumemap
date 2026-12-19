import {
  getLineCol,
  unwrapTsExpression,
  type RawExpressHandlerRef,
} from "./parser-metadata.js";

export const EXPRESS_HTTP_METHODS = new Set([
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

export interface ExpressHandlerContext {
  lineStarts: readonly number[];
  reserveSymbol: (base: string, startOffset: number) => string;
  preassignedInlineSymbols: WeakMap<object, string>;
  getCurrentClassName: () => string | undefined;
}

interface AstLike {
  type?: string;
  name?: string;
  start?: number;
  computed?: boolean;
  id?: { name?: string };
  object?: unknown;
  property?: { type?: string; name?: string };
  callee?: unknown;
  arguments?: readonly unknown[];
  elements?: readonly unknown[];
}

function extractSingleExpressHandlerRef(
  rawNode: unknown,
  ctx: ExpressHandlerContext,
): RawExpressHandlerRef | null {
  const node = unwrapTsExpression(rawNode) as AstLike | null;
  if (!node || typeof node !== "object") {
    return null;
  }
  if (node.type === "Identifier" && node.name) {
    return { kind: "identifier", name: node.name };
  }
  if (
    (node.type === "ArrowFunctionExpression" ||
      node.type === "FunctionExpression") &&
    typeof node.start === "number"
  ) {
    const { line, col } = getLineCol(ctx.lineStarts, node.start);
    const base = node.id?.name ?? `anonymous@L${line}:C${col}`;
    const symbol = ctx.reserveSymbol(base, node.start);
    ctx.preassignedInlineSymbols.set(node, symbol);
    return { kind: "inline_fn", name: symbol };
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
  }
  if (node.type === "CallExpression") {
    const callee = unwrapTsExpression(node.callee) as AstLike | null;
    if (
      callee?.type === "MemberExpression" &&
      !callee.computed &&
      callee.property?.type === "Identifier" &&
      callee.property.name === "bind"
    ) {
      return extractSingleExpressHandlerRef(callee.object, ctx);
    }
    const calleeRef = extractSingleExpressHandlerRef(node.callee, ctx);
    const argRefs = extractExpressHandlerRefs(node.arguments ?? [], ctx);
    if (calleeRef) {
      return { kind: "call", callee: calleeRef, args: argRefs };
    }
  }
  if (typeof node.start === "number") {
    return { kind: "unknown", name: "<expression>" };
  }
  return null;
}

/** Extract and flatten Express route handler references, unwrapping `.bind(...)` and arrays. */
export function extractExpressHandlerRefs(
  args: readonly unknown[],
  ctx: ExpressHandlerContext,
): RawExpressHandlerRef[] {
  const refs: RawExpressHandlerRef[] = [];
  for (const rawArg of args) {
    const arg = unwrapTsExpression(rawArg) as AstLike | null;
    if (!arg) {
      continue;
    }
    if (arg.type === "ArrayExpression") {
      refs.push(...extractExpressHandlerRefs(arg.elements ?? [], ctx));
      continue;
    }
    if (arg.type === "CallExpression") {
      const callee = unwrapTsExpression(arg.callee) as AstLike | null;
      if (
        callee?.type === "MemberExpression" &&
        !callee.computed &&
        callee.property?.type === "Identifier" &&
        callee.property.name === "bind"
      ) {
        refs.push(...extractExpressHandlerRefs([callee.object], ctx));
        continue;
      }
    }
    const ref = extractSingleExpressHandlerRef(arg, ctx);
    if (ref) {
      refs.push(ref);
    }
  }
  return refs;
}

/** Resolve a router receiver expression (`router` or `this.router`) to a file-local router variable key. */
export function extractRouterVarName(rawObject: unknown): string | null {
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

/** Detect chained `router.route("/path").get(...).post(...)` calls and return the root router & path. */
export function extractChainedRouteCall(
  rawCall: unknown,
  httpMethods: ReadonlySet<string>,
): {
  routerVar: string;
  method: string;
  path: string | null;
  routeCallNode: object;
} | null {
  const node = rawCall as AstLike | null;
  const callee = node?.callee as AstLike | undefined;
  if (
    callee?.type !== "MemberExpression" ||
    callee.computed ||
    callee.property?.type !== "Identifier" ||
    !callee.property.name
  ) {
    return null;
  }
  const methodName = callee.property.name;
  if (!httpMethods.has(methodName) || methodName === "use") {
    return null;
  }

  let cur = unwrapTsExpression(callee.object) as AstLike | null;
  while (cur && cur.type === "CallExpression") {
    const curCallee = cur.callee as AstLike | undefined;
    if (
      curCallee?.type !== "MemberExpression" ||
      curCallee.computed ||
      curCallee.property?.type !== "Identifier" ||
      !curCallee.property.name
    ) {
      return null;
    }
    const propName = curCallee.property.name;
    if (propName === "route") {
      const routerVar = extractRouterVarName(curCallee.object);
      if (!routerVar) {
        return null;
      }
      const firstArg = cur.arguments?.[0] as
        | { type?: string; value?: unknown }
        | undefined;
      const path =
        firstArg?.type === "Literal" && typeof firstArg.value === "string"
          ? firstArg.value
          : null;
      return {
        routerVar,
        method: methodName.toUpperCase(),
        path,
        routeCallNode: cur,
      };
    }
    if (httpMethods.has(propName) && propName !== "use") {
      cur = unwrapTsExpression(curCallee.object) as AstLike | null;
      continue;
    }
    return null;
  }
  return null;
}

/** Collect identifier targets from `app.use(...)` mount arguments, flattening arrays. */
export function extractMountTargetVars(args: readonly unknown[]): string[] {
  const targets: string[] = [];
  for (const rawArg of args) {
    const arg = unwrapTsExpression(rawArg) as AstLike | null;
    if (!arg) {
      continue;
    }
    if (arg.type === "ArrayExpression") {
      targets.push(...extractMountTargetVars(arg.elements ?? []));
    } else if (arg.type === "Identifier" && arg.name) {
      targets.push(arg.name);
    }
  }
  return targets;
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

/** Return true when an unwrapped initializer is `express()`, `Router()`, or `express.Router()`. */
export function isRouterFactoryCall(unwrapped: unknown): boolean {
  const node = unwrapped as AstLike | null;
  if (node?.type !== "CallExpression") {
    return false;
  }
  const callee = node.callee as AstLike | undefined;
  return Boolean(
    (callee?.type === "Identifier" &&
      (callee.name === "express" || callee.name === "Router")) ||
      (callee?.type === "MemberExpression" &&
        callee.property?.type === "Identifier" &&
        callee.property.name === "Router"),
  );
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
