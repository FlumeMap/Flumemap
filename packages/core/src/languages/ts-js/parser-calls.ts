import {
  getStaticPropertyKeyName,
  unwrapTsExpression,
  type RawCall,
} from "./parser-metadata.js";

/** Extract the root identifier name from a `TSTypeReference` annotation. */
export function extractTypeReferenceName(typeAnn: unknown): string | undefined {
  if (!typeAnn || typeof typeAnn !== "object") {
    return undefined;
  }
  const inner =
    (typeAnn as { typeAnnotation?: unknown }).typeAnnotation ?? typeAnn;
  if (!inner || typeof inner !== "object") {
    return undefined;
  }
  const node = inner as {
    type?: string;
    typeName?: {
      type?: string;
      name?: string;
      left?: { type?: string; name?: string };
    };
  };
  if (node.type !== "TSTypeReference" || !node.typeName) {
    return undefined;
  }
  if (node.typeName.type === "Identifier") {
    return node.typeName.name;
  }
  if (
    node.typeName.type === "TSQualifiedName" &&
    node.typeName.left?.type === "Identifier"
  ) {
    return node.typeName.left.name;
  }
  return undefined;
}

/** Walk a chained `MemberExpression` / `CallExpression` receiver back to its root identifier. */
export function extractRootReceiverIdentifier(
  node: unknown,
): string | undefined {
  let current = node;
  while (current && typeof current === "object") {
    const unwrapped = unwrapTsExpression(current);
    if (!unwrapped || typeof unwrapped !== "object") {
      return undefined;
    }
    const typed = unwrapped as {
      type?: string;
      name?: string;
      object?: unknown;
      callee?: unknown;
      expression?: unknown;
    };
    if (typed.type === "Identifier") {
      return typed.name;
    }
    if (typed.type === "MemberExpression") {
      current = typed.object;
      continue;
    }
    if (typed.type === "CallExpression") {
      current = typed.callee;
      continue;
    }
    if (typed.type === "ChainExpression") {
      current = typed.expression;
      continue;
    }
    return undefined;
  }
  return undefined;
}

function extractParamNameAndType(param: unknown): {
  name: string;
  typeName: string;
  isParameterProperty: boolean;
} | null {
  if (!param || typeof param !== "object") {
    return null;
  }
  const p = param as {
    type?: string;
    parameter?: unknown;
    left?: unknown;
    name?: string;
    typeAnnotation?: unknown;
  };
  const isParameterProperty = p.type === "TSParameterProperty" && Boolean(p.parameter);
  const inner = isParameterProperty ? (p.parameter as typeof p) : p;
  const id =
    inner.type === "AssignmentPattern" && inner.left
      ? (inner.left as typeof p)
      : inner;
  if (id.type !== "Identifier" || !id.name) {
    return null;
  }
  const typeName = extractTypeReferenceName(id.typeAnnotation);
  if (!typeName) {
    return null;
  }
  return { name: id.name, typeName, isParameterProperty };
}

/** Record parameter type annotations into the current function's type scope. */
export function collectParamTypes(
  params: readonly unknown[] | undefined,
  scope: Map<string, string>,
): void {
  if (!params) {
    return;
  }
  for (const param of params) {
    const info = extractParamNameAndType(param);
    if (info) {
      scope.set(info.name, info.typeName);
    }
  }
}

/** Record constructor parameter property types (`constructor(private svc: Svc)`) into `instanceClasses`. */
export function collectConstructorPropTypes(
  className: string | undefined,
  methodValue: unknown,
  instanceClasses: Record<string, string>,
): void {
  if (
    !className ||
    !methodValue ||
    typeof methodValue !== "object" ||
    !("params" in methodValue)
  ) {
    return;
  }
  const params = (methodValue as { params?: unknown[] }).params ?? [];
  for (const param of params) {
    const info = extractParamNameAndType(param);
    if (info?.isParameterProperty) {
      instanceClasses[`${className}.${info.name}`] = info.typeName;
    }
  }
}

/** Record `const { a, b: alias } = obj` destructured member bindings. */
export function collectDestructuredBindings(
  properties: readonly {
    type: string;
    computed?: boolean;
    key?: unknown;
    value?: { type: string; name?: string; left?: { type: string; name?: string } };
  }[],
  init: unknown,
  currentClassName: string | undefined,
  destructuredBindings: Record<
    string,
    { objectName: string; memberName: string }
  >,
): void {
  const unwrapped = unwrapTsExpression(init) as {
    type?: string;
    name?: string;
    callee?: { type?: string; name?: string };
  } | null;
  const sourceObjectName =
    unwrapped?.type === "Identifier"
      ? unwrapped.name
      : unwrapped?.type === "NewExpression" &&
          unwrapped.callee?.type === "Identifier"
        ? unwrapped.callee.name
        : unwrapped?.type === "ThisExpression"
          ? currentClassName
          : undefined;
  if (!sourceObjectName) {
    return;
  }
  for (const prop of properties) {
    if (prop.type !== "Property" || prop.computed || !prop.key || !prop.value) {
      continue;
    }
    const memberName = getStaticPropertyKeyName(prop.key);
    const targetNode =
      prop.value.type === "AssignmentPattern" ? prop.value.left : prop.value;
    if (memberName && targetNode?.type === "Identifier" && targetNode.name) {
      destructuredBindings[targetNode.name] = {
        objectName: sourceObjectName,
        memberName,
      };
    }
  }
}

/** Extract the name of the first identifier parameter, if any. */
export function extractFirstParamName(
  params: readonly unknown[] | undefined,
): string | undefined {
  const first = params?.[0] as
    | {
        type?: string;
        name?: string;
        left?: { type?: string; name?: string };
        parameter?: {
          type?: string;
          name?: string;
          left?: { type?: string; name?: string };
        };
      }
    | undefined;
  if (!first) return undefined;
  const inner =
    first.type === "TSParameterProperty" && first.parameter
      ? first.parameter
      : first;
  const id =
    inner.type === "AssignmentPattern" && inner.left ? inner.left : inner;
  return id.type === "Identifier" && id.name ? id.name : undefined;
}

/** Build a `RawCall` descriptor for a non-Express `CallExpression`. */
export function buildRawCall(
  rawCallee: {
    type: string;
    name?: string;
    computed?: boolean;
    object?: {
      type: string;
      name?: string;
      computed?: boolean;
      object?: { type: string };
      property?: { type: string; name?: string };
    };
    property?: { type: string; name?: string };
  },
  fromSymbol: string | null,
  line: number,
  codeSnippet: string,
  lookupScopedType: (name: string) => string | undefined,
): RawCall {
  // Unwrap `<target>.bind(...)` so call edges link directly to the bound target.
  let callee = unwrapTsExpression(rawCallee) as typeof rawCallee;
  while (
    callee?.type === "MemberExpression" &&
    !callee.computed &&
    callee.property?.type === "Identifier" &&
    callee.property.name === "bind" &&
    callee.object
  ) {
    callee = unwrapTsExpression(callee.object) as typeof rawCallee;
  }

  if (callee.type === "Identifier" && callee.name) {
    return {
      fromSymbol,
      calleeKind: "identifier",
      calleeName: callee.name,
      line,
      codeSnippet,
    };
  }

  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property?.type === "Identifier" &&
    callee.property.name
  ) {
    if (callee.object?.type === "ThisExpression") {
      return {
        fromSymbol,
        calleeKind: "this_member",
        calleeName: callee.property.name,
        line,
        codeSnippet,
      };
    }
    if (callee.object?.type === "Identifier" && callee.object.name) {
      const objectTypeName = lookupScopedType(callee.object.name);
      return {
        fromSymbol,
        calleeKind: "member",
        objectName: callee.object.name,
        calleeName: callee.property.name,
        ...(objectTypeName ? { objectTypeName } : {}),
        line,
        codeSnippet,
      };
    }
    if (
      callee.object?.type === "MemberExpression" &&
      !callee.object.computed &&
      callee.object.object?.type === "ThisExpression" &&
      callee.object.property?.type === "Identifier" &&
      callee.object.property.name
    ) {
      return {
        fromSymbol,
        calleeKind: "this_prop_member",
        objectName: callee.object.property.name,
        calleeName: callee.property.name,
        line,
        codeSnippet,
      };
    }
  }

  const rootObjectName = extractRootReceiverIdentifier(callee);
  const objectTypeName = rootObjectName
    ? lookupScopedType(rootObjectName)
    : undefined;
  return {
    fromSymbol,
    calleeKind: "dynamic",
    ...(rootObjectName ? { rootObjectName } : {}),
    ...(objectTypeName ? { objectTypeName } : {}),
    line,
    codeSnippet,
  };
}
