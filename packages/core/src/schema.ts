// Browser-safe contract imported by @flumemap/ui; keep free of node:* imports.
import { z } from "zod";
import type { SummariesStore, SummaryFreshness } from "./summary.js";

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

const RepoRelativePathSchema = z
  .string()
  .refine(isRepoRelativePath, "Expected repo-relative POSIX path");

export const SkippedFileSchema = z.object({
  path: RepoRelativePathSchema,
  reason: z.string().min(1),
});

export type SkippedFile = z.infer<typeof SkippedFileSchema>;

export const GraphMetadataSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  generatedAt: z.iso.datetime(),
  frameworks: z.array(z.string().min(1)).min(1).optional(),
  resolutionStats: ResolutionStatsSchema,
  git: GitMetadataSchema.optional(),
  filesFound: z.number().int().nonnegative().optional(),
  filesParsed: z.number().int().nonnegative().optional(),
  filesSkipped: z.array(SkippedFileSchema).optional(),
  warnings: z.array(z.string().min(1)).optional(),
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
  hash: z.string().min(1).optional(),
});

export type FileNode = z.infer<typeof FileNodeSchema>;

export const FunctionNodeSchema = z.object({
  id: FunctionIdSchema,
  kind: z.literal("function"),
  parentId: NodeIdSchema.optional(),
  hash: z.string().min(1).optional(),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  isAnonymous: z.boolean().optional(),
  exported: z.boolean().optional(),
  signature: z.string().min(1).optional(),
  jsdoc: z.string().min(1).optional(),
});

export type FunctionNode = z.infer<typeof FunctionNodeSchema>;

export const EntryPointNodeSchema = z.object({
  id: EntryPointIdSchema,
  kind: z.literal("entry_point"),
  parentId: NodeIdSchema.optional(),
  label: z.string().min(1).optional(),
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
  order: z.number().int().nonnegative().optional(),
});

export type Edge = z.infer<typeof EdgeSchema>;

export const UNRESOLVED_REFERENCE_KINDS = ["call", "import", "route"] as const;

export const UnresolvedReferenceKindSchema = z.enum(UNRESOLVED_REFERENCE_KINDS);

export type UnresolvedReferenceKind = z.infer<
  typeof UnresolvedReferenceKindSchema
>;

export const UNRESOLVED_REASONS = [
  "dynamic",
  "external",
  "unresolvable",
] as const;

export const UnresolvedReasonSchema = z.enum(UNRESOLVED_REASONS);

export type UnresolvedReason = z.infer<typeof UnresolvedReasonSchema>;

export const UnresolvedReferenceSchema = z.object({
  kind: UnresolvedReferenceKindSchema,
  from: NodeIdSchema,
  codeSnippet: z.string().min(1),
  reason: UnresolvedReasonSchema,
  line: z.number().int().positive().optional(),
});

export type UnresolvedReference = z.infer<typeof UnresolvedReferenceSchema>;

export const GraphSchema = z.object({
  metadata: GraphMetadataSchema,
  nodes: z.array(NodeSchema),
  edges: z.array(EdgeSchema),
  unresolved: z.array(UnresolvedReferenceSchema).optional(),
});

export type Graph = z.infer<typeof GraphSchema>;

/** Parse and validate an unknown value as a v1 FlumeMap graph, throwing on error. */
export function parseGraph(input: unknown): Graph {
  return GraphSchema.parse(input);
}

/** Validate an unknown value as a v1 FlumeMap graph without throwing. */
export function safeParseGraph(input: unknown) {
  return GraphSchema.safeParse(input);
}

export const DEFAULT_MAX_ITEMS_PER_FILE = 25 as const;

/** Resolve the collision-free `.flumemap/maps/<rel-module-path>.md` path for a Module. */
export function getModuleMapRelPath(modulePath: string): string {
  const normalized =
    modulePath.length > 1 && modulePath.endsWith("/")
      ? modulePath.slice(0, -1)
      : modulePath;

  if (normalized === ".") {
    return "maps/_root.md";
  }

  if (
    !isRepoRelativePath(normalized) ||
    normalized.split("/").some((segment) => segment === "." || segment === "")
  ) {
    throw new Error(`Expected repo-relative Module path, got "${modulePath}"`);
  }

  return `maps/${normalized}.md`;
}

export const MapRenderOptionsSchema = z.object({
  maxItemsPerFile: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_MAX_ITEMS_PER_FILE),
});

export type MapRenderOptions = z.input<typeof MapRenderOptionsSchema>;

export const RootMapModuleEntrySchema = z.object({
  modulePath: RepoRelativePathSchema,
  fileCount: z.number().int().nonnegative(),
  entryPointCount: z.number().int().nonnegative(),
  mainHub: RepoRelativePathSchema.optional(),
  cycleCount: z.number().int().nonnegative().optional(),
});

export type RootMapModuleEntry = z.infer<typeof RootMapModuleEntrySchema>;

export const RootMapSchema = z.object({
  frameworks: z.array(z.string().min(1)).min(1).optional(),
  modules: z.array(RootMapModuleEntrySchema),
});

export type RootMap = z.infer<typeof RootMapSchema>;

export const ModuleMapEntryPointSchema = z.object({
  id: EntryPointIdSchema,
  label: z.string().min(1),
});

export type ModuleMapEntryPoint = z.infer<typeof ModuleMapEntryPointSchema>;

export const ModuleMapHubSchema = z.object({
  path: RepoRelativePathSchema,
  role: z.string().min(1),
  edgeCount: z.number().int().nonnegative(),
});

export type ModuleMapHub = z.infer<typeof ModuleMapHubSchema>;

export const ModuleMapSchema = z.object({
  modulePath: RepoRelativePathSchema,
  fileCount: z.number().int().nonnegative(),
  entryPoints: z.array(ModuleMapEntryPointSchema),
  hubs: z.array(ModuleMapHubSchema),
  cycles: z.array(z.string().min(1)).optional(),
});

export type ModuleMap = z.infer<typeof ModuleMapSchema>;

export function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function formatTruncationFallback(
  shown: number,
  total: number,
  noun: string,
): string {
  return `> Showing ${shown} of ${total} ${noun}. Run \`npx flumemap exec\` to query the full graph.`;
}

/** Render the root `.flumemap/MAP.md` Module-grouped table of contents. */
export function renderRootMap(
  map: RootMap,
  options?: MapRenderOptions,
): string {
  const parsedMap = RootMapSchema.parse(map);
  const { maxItemsPerFile } = MapRenderOptionsSchema.parse(options ?? {});

  const sorted = [...parsedMap.modules].sort((a, b) =>
    compareAscii(a.modulePath, b.modulePath),
  );
  const visible = sorted.slice(0, maxItemsPerFile);

  const lines: string[] = ["# FlumeMap Map"];
  if (parsedMap.frameworks && parsedMap.frameworks.length > 0) {
    const sortedFrameworks = [...new Set(parsedMap.frameworks)].sort(compareAscii);
    lines.push(`Frameworks: ${sortedFrameworks.join(", ")}`);
  }
  lines.push("");

  for (const mod of visible) {
    const relPath = getModuleMapRelPath(mod.modulePath);
    const parts = [
      `- [${mod.modulePath}](${relPath}) — ${mod.fileCount} files, ${mod.entryPointCount} entry points`,
    ];
    if (mod.mainHub) {
      parts.push(`hub: ${mod.mainHub}`);
    }
    if (mod.cycleCount && mod.cycleCount > 0) {
      parts.push(`cycles: ${mod.cycleCount}`);
    }
    lines.push(parts.join(" | "));
  }

  if (sorted.length > visible.length) {
    lines.push("");
    lines.push(
      formatTruncationFallback(visible.length, sorted.length, "modules"),
    );
  }

  return `${lines.join("\n")}\n`;
}

/** Render a per-Module `.flumemap/maps/<rel-module-path>.md` detail file. */
export function renderModuleMap(
  map: ModuleMap,
  options?: MapRenderOptions,
): string {
  const parsedMap = ModuleMapSchema.parse(map);
  const { maxItemsPerFile } = MapRenderOptionsSchema.parse(options ?? {});

  const sortedEntryPoints = [...parsedMap.entryPoints].sort(
    (a, b) => compareAscii(a.id, b.id) || compareAscii(a.label, b.label),
  );
  const sortedHubs = [...parsedMap.hubs].sort(
    (a, b) => b.edgeCount - a.edgeCount || compareAscii(a.path, b.path),
  );
  const sortedCycles = [...(parsedMap.cycles ?? [])].sort(compareAscii);

  const totalItems =
    sortedEntryPoints.length + sortedHubs.length + sortedCycles.length;
  let remaining = maxItemsPerFile;

  const visibleEntryPoints = sortedEntryPoints.slice(0, remaining);
  remaining -= visibleEntryPoints.length;

  const visibleHubs = sortedHubs.slice(0, remaining);
  remaining -= visibleHubs.length;

  const visibleCycles = sortedCycles.slice(0, remaining);
  const shownItems =
    visibleEntryPoints.length + visibleHubs.length + visibleCycles.length;

  const lines: string[] = [
    `# Module: ${parsedMap.modulePath}`,
    `Files: ${parsedMap.fileCount}`,
  ];

  if (visibleEntryPoints.length > 0) {
    lines.push("", "## Entry Points");
    for (const ep of visibleEntryPoints) {
      lines.push(`- \`${ep.id}\` — ${ep.label}`);
    }
  }

  if (visibleHubs.length > 0) {
    lines.push("", "## Key Hubs");
    for (const hub of visibleHubs) {
      lines.push(`- \`${hub.path}\` (${hub.role}, ${hub.edgeCount} edges)`);
    }
  }

  if (visibleCycles.length > 0) {
    lines.push("", "## Cycles");
    for (const cycle of visibleCycles) {
      lines.push(`- ${cycle}`);
    }
  }

  if (totalItems > shownItems) {
    lines.push("");
    lines.push(formatTruncationFallback(shownItems, totalItems, "items"));
  }

  return `${lines.join("\n")}\n`;
}

export interface ApiHubSummary {
  nodeId: NodeId;
  inDegree: number;
  outDegree: number;
  totalDegree: number;
}

export interface OverviewResponse {
  repoName?: string;
  repoRoot?: string;
  metadata: GraphMetadata;
  modules: Array<{ id: string; fileCount: number; entryPointCount: number }>;
  files?: FileNode[];
  functions?: FunctionNode[];
  importEdges?: Edge[];
  handlesEdges?: Edge[];
  moduleEdges: Array<{ from: string; to: string; kind: EdgeKind; count: number }>;
  fileRoles: Record<string, number>;
  hubs: {
    imports: ApiHubSummary[];
    calls: ApiHubSummary[];
  };
  cycles: {
    imports: string[][];
    calls: string[][];
  };
  unresolved: {
    total: number;
    byKind: Record<string, number>;
    byReason: Record<string, number>;
    items: UnresolvedReference[];
  };
  summaries?: SummariesStore;
  summaryFreshness?: Record<string, SummaryFreshness>;
}

export interface ApiEntryPoint {
  id: string;
  label?: string;
  tag: string;
  fileId?: string;
  moduleId?: string;
}

export interface EntriesResponse {
  entries: ApiEntryPoint[];
  grouped: Record<string, ApiEntryPoint[]>;
}

export interface FlowResponse {
  entryPointId: NodeId;
  nodes: Node[];
  edges: Edge[];
  unresolved: UnresolvedReference[];
}

export interface ScopeImportBinding {
  name: string;
  specifier: string;
}

export interface ScopeBindings {
  imports: ScopeImportBinding[];
  moduleVars: string[];
  globals: string[];
}

export interface SourceResponse {
  file: string;
  startLine: number;
  endLine: number;
  content: string;
  lineCount: number;
  scopeBindings?: ScopeBindings;
}

/** Return the relative file path encoded in a `file:` or `fn:` Node ID, or `null`. */
export function extractRelPathFromNodeId(nodeId: string): string | null {
  if (nodeId.startsWith("file:")) {
    const rel = nodeId.slice("file:".length);
    return rel.length > 0 ? rel : null;
  }
  if (nodeId.startsWith("fn:")) {
    const rest = nodeId.slice("fn:".length);
    const hashIdx = rest.indexOf("#");
    const rel = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest;
    return rel.length > 0 ? rel : null;
  }
  return null;
}

/** Return the owning `file:<relPath>` Node ID for a `file:` or `fn:` Node ID, or `null`. */
export function extractFileIdFromNodeId(nodeId: string): `file:${string}` | null {
  const rel = extractRelPathFromNodeId(nodeId);
  return rel ? `file:${rel}` : null;
}

/** Return the symbol suffix after `#` in a `fn:` Node ID, or `null` when absent. */
export function extractSymbolFromNodeId(nodeId: string): string | null {
  if (!nodeId.startsWith("fn:")) return null;
  const hashIdx = nodeId.indexOf("#");
  if (hashIdx < 0) return null;
  const sym = nodeId.slice(hashIdx + 1);
  return sym.length > 0 ? sym : null;
}
