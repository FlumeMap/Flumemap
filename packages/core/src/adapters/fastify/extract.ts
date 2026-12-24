import type {
  ParsedFileFragment,
  RawCall,
  RawExprRef,
} from "../../languages/ts-js/parser.js";

const FASTIFY_SHORTHAND_METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
  "all",
]);

const FASTIFY_PRE_HOOKS = [
  "onRequest",
  "preParsing",
  "preValidation",
  "preHandler",
  "preSerialization",
] as const;

const FASTIFY_POST_HOOKS = [
  "onSend",
  "onResponse",
  "onTimeout",
  "onError",
] as const;

const MODULE_SCOPE = "";

export interface ExtractedFastifyRoute {
  fromSymbol: string | null;
  methods: string[];
  path: string | null;
  preHooks?: RawExprRef[];
  postHooks?: RawExprRef[];
  handler?: RawExprRef;
  line: number;
  codeSnippet: string;
}

export interface ExtractedFastifyRegister {
  fromSymbol: string | null;
  pluginRef: RawExprRef | null;
  /** `null` when `{ prefix }` is explicitly provided as a non-literal expression. */
  prefix: string | null;
  optsRef?: RawExprRef;
  line: number;
  codeSnippet: string;
}

export interface ExtractedFastifyHook {
  kind: "hook" | "error_handler" | "not_found";
  hookName?: string;
  handler?: RawExprRef;
  line: number;
  codeSnippet: string;
}

function collectFactoryNames(fragment: ParsedFileFragment): Set<string> {
  const names = new Set<string>(["fastify", "Fastify"]);
  for (const binding of fragment.importBindings) {
    if (
      binding.specifier === "fastify" ||
      binding.specifier.startsWith("fastify/")
    ) {
      if (binding.importedName === "default" || binding.importedName === "*") {
        names.add(binding.localName);
      }
    }
  }
  return names;
}

export function hasFastifyImportsOrSignals(fragment: ParsedFileFragment): boolean {
  if (
    fragment.imports.some(
      (imp) =>
        imp.specifier === "fastify" ||
        imp.specifier?.startsWith("fastify/") ||
        imp.specifier === "fastify-plugin",
    )
  ) {
    return true;
  }
  const factories = collectFactoryNames(fragment);
  for (const callee of Object.values(fragment.varInits ?? {})) {
    if (factories.has(callee)) {
      return true;
    }
  }
  for (const origin of Object.values(fragment.bindingOrigins ?? {})) {
    if (factories.has(origin)) {
      return true;
    }
  }
  return false;
}

function isFastifyInstanceType(typeName: string | undefined): boolean {
  return typeName === "FastifyInstance";
}

function addToScopeMap(
  scopes: Map<string, Set<string>>,
  scope: string,
  varName: string,
): boolean {
  let set = scopes.get(scope);
  if (!set) {
    set = new Set();
    scopes.set(scope, set);
  }
  if (set.has(varName)) {
    return false;
  }
  set.add(varName);
  return true;
}

/**
 * Track Fastify instance variable names per function scope (plus module scope):
 * - initialized from `fastify()` / `Fastify()` (or aliased default import from `"fastify"`)
 * - chained `.withTypeProvider<...>()` aliases (via `bindingOrigins` and `varInits`)
 * - parameters/variables typed `FastifyInstance`
 * - first parameter of any registered plugin function regardless of parameter name
 */
function buildFastifyVarLookup(
  fragment: ParsedFileFragment,
  pluginFnSymbols: ReadonlySet<string>,
): (fromSymbol: string | null, varName: string) => boolean {
  const factories = collectFactoryNames(fragment);
  const scopes = new Map<string, Set<string>>();

  for (const [name, callee] of Object.entries(fragment.varInits ?? {})) {
    if (factories.has(callee)) {
      addToScopeMap(scopes, MODULE_SCOPE, name);
    }
  }
  for (const [name, origin] of Object.entries(fragment.bindingOrigins ?? {})) {
    if (factories.has(origin)) {
      addToScopeMap(scopes, MODULE_SCOPE, name);
    }
  }

  for (const fn of fragment.functions) {
    if (pluginFnSymbols.has(fn.symbol) && fn.firstParam) {
      addToScopeMap(scopes, fn.symbol, fn.firstParam);
    }
  }

  for (const call of fragment.calls) {
    if (
      call.calleeKind === "member" &&
      call.objectName &&
      isFastifyInstanceType(call.objectTypeName)
    ) {
      addToScopeMap(scopes, call.fromSymbol ?? MODULE_SCOPE, call.objectName);
    }
  }

  const isInScope = (scope: string, varName: string): boolean =>
    Boolean(scopes.get(scope)?.has(varName) || scopes.get(MODULE_SCOPE)?.has(varName));

  // Propagate `const typed = app.withTypeProvider<...>()` aliases across scopes.
  const varInitsEntries = Object.entries(fragment.varInits ?? {});
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, callee] of varInitsEntries) {
      if (!callee.endsWith(".withTypeProvider")) {
        continue;
      }
      const receiver = callee.slice(0, -".withTypeProvider".length);
      if (isInScope(MODULE_SCOPE, receiver)) {
        if (addToScopeMap(scopes, MODULE_SCOPE, name)) {
          changed = true;
        }
      }
      for (const [scope, vars] of scopes) {
        if (scope !== MODULE_SCOPE && vars.has(receiver)) {
          if (addToScopeMap(scopes, scope, name)) {
            changed = true;
          }
        }
      }
    }
  }

  return (fromSymbol, varName) => isInScope(fromSymbol ?? MODULE_SCOPE, varName);
}

function extractHooksByNames(
  obj: RawExprRef,
  names: readonly string[],
): RawExprRef[] {
  if (obj.kind !== "object") {
    return [];
  }
  const hooks: RawExprRef[] = [];
  for (const name of names) {
    const prop = obj.properties[name];
    if (!prop) continue;
    if (prop.kind === "array") {
      hooks.push(...prop.elements);
    } else {
      hooks.push(prop);
    }
  }
  return hooks;
}

function extractRouteHooks(obj: RawExprRef): {
  preHooks?: RawExprRef[];
  postHooks?: RawExprRef[];
} {
  const preHooks = extractHooksByNames(obj, FASTIFY_PRE_HOOKS);
  const postHooks = extractHooksByNames(obj, FASTIFY_POST_HOOKS);
  return {
    ...(preHooks.length > 0 ? { preHooks } : {}),
    ...(postHooks.length > 0 ? { postHooks } : {}),
  };
}

function extractRouteObjectDetails(arg: RawExprRef): {
  methods: string[];
  path: string | null;
  preHooks?: RawExprRef[];
  postHooks?: RawExprRef[];
  handler?: RawExprRef;
} {
  if (arg.kind !== "object") {
    return { methods: [], path: null };
  }
  const urlProp = arg.properties.url ?? arg.properties.path;
  const path = urlProp?.kind === "string_literal" ? urlProp.value : null;

  const methodProp = arg.properties.method;
  let methods: string[] = [];
  if (methodProp?.kind === "string_literal") {
    methods = [methodProp.value.toUpperCase()];
  } else if (methodProp?.kind === "array") {
    const litMethods: string[] = [];
    let allLiterals = methodProp.elements.length > 0;
    for (const el of methodProp.elements) {
      if (el.kind === "string_literal") {
        litMethods.push(el.value.toUpperCase());
      } else {
        allLiterals = false;
        break;
      }
    }
    methods = allLiterals ? litMethods : [];
  }

  return {
    methods,
    path,
    ...extractRouteHooks(arg),
    ...(arg.properties.handler ? { handler: arg.properties.handler } : {}),
  };
}

/** Extract Fastify routes, `register()` calls, and lifecycle hooks from a single parsed file fragment. */
export function extractFileFastifyCalls(
  fragment: ParsedFileFragment,
  pluginFnSymbols: ReadonlySet<string>,
  onClaim?: (call: RawCall) => void,
): {
  routes: ExtractedFastifyRoute[];
  registers: ExtractedFastifyRegister[];
  hooks: ExtractedFastifyHook[];
} {
  const isFastifyVar = buildFastifyVarLookup(fragment, pluginFnSymbols);
  const routes: ExtractedFastifyRoute[] = [];
  const registers: ExtractedFastifyRegister[] = [];
  const hooks: ExtractedFastifyHook[] = [];

  for (const call of fragment.calls) {
    if (
      call.calleeKind !== "member" ||
      !call.objectName ||
      !call.calleeName ||
      !isFastifyVar(call.fromSymbol, call.objectName)
    ) {
      continue;
    }

    const args = call.args ?? [];
    const method = call.calleeName;

    if (FASTIFY_SHORTHAND_METHODS.has(method) && args.length >= 2) {
      onClaim?.(call);
      const firstArg = args[0];
      const path = firstArg?.kind === "string_literal" ? firstArg.value : null;
      const hooks =
        args[1]?.kind === "object" ? extractRouteHooks(args[1]) : {};
      let handler: RawExprRef | undefined;
      if (args.length >= 3) {
        handler = args[2];
      } else if (args[1]?.kind === "object") {
        handler = args[1].properties.handler;
      } else {
        handler = args[1];
      }
      routes.push({
        fromSymbol: call.fromSymbol,
        methods: [method.toUpperCase()],
        path,
        ...hooks,
        ...(handler ? { handler } : {}),
        line: call.line,
        codeSnippet: call.codeSnippet,
      });
      continue;
    }

    if (method === "route" && args.length >= 1) {
      onClaim?.(call);
      const details = extractRouteObjectDetails(args[0]!);
      routes.push({
        fromSymbol: call.fromSymbol,
        methods: details.methods,
        path: details.path,
        ...(details.preHooks ? { preHooks: details.preHooks } : {}),
        ...(details.postHooks ? { postHooks: details.postHooks } : {}),
        ...(details.handler ? { handler: details.handler } : {}),
        line: call.line,
        codeSnippet: call.codeSnippet,
      });
      continue;
    }

    if (method === "register" && args.length >= 1) {
      onClaim?.(call);
      let prefix: string | null = "";
      const optsArg = args[1];
      if (optsArg?.kind === "object" && "prefix" in optsArg.properties) {
        const prefixRef = optsArg.properties.prefix;
        prefix =
          prefixRef?.kind === "string_literal" ? prefixRef.value : null;
      }
      registers.push({
        fromSymbol: call.fromSymbol,
        pluginRef: args[0] ?? null,
        prefix,
        ...(optsArg ? { optsRef: optsArg } : {}),
        line: call.line,
        codeSnippet: call.codeSnippet,
      });
      continue;
    }

    if (method === "addHook" && args.length >= 2 && args[0]?.kind === "string_literal") {
      onClaim?.(call);
      hooks.push({
        kind: "hook",
        hookName: args[0].value,
        handler: args[1],
        line: call.line,
        codeSnippet: call.codeSnippet,
      });
      continue;
    }

    if (method === "setErrorHandler" && args.length >= 1) {
      onClaim?.(call);
      hooks.push({
        kind: "error_handler",
        handler: args[0],
        line: call.line,
        codeSnippet: call.codeSnippet,
      });
      continue;
    }

    if (method === "setNotFoundHandler" && args.length >= 1) {
      onClaim?.(call);
      hooks.push({
        kind: "not_found",
        handler: args.length >= 2 ? args[1] : args[0],
        line: call.line,
        codeSnippet: call.codeSnippet,
      });
    }
  }

  return { routes, registers, hooks };
}
