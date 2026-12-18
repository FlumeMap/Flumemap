import type { Graph } from "@traceflow/core/schema";
import { mockGraph } from "./mock-graph.js";
import type {
  FunctionMeta,
  IssueItem,
  ModuleSummary,
  PrototypeDataset,
} from "./types.js";

const functionMeta: Record<string, FunctionMeta> = {
  "fn:src/routes/auth.ts#postLogin": {
    name: "postLogin",
    signature: "postLogin(req: Request, res: Response): Promise<void>",
    jsdoc: "Validates login payload and delegates credential check to auth service.",
    deterministicFallback: "api_endpoint · POST /api/auth/login → authenticateUser",
    isAsync: true,
  },
  "fn:src/middleware/rateLimit.ts#checkRateLimit": {
    name: "checkRateLimit",
    signature: "checkRateLimit(req: Request, res: Response, next: NextFunction): void",
    jsdoc: "Enforces sliding-window IP rate limit before passing to route handler.",
    deterministicFallback: "service · POST /api/auth/login → postLogin",
  },
  "fn:src/services/auth/login.ts#authenticateUser": {
    name: "authenticateUser",
    signature: "authenticateUser(email: string, password: string): Promise<AuthResult>",
    jsdoc: "Finds user by email, checks password hash in constant time, and signs a 7-day JWT.",
    deterministicFallback: "service · calls findUserByEmail, signAccessToken, logEvent",
    isAsync: true,
  },
  "fn:src/services/auth/jwt.ts#signAccessToken": {
    name: "signAccessToken",
    signature: "signAccessToken(userId: string, role: UserRole): string",
    jsdoc: "Signs an HS256 JWT payload with 7-day expiration.",
    deterministicFallback: "utility · leaf function",
  },
  "fn:src/services/auth/jwt.ts#verifyAccessToken": {
    name: "verifyAccessToken",
    signature: "verifyAccessToken(token: string): JwtPayload",
    jsdoc: "Verifies bearer signature and rejects expired or malformed tokens.",
    deterministicFallback: "utility · leaf function",
  },
  "fn:src/repositories/usersRepo.ts#findUserByEmail": {
    name: "findUserByEmail",
    signature: "findUserByEmail(email: string): Promise<UserRecord | null>",
    jsdoc: "Queries normalized user record by lowercase email index.",
    deterministicFallback: "repository · leaf function",
    isAsync: true,
  },
  "fn:src/routes/checkout.ts#postCheckout": {
    name: "postCheckout",
    signature: "postCheckout(req: AuthedRequest, res: Response): Promise<void>",
    jsdoc: "Starts checkout session for authenticated user and returns client secret.",
    deterministicFallback: "api_endpoint · POST /api/checkout → createCheckoutOrder",
    isAsync: true,
  },
  "fn:src/middleware/requireAuth.ts#requireAuth": {
    name: "requireAuth",
    signature: "requireAuth(req: Request, res: Response, next: NextFunction): void",
    jsdoc: "Extracts Bearer token, verifies JWT, and attaches session user to request.",
    deterministicFallback: "service · calls verifyAccessToken, postCheckout",
  },
  "fn:src/services/billing/checkout.ts#createCheckoutOrder": {
    name: "createCheckoutOrder",
    signature: "createCheckoutOrder(input: CheckoutInput): Promise<OrderSession>",
    jsdoc: "Persists pending order, creates Stripe intent, and loads custom payment adapter.",
    deterministicFallback: "service · calls insertOrder, createPaymentIntent, loadPaymentAdapter",
    isAsync: true,
  },
  "fn:src/services/billing/stripeClient.ts#createPaymentIntent": {
    name: "createPaymentIntent",
    signature: "createPaymentIntent(orderId: string, amountCents: number): Promise<Intent>",
    jsdoc: "Calls external Stripe SDK to initialize payment intent for order.",
    deterministicFallback: "service · external stripe SDK call",
    isAsync: true,
    callsExternal: true,
  },
  "fn:src/repositories/ordersRepo.ts#insertOrder": {
    name: "insertOrder",
    signature: "insertOrder(order: NewOrder): Promise<OrderRecord>",
    jsdoc: "Inserts pending order row with idempotency key.",
    deterministicFallback: "repository · leaf function",
    isAsync: true,
  },
  "fn:src/repositories/ordersRepo.ts#markOrderPaid": {
    name: "markOrderPaid",
    signature: "markOrderPaid(orderId: string, receiptUrl: string): Promise<void>",
    jsdoc: "Marks order status as paid and records settlement timestamp.",
    deterministicFallback: "repository · leaf function",
    isAsync: true,
  },
  "fn:src/routes/webhooks.ts#handleStripeWebhook": {
    name: "handleStripeWebhook",
    signature: "handleStripeWebhook(req: Request, res: Response): Promise<void>",
    jsdoc: "Verifies Stripe webhook signature and marks matching order as paid.",
    deterministicFallback: "api_endpoint · calls verifyWebhookSignature, markOrderPaid, logEvent",
    isAsync: true,
  },
  "fn:src/services/billing/stripeClient.ts#verifyWebhookSignature": {
    name: "verifyWebhookSignature",
    signature: "verifyWebhookSignature(rawBody: Buffer, sig: string): StripeEvent",
    deterministicFallback: "service · leaf function",
  },
  "fn:src/routes/jobs.ts#runReconcileJob": {
    name: "runReconcileJob",
    signature: "runReconcileJob(ctx: CronContext): Promise<ReconcileReport>",
    jsdoc: "Nightly cron trigger that reconciles unsettled ledger entries.",
    deterministicFallback: "api_endpoint · CRON /jobs/reconcile → reconcileLedger",
    isAsync: true,
  },
  "fn:src/services/billing/reconcile.ts#reconcileLedger": {
    name: "reconcileLedger",
    signature: "reconcileLedger(batchId: string): Promise<void>",
    jsdoc: "Scans pending ledger items and delegates status sync (cyclic fallback).",
    deterministicFallback: "service · calls syncInvoiceStatus, logEvent",
    isAsync: true,
  },
  "fn:src/services/billing/reconcile.ts#syncInvoiceStatus": {
    name: "syncInvoiceStatus",
    signature: "syncInvoiceStatus(invoiceId: string): Promise<void>",
    deterministicFallback: "service · calls reconcileLedger, markOrderPaid",
    isAsync: true,
  },
  "fn:src/lib/logger.ts#logEvent": {
    name: "logEvent",
    signature: "logEvent(level: LogLevel, event: string, meta?: Record<string, unknown>): void",
    jsdoc: "Emits structured JSON log line with request correlation ID.",
    deterministicFallback: "utility · shared observability hub",
  },
  "fn:src/lib/pluginLoader.ts#loadPaymentAdapter": {
    name: "loadPaymentAdapter",
    signature: "loadPaymentAdapter(providerName: string): Promise<PaymentAdapter>",
    deterministicFallback: "config · dynamic import adapter",
    isAsync: true,
  },
};

const issues: IssueItem[] = [
  {
    id: "issue:dynamic-adapter",
    kind: "unresolved",
    severity: "error",
    moduleId: "module:src/lib",
    fileId: "file:src/lib/pluginLoader.ts",
    nodeId: "fn:src/lib/pluginLoader.ts#loadPaymentAdapter",
    title: "Dynamic import in loadPaymentAdapter",
    detail: "Template literal import path cannot be resolved statically.",
    ref: mockGraph.unresolved![0],
  },
  {
    id: "issue:cycle-reconcile",
    kind: "cycle",
    severity: "warning",
    moduleId: "module:src/services/billing",
    fileId: "file:src/services/billing/reconcile.ts",
    nodeId: "fn:src/services/billing/reconcile.ts#reconcileLedger",
    title: "Mutual recursion cycle in billing reconcile",
    detail: "reconcileLedger ↔ syncInvoiceStatus forms a 2-node cycle.",
    cyclePath: [
      "fn:src/services/billing/reconcile.ts#reconcileLedger",
      "fn:src/services/billing/reconcile.ts#syncInvoiceStatus",
    ],
  },
  {
    id: "issue:unresolvable-ratelimit",
    kind: "unresolved",
    severity: "warning",
    moduleId: "module:src/middleware",
    fileId: "file:src/middleware/rateLimit.ts",
    nodeId: "fn:src/middleware/rateLimit.ts#checkRateLimit",
    title: "Dynamic handler dispatch in checkRateLimit",
    detail: "Computed property call `handlers[tier]?.(req, res)` is unresolvable.",
    ref: mockGraph.unresolved![2],
  },
  {
    id: "issue:external-stripe",
    kind: "unresolved",
    severity: "warning",
    moduleId: "module:src/services/billing",
    fileId: "file:src/services/billing/stripeClient.ts",
    nodeId: "fn:src/services/billing/stripeClient.ts#createPaymentIntent",
    title: "External SDK boundary in createPaymentIntent",
    detail: "Calls external `stripe` package beyond repo AST.",
    ref: mockGraph.unresolved![1],
  },
];

const MODULE_DESCRIPTIONS: Record<string, { label: string; description: string }> = {
  "module:src/routes": {
    label: "src/routes",
    description: "HTTP & Cron Entry Points receiving external traffic.",
  },
  "module:src/middleware": {
    label: "src/middleware",
    description: "Auth guards and IP rate limiting before route execution.",
  },
  "module:src/services/auth": {
    label: "src/services/auth",
    description: "Credential verification and JWT token signing/validation.",
  },
  "module:src/services/billing": {
    label: "src/services/billing",
    description: "Checkout orchestration, Stripe payment intents, and ledger reconciliation.",
  },
  "module:src/repositories": {
    label: "src/repositories",
    description: "Database persistence hubs for users and orders.",
  },
  "module:src/lib": {
    label: "src/lib",
    description: "Cross-cutting structured logging and dynamic plugin loading.",
  },
};

export interface BuildDatasetInput {
  repoName: string;
  graph: Graph;
  functionMeta: Record<string, FunctionMeta>;
  issues: IssueItem[];
  moduleDescriptions?: Record<string, { label: string; description: string }>;
}

/**
 * Builds a complete PrototypeDataset from a Graph, function metadata, and issues.
 */
export function buildDatasetFromGraph(input: BuildDatasetInput): PrototypeDataset {
  const { repoName, graph, functionMeta, issues, moduleDescriptions = {} } = input;
  const allNodesById: PrototypeDataset["allNodesById"] = {};
  for (const node of graph.nodes) {
    allNodesById[node.id] = node;
  }

  const files = graph.nodes.filter((n) => n.kind === "file");
  const entryNodes = graph.nodes.filter((n) => n.kind === "entry_point");

  const getModuleId = (nodeId: string): string | undefined => {
    let cur = allNodesById[nodeId];
    while (cur) {
      if (cur.kind === "module") return cur.id;
      if (!cur.parentId) return undefined;
      cur = allNodesById[cur.parentId];
    }
    return undefined;
  };

  const getFileId = (nodeId: string): string | undefined => {
    let cur = allNodesById[nodeId];
    while (cur) {
      if (cur.kind === "file") return cur.id;
      if (!cur.parentId) return undefined;
      cur = allNodesById[cur.parentId];
    }
    return undefined;
  };

  const fileEdgeCount: Record<string, number> = {};
  for (const edge of graph.edges) {
    const f1 = getFileId(edge.from);
    const f2 = getFileId(edge.to);
    if (f1) fileEdgeCount[f1] = (fileEdgeCount[f1] ?? 0) + 1;
    if (f2 && f2 !== f1) fileEdgeCount[f2] = (fileEdgeCount[f2] ?? 0) + 1;
  }

  const modules: ModuleSummary[] = graph.nodes
    .filter((n) => n.kind === "module")
    .map((mod) => {
      const modFiles = files.filter((f) => f.parentId === mod.id);
      const roleCounts: Record<string, number> = {};
      for (const f of modFiles) {
        roleCounts[f.role] = (roleCounts[f.role] ?? 0) + 1;
      }

      const modEntryPoints = entryNodes.filter((ep) => getModuleId(ep.id) === mod.id);
      const hubs = modFiles
        .map((f) => ({
          fileId: f.id,
          path: f.id.replace("file:", ""),
          role: f.role,
          edgeCount: fileEdgeCount[f.id] ?? 0,
        }))
        .sort((a, b) => b.edgeCount - a.edgeCount)
        .filter((h) => h.edgeCount >= 3);

      const modIssues = issues.filter((i) => i.moduleId === mod.id);

      return {
        node: mod,
        label: moduleDescriptions[mod.id]?.label ?? mod.id.replace("module:", ""),
        description: moduleDescriptions[mod.id]?.description ?? "",
        files: modFiles,
        entryPoints: modEntryPoints,
        roleCounts,
        hubs,
        unresolvedCount: modIssues.filter((i) => i.kind === "unresolved").length,
        cycleCount: modIssues.filter((i) => i.kind === "cycle").length,
      };
    });

  const modEdgeMap = new Map<
    string,
    { fromModule: string; toModule: string; edgeCount: number; kinds: Set<Graph["edges"][number]["kind"]> }
  >();
  for (const edge of graph.edges) {
    const m1 = getModuleId(edge.from);
    const m2 = getModuleId(edge.to);
    if (m1 && m2 && m1 !== m2) {
      const key = `${m1}->${m2}`;
      const existing = modEdgeMap.get(key);
      if (existing) {
        existing.edgeCount += 1;
        existing.kinds.add(edge.kind);
      } else {
        modEdgeMap.set(key, {
          fromModule: m1,
          toModule: m2,
          edgeCount: 1,
          kinds: new Set([edge.kind]),
        });
      }
    }
  }

  const moduleEdges = Array.from(modEdgeMap.values()).map((e) => ({
    fromModule: e.fromModule,
    toModule: e.toModule,
    edgeCount: e.edgeCount,
    kinds: Array.from(e.kinds),
  }));

  const entryPoints = entryNodes.map((ep) => {
    const label = ep.label ?? ep.id;
    const [method, ...rest] = label.split(" ");
    return {
      ...ep,
      moduleId: getModuleId(ep.id) ?? "module:src/routes",
      method: method ?? "HTTP",
      path: rest.join(" ") || label,
    };
  });

  return {
    repoName,
    graph,
    modules,
    moduleEdges,
    functionMeta,
    issues,
    entryPoints,
    allNodesById,
  };
}

export function buildPrototypeDataset(): PrototypeDataset {
  return buildDatasetFromGraph({
    repoName: "acme-commerce-api",
    graph: mockGraph,
    functionMeta,
    issues,
    moduleDescriptions: MODULE_DESCRIPTIONS,
  });
}
