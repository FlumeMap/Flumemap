import type {
  Edge,
  EntryPointNode,
  FileNode,
  FunctionNode,
  Graph,
} from "@traceflow/core/schema";
import { buildDatasetFromGraph, buildPrototypeDataset } from "./mock-data.js";
import type { FunctionMeta, PrototypeDataset } from "../types.js";

interface DirSpec {
  dir: string;
  role: FileNode["role"];
  files: string[];
  description: string;
}

const UI_COMPONENT_FILES = [
  "Button.tsx",
  "Dialog.tsx",
  "Table.tsx",
  "Input.tsx",
  "Select.tsx",
  "Checkbox.tsx",
  "RadioGroup.tsx",
  "Switch.tsx",
  "Tabs.tsx",
  "Accordion.tsx",
  "Tooltip.tsx",
  "Popover.tsx",
  "DropdownMenu.tsx",
  "Badge.tsx",
  "Avatar.tsx",
  "Card.tsx",
  "Toast.tsx",
  "Progress.tsx",
  "Skeleton.tsx",
  "Breadcrumb.tsx",
  "Pagination.tsx",
  "CommandPalette.tsx",
];

const EXTRA_DIRS: DirSpec[] = [
  // Large 22-file UI folder for scrollable panel + windowed edge testing
  {
    dir: "src/components/ui",
    role: "utility",
    files: UI_COMPONENT_FILES,
    description: "Shared headless UI primitives and design-system controls.",
  },
  // Multi-file feature & page directories
  {
    dir: "src/components/checkout",
    role: "service",
    files: ["CheckoutForm.tsx", "PaymentSummary.tsx", "PromoCodeInput.tsx"],
    description: "Checkout flow UI widgets and payment summary views.",
  },
  {
    dir: "src/components/dashboard",
    role: "service",
    files: ["RevenueChart.tsx", "OrdersTable.tsx", "ActivityFeed.tsx"],
    description: "Merchant analytics widgets and activity feed.",
  },
  {
    dir: "src/pages/account",
    role: "api_endpoint",
    files: ["ProfilePage.tsx", "BillingPage.tsx"],
    description: "Customer account and billing settings pages.",
  },
  {
    dir: "src/pages/admin",
    role: "api_endpoint",
    files: ["UsersPage.tsx", "AuditLogPage.tsx"],
    description: "Internal admin console pages for users and audit logs.",
  },
  // Deep nested single-file (< 2 files) directories for bottom-up folding
  {
    dir: "src/features/billing/invoices/pdf",
    role: "service",
    files: ["renderInvoicePdf.ts"],
    description: "PDF invoice renderer.",
  },
  {
    dir: "src/features/billing/invoices/csv",
    role: "service",
    files: ["exportInvoicesCsv.ts"],
    description: "CSV ledger exporter.",
  },
  {
    dir: "src/features/billing/taxes/vat",
    role: "service",
    files: ["calculateEuVat.ts"],
    description: "EU VAT tax rules.",
  },
  {
    dir: "src/features/billing/taxes/us",
    role: "service",
    files: ["calculateUsSalesTax.ts"],
    description: "US state sales tax lookup.",
  },
  {
    dir: "src/features/auth/oauth/google",
    role: "service",
    files: ["googleOAuth.ts"],
    description: "Google OAuth2 callback handler.",
  },
  {
    dir: "src/features/auth/oauth/github",
    role: "service",
    files: ["githubOAuth.ts"],
    description: "GitHub OAuth2 callback handler.",
  },
  {
    dir: "src/features/auth/mfa/totp",
    role: "service",
    files: ["verifyTotp.ts"],
    description: "TOTP authenticator verification.",
  },
  {
    dir: "src/features/auth/mfa/webauthn",
    role: "service",
    files: ["verifyPasskey.ts"],
    description: "WebAuthn passkey assertion check.",
  },
  {
    dir: "src/services/notifications/email/templates",
    role: "utility",
    files: ["receiptEmail.ts"],
    description: "Transactional receipt email template.",
  },
  {
    dir: "src/services/notifications/email/providers",
    role: "service",
    files: ["resendClient.ts"],
    description: "Resend email delivery adapter.",
  },
  {
    dir: "src/services/notifications/sms/twilio",
    role: "service",
    files: ["sendSms.ts"],
    description: "Twilio SMS dispatch client.",
  },
  {
    dir: "src/services/notifications/push/apns",
    role: "service",
    files: ["sendApnsPush.ts"],
    description: "Apple Push Notification sender.",
  },
  {
    dir: "src/services/analytics/events/ingest",
    role: "service",
    files: ["trackEvent.ts"],
    description: "Event ingestion pipeline.",
  },
  {
    dir: "src/services/analytics/events/export",
    role: "service",
    files: ["flushWarehouse.ts"],
    description: "Analytics warehouse batch flush.",
  },
  {
    dir: "src/services/analytics/funnels/checkout",
    role: "service",
    files: ["checkoutFunnel.ts"],
    description: "Checkout conversion funnel aggregator.",
  },
  {
    dir: "src/workers/webhooks/stripe",
    role: "service",
    files: ["processStripeJob.ts"],
    description: "Async Stripe webhook worker.",
  },
  {
    dir: "src/workers/webhooks/github",
    role: "service",
    files: ["processGithubJob.ts"],
    description: "Async GitHub webhook worker.",
  },
  {
    dir: "src/workers/cleanup/sessions",
    role: "service",
    files: ["pruneExpiredSessions.ts"],
    description: "Nightly session cleanup job.",
  },
  {
    dir: "src/workers/cleanup/uploads",
    role: "service",
    files: ["pruneOrphanUploads.ts"],
    description: "Orphaned S3 upload reaper.",
  },
  {
    dir: "src/integrations/crm/hubspot",
    role: "service",
    files: ["syncHubspotContact.ts"],
    description: "HubSpot CRM contact sync.",
  },
  {
    dir: "src/integrations/crm/salesforce",
    role: "service",
    files: ["syncSalesforceLead.ts"],
    description: "Salesforce lead sync.",
  },
  {
    dir: "src/integrations/storage/s3",
    role: "utility",
    files: ["s3Presign.ts"],
    description: "AWS S3 presigned URL helper.",
  },
  {
    dir: "src/integrations/storage/gcs",
    role: "utility",
    files: ["gcsBucket.ts"],
    description: "Google Cloud Storage adapter.",
  },
  {
    dir: "src/config/env/prod",
    role: "config",
    files: ["prodConfig.ts"],
    description: "Production environment configuration.",
  },
  {
    dir: "src/config/env/staging",
    role: "config",
    files: ["stagingConfig.ts"],
    description: "Staging environment configuration.",
  },
  {
    dir: "src/hooks/auth",
    role: "utility",
    files: ["useSession.ts"],
    description: "Client session hook.",
  },
  {
    dir: "src/hooks/billing",
    role: "utility",
    files: ["useSubscription.ts"],
    description: "Client subscription state hook.",
  },
  {
    dir: "src/utils/formatting/currency",
    role: "utility",
    files: ["formatMoney.ts"],
    description: "Multi-currency formatting utility.",
  },
  {
    dir: "src/utils/formatting/dates",
    role: "utility",
    files: ["formatRelativeTime.ts"],
    description: "ISO & relative date formatting.",
  },
  {
    dir: "src/utils/validation/schemas",
    role: "utility",
    files: ["zodSchemas.ts"],
    description: "Shared Zod request/response schemas.",
  },
];

function baseNameToSymbol(fileName: string): string {
  return fileName.replace(/\.(ts|tsx)$/, "");
}

function fnId(dir: string, fileName: string): string {
  return `fn:${dir}/${fileName}#${baseNameToSymbol(fileName)}`;
}

function makeEdge(from: string, to: string, kind: Edge["kind"] = "calls", order = 0): Edge {
  return { kind, from, to, order };
}

/**
 * Builds a 36+ directory synthetic dataset for testing Phase 3 folder folding,
 * fan-in card heights, in-place scrollable 22-file panels, and windowed edges.
 */
export function buildLargePrototypeDataset(): PrototypeDataset {
  const base = buildPrototypeDataset();
  const nodes: Graph["nodes"] = [...base.graph.nodes];
  const edges: Edge[] = [...base.graph.edges];
  const functionMeta: Record<string, FunctionMeta> = { ...base.functionMeta };
  const moduleDescriptions: Record<string, { label: string; description: string }> = {};

  for (const mod of base.modules) {
    moduleDescriptions[mod.node.id] = {
      label: mod.label,
      description: mod.description,
    };
  }

  for (const spec of EXTRA_DIRS) {
    const moduleId = `module:${spec.dir}`;
    nodes.push({ id: moduleId, kind: "module" });
    moduleDescriptions[moduleId] = {
      label: spec.dir,
      description: spec.description,
    };

    for (const fileName of spec.files) {
      const fileId = `file:${spec.dir}/${fileName}`;
      const sym = baseNameToSymbol(fileName);
      const id = fnId(spec.dir, fileName);

      const fileNode: FileNode = {
        id: fileId,
        kind: "file",
        role: spec.role,
        parentId: moduleId,
      };
      const fnNode: FunctionNode = {
        id,
        kind: "function",
        parentId: fileId,
        startLine: 1,
        endLine: 32,
      };
      nodes.push(fileNode, fnNode);

      functionMeta[id] = {
        name: sym,
        signature: `${sym}(input: unknown): Promise<void>`,
        deterministicFallback: `${spec.role} · ${spec.dir}/${fileName}`,
        isAsync: !fileName.endsWith(".tsx"),
      };
    }
  }

  // Extra entry points for richer large-repo navigation
  const extraEntries: Array<{ entry: EntryPointNode; targetFn: string }> = [
    {
      entry: {
        id: "entry:http:GET /api/invoices/:id/pdf",
        kind: "entry_point",
        parentId: "file:src/features/billing/invoices/pdf/renderInvoicePdf.ts",
        label: "GET /api/invoices/:id/pdf",
      },
      targetFn: fnId("src/features/billing/invoices/pdf", "renderInvoicePdf.ts"),
    },
    {
      entry: {
        id: "entry:http:POST /api/oauth/google",
        kind: "entry_point",
        parentId: "file:src/features/auth/oauth/google/googleOAuth.ts",
        label: "POST /api/oauth/google",
      },
      targetFn: fnId("src/features/auth/oauth/google", "googleOAuth.ts"),
    },
  ];

  for (const item of extraEntries) {
    nodes.push(item.entry);
    edges.push(makeEdge(item.entry.id, item.targetFn, "handles", 0));
  }

  // Top, middle, and bottom UI component edges for scroll-windowed edge testing
  const uiEdges: Array<[string, string]> = [
    // Top rows (indices 0..4: Button, Dialog, Table, Input, Select)
    [fnId("src/components/checkout", "CheckoutForm.tsx"), fnId("src/components/ui", "Button.tsx")],
    [fnId("src/components/checkout", "PaymentSummary.tsx"), fnId("src/components/ui", "Dialog.tsx")],
    [fnId("src/components/dashboard", "OrdersTable.tsx"), fnId("src/components/ui", "Table.tsx")],
    [fnId("src/pages/admin", "UsersPage.tsx"), fnId("src/components/ui", "Table.tsx")],
    [fnId("src/components/checkout", "CheckoutForm.tsx"), fnId("src/components/ui", "Input.tsx")],
    [fnId("src/components/checkout", "PromoCodeInput.tsx"), fnId("src/components/ui", "Select.tsx")],
    // Middle rows (indices 8..15: Tabs, Tooltip, Popover, DropdownMenu, Badge, Card)
    [fnId("src/pages/account", "ProfilePage.tsx"), fnId("src/components/ui", "Tabs.tsx")],
    [fnId("src/components/checkout", "PromoCodeInput.tsx"), fnId("src/components/ui", "Tooltip.tsx")],
    [fnId("src/components/dashboard", "RevenueChart.tsx"), fnId("src/components/ui", "Popover.tsx")],
    [fnId("src/pages/account", "ProfilePage.tsx"), fnId("src/components/ui", "DropdownMenu.tsx")],
    [fnId("src/components/dashboard", "ActivityFeed.tsx"), fnId("src/components/ui", "Badge.tsx")],
    [fnId("src/components/dashboard", "RevenueChart.tsx"), fnId("src/components/ui", "Card.tsx")],
    // Bottom rows (indices 19..21: Breadcrumb, Pagination, CommandPalette)
    [fnId("src/pages/account", "BillingPage.tsx"), fnId("src/components/ui", "Breadcrumb.tsx")],
    [fnId("src/pages/admin", "AuditLogPage.tsx"), fnId("src/components/ui", "Pagination.tsx")],
    [fnId("src/hooks/auth", "useSession.ts"), fnId("src/components/ui", "CommandPalette.tsx")],
    [fnId("src/hooks/billing", "useSubscription.ts"), fnId("src/components/ui", "Toast.tsx")],
  ];

  for (const [from, to] of uiEdges) {
    edges.push(makeEdge(from, to, "imports"));
  }

  // Cross-module call graph with varying fan-in (high fan-in on src/lib & src/repositories)
  const crossEdges: Array<[string, string]> = [
    [fnId("src/pages/account", "BillingPage.tsx"), fnId("src/hooks/billing", "useSubscription.ts")],
    [fnId("src/pages/account", "ProfilePage.tsx"), fnId("src/hooks/auth", "useSession.ts")],
    [fnId("src/components/checkout", "CheckoutForm.tsx"), "fn:src/services/billing/checkout.ts#createCheckoutOrder"],
    [fnId("src/components/checkout", "PaymentSummary.tsx"), fnId("src/utils/formatting/currency", "formatMoney.ts")],
    [fnId("src/components/dashboard", "ActivityFeed.tsx"), fnId("src/utils/formatting/dates", "formatRelativeTime.ts")],
    [fnId("src/features/billing/invoices/pdf", "renderInvoicePdf.ts"), "fn:src/repositories/ordersRepo.ts#markOrderPaid"],
    [fnId("src/features/billing/invoices/pdf", "renderInvoicePdf.ts"), fnId("src/integrations/storage/s3", "s3Presign.ts")],
    [fnId("src/features/billing/invoices/csv", "exportInvoicesCsv.ts"), "fn:src/repositories/ordersRepo.ts#markOrderPaid"],
    [fnId("src/features/billing/taxes/vat", "calculateEuVat.ts"), fnId("src/utils/validation/schemas", "zodSchemas.ts")],
    [fnId("src/features/billing/taxes/us", "calculateUsSalesTax.ts"), fnId("src/utils/validation/schemas", "zodSchemas.ts")],
    [fnId("src/features/auth/oauth/google", "googleOAuth.ts"), "fn:src/services/auth/login.ts#authenticateUser"],
    [fnId("src/features/auth/oauth/github", "githubOAuth.ts"), "fn:src/services/auth/login.ts#authenticateUser"],
    [fnId("src/features/auth/mfa/totp", "verifyTotp.ts"), "fn:src/repositories/usersRepo.ts#findUserByEmail"],
    [fnId("src/features/auth/mfa/webauthn", "verifyPasskey.ts"), "fn:src/repositories/usersRepo.ts#findUserByEmail"],
    [fnId("src/services/notifications/email/providers", "resendClient.ts"), fnId("src/services/notifications/email/templates", "receiptEmail.ts")],
    [fnId("src/services/notifications/email/providers", "resendClient.ts"), "fn:src/lib/logger.ts#logEvent"],
    [fnId("src/services/notifications/sms/twilio", "sendSms.ts"), "fn:src/lib/logger.ts#logEvent"],
    [fnId("src/services/notifications/push/apns", "sendApnsPush.ts"), "fn:src/lib/logger.ts#logEvent"],
    [fnId("src/services/analytics/events/ingest", "trackEvent.ts"), fnId("src/services/analytics/events/export", "flushWarehouse.ts")],
    [fnId("src/services/analytics/funnels/checkout", "checkoutFunnel.ts"), fnId("src/services/analytics/events/ingest", "trackEvent.ts")],
    [fnId("src/workers/webhooks/stripe", "processStripeJob.ts"), "fn:src/services/billing/stripeClient.ts#verifyWebhookSignature"],
    [fnId("src/workers/webhooks/stripe", "processStripeJob.ts"), fnId("src/services/notifications/email/providers", "resendClient.ts")],
    [fnId("src/workers/webhooks/github", "processGithubJob.ts"), "fn:src/lib/logger.ts#logEvent"],
    [fnId("src/workers/cleanup/sessions", "pruneExpiredSessions.ts"), "fn:src/repositories/usersRepo.ts#findUserByEmail"],
    [fnId("src/workers/cleanup/uploads", "pruneOrphanUploads.ts"), fnId("src/integrations/storage/s3", "s3Presign.ts")],
    [fnId("src/integrations/crm/hubspot", "syncHubspotContact.ts"), "fn:src/lib/logger.ts#logEvent"],
    [fnId("src/integrations/crm/salesforce", "syncSalesforceLead.ts"), "fn:src/lib/logger.ts#logEvent"],
    [fnId("src/integrations/storage/gcs", "gcsBucket.ts"), fnId("src/config/env/prod", "prodConfig.ts")],
    [fnId("src/integrations/storage/s3", "s3Presign.ts"), fnId("src/config/env/staging", "stagingConfig.ts")],
  ];

  for (const [from, to] of crossEdges) {
    edges.push(makeEdge(from, to, "calls"));
  }

  const graph: Graph = {
    ...base.graph,
    metadata: {
      ...base.graph.metadata,
      resolutionStats: {
        totalImports: 142,
        resolvedImports: 137,
      },
    },
    nodes,
    edges,
  };

  return buildDatasetFromGraph({
    repoName: "acme-platform-monorepo",
    graph,
    functionMeta,
    issues: base.issues,
    moduleDescriptions,
  });
}
