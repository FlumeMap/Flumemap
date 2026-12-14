// Browser-safe contract imported by @traceflow/ui; keep free of node:* imports.
import { z } from "zod";

export const SCHEMA_VERSION = 1 as const;

export const BUILT_IN_FILE_ROLES = [
  "page_route",
  "api_endpoint",
  "component",
  "service",
  "repository",
  "model",
  "utility",
  "config",
  "unknown",
] as const;

export type BuiltInFileRole = (typeof BUILT_IN_FILE_ROLES)[number];

// Enforce POSIX repo-relative paths so node IDs stay deterministic across OSes.
function isRepoRelativePath(value: string): boolean {
  if (value.length === 0 || value.startsWith("/") || value.includes("\\")) {
    return false;
  }
  return !value.split("/").some((segment) => segment === "..");
}

function repoRelativeId(prefix: string) {
  return z
    .string()
    .startsWith(prefix)
    .refine(
      (id) => isRepoRelativePath(id.slice(prefix.length)),
      `Expected repo-relative path after "${prefix}"`,
    );
}

export const ModuleIdSchema = repoRelativeId("module:");
export const FileIdSchema = repoRelativeId("file:");
export const FunctionIdSchema = z
  .string()
  .startsWith("fn:")
  .refine((id) => {
    const rest = id.slice("fn:".length);
    const hashIndex = rest.indexOf("#");
    return (
      hashIndex > 0 &&
      hashIndex < rest.length - 1 &&
      isRepoRelativePath(rest.slice(0, hashIndex))
    );
  }, 'Expected "fn:<relPath>#<symbol>" with repo-relative path');

export const EntryPointIdSchema = z
  .string()
  .regex(/^entry:[^:]+:.+/, 'Expected "entry:<kind>:<target>"');

export const NodeIdSchema = z.union([
  ModuleIdSchema,
  FileIdSchema,
  FunctionIdSchema,
  EntryPointIdSchema,
]);

export type NodeId = z.infer<typeof NodeIdSchema>;

export const ResolutionStatsSchema = z.object({
  totalImports: z.number().int().nonnegative(),
  resolvedImports: z.number().int().nonnegative(),
});

export type ResolutionStats = z.infer<typeof ResolutionStatsSchema>;

export const GitMetadataSchema = z.object({
  branch: z.string().min(1),
  headSha: z.string().min(1),
  changedFiles: z.array(z.string().min(1)),
});

export type GitMetadata = z.infer<typeof GitMetadataSchema>;

export const GraphMetadataSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  generatedAt: z.iso.datetime(),
  framework: z.string().min(1).optional(),
  resolutionStats: ResolutionStatsSchema,
  git: GitMetadataSchema.optional(),
});

export type GraphMetadata = z.infer<typeof GraphMetadataSchema>;

export const ModuleNodeSchema = z.object({
  id: ModuleIdSchema,
  kind: z.literal("module"),
  parentId: NodeIdSchema.optional(),
});

export type ModuleNode = z.infer<typeof ModuleNodeSchema>;

export const FileNodeSchema = z.object({
  id: FileIdSchema,
  kind: z.literal("file"),
  // Open string rather than z.enum(BUILT_IN_FILE_ROLES) so custom roles (e.g. "UI") work in v1.
  role: z.string().min(1),
  parentId: NodeIdSchema.optional(),
});

export type FileNode = z.infer<typeof FileNodeSchema>;

export const FunctionNodeSchema = z.object({
  id: FunctionIdSchema,
  kind: z.literal("function"),
  parentId: NodeIdSchema.optional(),
});

export type FunctionNode = z.infer<typeof FunctionNodeSchema>;

export const EntryPointNodeSchema = z.object({
  id: EntryPointIdSchema,
  kind: z.literal("entry_point"),
  parentId: NodeIdSchema.optional(),
});

export type EntryPointNode = z.infer<typeof EntryPointNodeSchema>;

export const NodeSchema = z.discriminatedUnion("kind", [
  ModuleNodeSchema,
  FileNodeSchema,
  FunctionNodeSchema,
  EntryPointNodeSchema,
]);

export type Node = z.infer<typeof NodeSchema>;

export const EDGE_KINDS = ["imports", "calls", "handles"] as const;

export const EdgeKindSchema = z.enum(EDGE_KINDS);

export type EdgeKind = z.infer<typeof EdgeKindSchema>;

export const EdgeSchema = z.object({
  kind: EdgeKindSchema,
  from: NodeIdSchema,
  to: NodeIdSchema,
});

export type Edge = z.infer<typeof EdgeSchema>;

export const GraphSchema = z.object({
  metadata: GraphMetadataSchema,
  nodes: z.array(NodeSchema),
  edges: z.array(EdgeSchema),
});

export type Graph = z.infer<typeof GraphSchema>;

/** Parse and validate an unknown value as a v1 TraceFlow graph, throwing on error. */
export function parseGraph(input: unknown): Graph {
  return GraphSchema.parse(input);
}

/** Validate an unknown value as a v1 TraceFlow graph without throwing. */
export function safeParseGraph(input: unknown) {
  return GraphSchema.safeParse(input);
}
