import type { FileNode } from "@traceflow/core/schema";
import { computeBlastRadius, getFileIdForNode } from "./graph-queries.js";
import type { PrototypeDataset } from "./types.js";

export type RailTaxonomyMode = "role" | "extension";

export interface RailCategoryDef {
  id: string;
  label: string;
  dotClass: string;
}

export interface RailCategoryCount extends RailCategoryDef {
  count: number;
  matchingCount: number | null;
}

/**
 * Fixed display order for post-adapter framework roles.
 * Unrecognized or "unknown" file roles map to "unclassified".
 */
export const FRAMEWORK_ROLE_TAXONOMY: readonly RailCategoryDef[] = [
  { id: "page_route", label: "page_route", dotClass: "bg-emerald-400" },
  { id: "api_endpoint", label: "api_endpoint", dotClass: "bg-emerald-400" },
  { id: "component", label: "component", dotClass: "bg-sky-400" },
  { id: "service", label: "service", dotClass: "bg-sky-400" },
  { id: "repository", label: "repository", dotClass: "bg-amber-400" },
  { id: "model", label: "model", dotClass: "bg-amber-400" },
  { id: "utility", label: "utility", dotClass: "bg-zinc-400" },
  { id: "config", label: "config", dotClass: "bg-rose-400" },
  { id: "unclassified", label: "Unclassified", dotClass: "bg-zinc-500" },
] as const;

/**
 * Pre-adapter extension fallback categories (no leading dot on "none").
 */
export const EXTENSION_TAXONOMY: readonly RailCategoryDef[] = [
  { id: "ts", label: "ts", dotClass: "bg-sky-400" },
  { id: "tsx", label: "tsx", dotClass: "bg-emerald-400" },
  { id: "js", label: "js", dotClass: "bg-amber-400" },
  { id: "none", label: "none", dotClass: "bg-zinc-500" },
] as const;

const KNOWN_ROLE_IDS = new Set(
  FRAMEWORK_ROLE_TAXONOMY.map((c) => c.id).filter((id) => id !== "unclassified"),
);

export const EXT_FILTER_PREFIX = "ext:";

const ROLE_BADGE_COLORS: Record<string, string> = {
  api_endpoint: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  service: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  repository: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  utility: "bg-zinc-500/20 text-zinc-300 border-zinc-500/30",
  config: "bg-rose-500/15 text-rose-300 border-rose-500/30",
};

const ROLE_DOT_COLORS: Record<string, string> = Object.fromEntries(
  FRAMEWORK_ROLE_TAXONOMY.map((c) => [c.id, c.dotClass]),
);

/** Returns the Tailwind dot background class for a File Role. */
export function roleDotClass(role: string): string {
  return ROLE_DOT_COLORS[role] ?? "bg-zinc-500";
}

export function roleBadgeClass(role: string): string {
  return (
    ROLE_BADGE_COLORS[role] ?? "bg-zinc-700/40 text-zinc-300 border-zinc-600/50"
  );
}

export function getDefaultTaxonomyMode(dataset: PrototypeDataset): RailTaxonomyMode {
  return (dataset.graph.metadata.frameworks?.length ?? 0) > 0 ? "role" : "extension";
}

export function getFileRoleCategory(file: FileNode): string {
  return KNOWN_ROLE_IDS.has(file.role) ? file.role : "unclassified";
}

export function getFileExtensionCategory(file: FileNode): "ts" | "tsx" | "js" | "none" {
  const path = file.id.replace(/^file:/, "");
  const base = path.split("/").pop() ?? path;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0) return "none";

  const ext = base.slice(dotIdx + 1).toLowerCase();
  if (ext === "ts") return "ts";
  if (ext === "tsx") return "tsx";
  if (ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs") return "js";
  return "none";
}

export function toRailFilterValue(mode: RailTaxonomyMode, categoryId: string): string {
  return mode === "extension" ? `${EXT_FILTER_PREFIX}${categoryId}` : categoryId;
}

export function matchesRailFilter(file: FileNode, activeFilter: string | null): boolean {
  if (!activeFilter) return true;
  if (activeFilter.startsWith(EXT_FILTER_PREFIX)) {
    const ext = activeFilter.slice(EXT_FILTER_PREFIX.length);
    return getFileExtensionCategory(file) === ext;
  }
  return getFileRoleCategory(file) === activeFilter;
}

/**
 * Resolves the set of file IDs related to the currently selected node
 * (the node's own file/module files plus upstream/downstream blast radius files).
 */
export function getSelectedScopeFileIds(
  dataset: PrototypeDataset,
  selectedNodeId: string | null,
): Set<string> | null {
  if (!selectedNodeId) return null;
  const node = dataset.allNodesById[selectedNodeId];
  const fallbackFileId = node
    ? undefined
    : getFileIdForNode(dataset.allNodesById, selectedNodeId);
  if (!node && !fallbackFileId) return null;

  const scope = new Set<string>();
  const addNodeFile = (nodeId: string) => {
    const fileId = getFileIdForNode(dataset.allNodesById, nodeId);
    if (fileId) scope.add(fileId);
  };

  if (node?.kind === "module") {
    for (const n of dataset.graph.nodes) {
      if (n.kind === "file" && n.parentId === node.id) {
        scope.add(n.id);
      }
    }
  } else if (fallbackFileId) {
    scope.add(fallbackFileId);
  } else if (node) {
    addNodeFile(node.id);
  }

  const { upstream, downstream } = computeBlastRadius(dataset, selectedNodeId);
  for (const id of upstream) addNodeFile(id);
  for (const id of downstream) addNodeFile(id);

  return scope;
}

/**
 * Computes fixed-order category counts directly from `dataset.graph.nodes` (`file` nodes).
 */
export function computeRailCategories(
  dataset: PrototypeDataset,
  mode: RailTaxonomyMode,
  scopeFileIds?: Set<string> | null,
): RailCategoryCount[] {
  const files = dataset.graph.nodes.filter((n): n is FileNode => n.kind === "file");
  const defs = mode === "role" ? FRAMEWORK_ROLE_TAXONOMY : EXTENSION_TAXONOMY;
  const totals = new Map<string, number>();
  const matching = new Map<string, number>();

  for (const def of defs) {
    totals.set(def.id, 0);
    matching.set(def.id, 0);
  }

  for (const file of files) {
    const catId =
      mode === "role" ? getFileRoleCategory(file) : getFileExtensionCategory(file);
    totals.set(catId, (totals.get(catId) ?? 0) + 1);
    if (scopeFileIds?.has(file.id)) {
      matching.set(catId, (matching.get(catId) ?? 0) + 1);
    }
  }

  return defs
    .map((def) => ({
      ...def,
      count: totals.get(def.id) ?? 0,
      matchingCount: scopeFileIds ? (matching.get(def.id) ?? 0) : null,
    }))
    .filter((cat) => cat.count > 0);
}
