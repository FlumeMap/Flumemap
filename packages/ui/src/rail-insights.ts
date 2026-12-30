import type { FileNode, FunctionNode } from "@flumemap/core/schema";
import { findFileCycles, getFileIdForNode, projectFileEdges } from "./graph-queries.js";
import type { PrototypeDataset } from "./types.js";

export type InsightSignalKind =
  | "cycle"
  | "zero_import"
  | "heavy_dependents"
  | "large_file"
  | "dynamic"
  | "unresolvable"
  | "external"
  | "missing_jsdoc";

export interface InsightItem {
  id: string;
  kind: InsightSignalKind;
  fileId: string;
  nodeId: string;
  label: string;
  metric: string;
}

export interface GraphInsights {
  cycles: InsightItem[];
  zeroImportFiles: InsightItem[];
  heavilyDependedOn: InsightItem[];
  unusuallyLargeFiles: InsightItem[];
  unresolvableRefs: InsightItem[];
  dynamicRefs: InsightItem[];
  externalRefs: InsightItem[];
  missingJsdoc: InsightItem[];
  totalCount: number;
}

const ENTRY_CONVENTION_RE =
  /(?:^|\/)(?:page|route|layout|middleware|default|forbidden|unauthorized|global-not-found|instrumentation(?:-client)?)(?:\.[^/]+)?$|(?:^|\/)(?:routes|middleware)\//i;
const TEST_FILE_RE =
  /\.(?:test|spec)\.[^/]+$|(?:^|\/)(?:__tests__|tests?)\//i;
const CONFIG_FILE_RE = /(?:^|\/)[^/]+\.config\.[^/]+$/i;

function resolveFileId(dataset: PrototypeDataset, nodeId: string): string | undefined {
  return getFileIdForNode(dataset.allNodesById, nodeId);
}

function shortPath(fileId: string): string {
  return fileId.replace(/^file:/, "");
}

export function isExcludedFromZeroImport(
  file: FileNode,
  entryLinkedFileIds: Set<string>,
): boolean {
  if (file.role === "page_route" || file.role === "api_endpoint") {
    return true;
  }
  if (entryLinkedFileIds.has(file.id)) {
    return true;
  }
  const relPath = shortPath(file.id);
  return (
    ENTRY_CONVENTION_RE.test(relPath) ||
    TEST_FILE_RE.test(relPath) ||
    CONFIG_FILE_RE.test(relPath)
  );
}

const LONG_FUNCTION_LINE_THRESHOLD = 25;

function shortFunctionLabel(fnId: string): string {
  return fnId.replace(/^fn:/, "");
}

function hasJsdocText(jsdoc: string | undefined): boolean {
  return typeof jsdoc === "string" && jsdoc.trim().length > 0;
}

/**
 * Computes graph-derived insight signals and merges FlumeMap's own static-analysis
 * `dataset.issues` signals (`dynamic`, `unresolvable`, `external`, and `cycle`):
 * 1. Import cycles
 * 2. Zero-import files (excluding framework entry points and test files)
 * 3. Heavily depended-on files (high inbound importer count)
 * 4. Unusually large files (high LOC / line count)
 * 5. Unresolved & external static-analysis signals (`dynamic`, `unresolvable`, `external`)
 * 6. Informational missing-JSDoc functions (excluded from `totalCount`)
 */
export function computeGraphInsights(dataset: PrototypeDataset): GraphInsights {
  const files = dataset.graph.nodes.filter((n): n is FileNode => n.kind === "file");
  const fileIds = files.map((f) => f.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const inboundImporters = new Map<string, Set<string>>();
  const fileAdj = new Map<string, Set<string>>();
  const entryLinkedFiles = new Set<string>();

  for (const id of fileIds) {
    inboundImporters.set(id, new Set());
    fileAdj.set(id, new Set());
  }

  for (const node of dataset.graph.nodes) {
    if (node.kind === "entry_point") {
      const fId = resolveFileId(dataset, node.id);
      if (fId) entryLinkedFiles.add(fId);
    }
  }

  const fileEdges: typeof dataset.graph.edges = [];
  const entryPointFnIds = new Set<string>();
  const crossFileCalleeFnIds = new Set<string>();
  for (const edge of dataset.graph.edges) {
    const fromNode = dataset.allNodesById[edge.from];
    const toNode = dataset.allNodesById[edge.to];
    if (edge.kind === "handles" || fromNode?.kind === "entry_point") {
      if (toNode?.kind === "function") entryPointFnIds.add(toNode.id);
      const toFile = resolveFileId(dataset, edge.to);
      if (toFile) entryLinkedFiles.add(toFile);
    } else {
      fileEdges.push(edge);
      if (edge.kind === "calls" && toNode?.kind === "function") {
        const fromFile = resolveFileId(dataset, edge.from);
        const toFile = resolveFileId(dataset, edge.to);
        if (fromFile && toFile && fromFile !== toFile) {
          crossFileCalleeFnIds.add(toNode.id);
        }
      }
    }
  }

  for (const { fromFileId: fromFile, toFileId: toFile } of projectFileEdges(
    dataset.allNodesById,
    fileEdges,
  )) {
    inboundImporters.get(toFile)?.add(fromFile);
    fileAdj.get(fromFile)?.add(toFile);
  }

  // 1. Import cycles (from file-level SCCs + issue cycle entries)
  const cycles: InsightItem[] = [];
  const seenCycleFiles = new Set<string>();

  for (const scc of findFileCycles(fileIds, fileAdj)) {
    const primaryFileId = scc[0]!;
    for (const fId of scc) seenCycleFiles.add(fId);
    cycles.push({
      id: `insight:cycle:${primaryFileId}`,
      kind: "cycle",
      fileId: primaryFileId,
      nodeId: primaryFileId,
      label: shortPath(primaryFileId),
      metric: `${scc.length} files`,
    });
  }

  for (const issue of dataset.issues) {
    if (issue.kind !== "cycle" || seenCycleFiles.has(issue.fileId)) continue;
    seenCycleFiles.add(issue.fileId);
    cycles.push({
      id: `insight:cycle:${issue.fileId}`,
      kind: "cycle",
      fileId: issue.fileId,
      nodeId: issue.nodeId,
      label: shortPath(issue.fileId),
      metric: `${issue.cyclePath.length} nodes`,
    });
  }

  // 2. Zero-import files (excluding framework entry points & tests)
  const zeroImportFiles: InsightItem[] = files
    .filter((file) => {
      const importers = inboundImporters.get(file.id)?.size ?? 0;
      return importers === 0 && !isExcludedFromZeroImport(file, entryLinkedFiles);
    })
    .map((file) => ({
      id: `insight:zero:${file.id}`,
      kind: "zero_import" as const,
      fileId: file.id,
      nodeId: file.id,
      label: shortPath(file.id),
      metric: "0 imports",
    }))
    .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));

  // 3. Heavily depended-on files (>= 3 distinct inbound importers)
  const heavilyDependedOn: InsightItem[] = files
    .map((file) => ({
      file,
      count: inboundImporters.get(file.id)?.size ?? 0,
    }))
    .filter((entry) => entry.count >= 3)
    .sort((a, b) =>
      b.count !== a.count
        ? b.count - a.count
        : a.file.id < b.file.id
          ? -1
          : a.file.id > b.file.id
            ? 1
            : 0,
    )
    .map(({ file, count }) => ({
      id: `insight:heavy:${file.id}`,
      kind: "heavy_dependents" as const,
      fileId: file.id,
      nodeId: file.id,
      label: shortPath(file.id),
      metric: `${count} importers`,
    }));

  // 4. Unusually large files (estimated LOC from child FunctionNodes)
  const fnNodesByFile = new Map<string, FunctionNode[]>();
  for (const node of dataset.graph.nodes) {
    if (node.kind === "function" && node.parentId) {
      const list = fnNodesByFile.get(node.parentId) ?? [];
      list.push(node);
      fnNodesByFile.set(node.parentId, list);
    }
  }

  const fileLocs = files.map((file) => {
    const fns = fnNodesByFile.get(file.id) ?? [];
    let maxEnd = 0;
    let sumLoc = 0;
    for (const fn of fns) {
      if (fn.endLine && fn.endLine > maxEnd) maxEnd = fn.endLine;
      if (fn.startLine && fn.endLine) sumLoc += fn.endLine - fn.startLine + 1;
    }
    return { file, loc: maxEnd > 0 ? maxEnd : sumLoc };
  });

  const nonZeroLocs = fileLocs
    .map((x) => x.loc)
    .filter((l) => l > 0)
    .sort((a, b) => a - b);
  const maxLoc = nonZeroLocs[nonZeroLocs.length - 1] ?? 0;
  const medianLoc =
    nonZeroLocs.length > 0 ? nonZeroLocs[Math.floor(nonZeroLocs.length / 2)]! : 0;
  const largeThreshold =
    maxLoc >= 300
      ? 300
      : nonZeroLocs.length >= 4
        ? Math.max(50, Math.ceil(medianLoc * 1.5))
        : 300;

  const unusuallyLargeFiles: InsightItem[] = fileLocs
    .filter((x) => x.loc >= largeThreshold)
    .sort((a, b) =>
      b.loc !== a.loc
        ? b.loc - a.loc
        : a.file.id < b.file.id
          ? -1
          : a.file.id > b.file.id
            ? 1
            : 0,
    )
    .map(({ file, loc }) => ({
      id: `insight:large:${file.id}`,
      kind: "large_file" as const,
      fileId: file.id,
      nodeId: file.id,
      label: shortPath(file.id),
      metric: `${loc}L`,
    }));

  // 5. FlumeMap static-analysis signals separated into 3 tiers and grouped per file;
  // external boundaries are excluded from the warning/insight totalCount.
  type GroupedBucket = Map<string, { fileId: string; nodeId: string; count: number }>;
  const buckets: Record<"unresolvable" | "dynamic" | "external", GroupedBucket> = {
    unresolvable: new Map(),
    dynamic: new Map(),
    external: new Map(),
  };
  const seenUnresolvedKeys = new Set<string>();

  for (const issue of dataset.issues) {
    if (issue.kind !== "unresolved") continue;
    const reason = issue.ref.reason;
    const dedupeKey = `${reason}:${issue.nodeId}:${issue.ref.line ?? 0}`;
    if (seenUnresolvedKeys.has(dedupeKey)) continue;
    seenUnresolvedKeys.add(dedupeKey);

    const bucket = buckets[reason];
    const existing = bucket.get(issue.fileId);
    if (existing) {
      existing.count += 1;
    } else {
      bucket.set(issue.fileId, {
        fileId: issue.fileId,
        nodeId: issue.nodeId,
        count: 1,
      });
    }
  }

  const toGroupedItems = (
    reason: "unresolvable" | "dynamic" | "external",
  ): InsightItem[] =>
    [...buckets[reason].values()]
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        const aLabel = shortPath(a.fileId);
        const bLabel = shortPath(b.fileId);
        return aLabel < bLabel ? -1 : aLabel > bLabel ? 1 : 0;
      })
      .map(({ fileId, nodeId, count }) => ({
        id: `insight:${reason}:${fileId}`,
        kind: reason,
        fileId,
        nodeId,
        label: shortPath(fileId),
        metric: `${count}`,
      }));

  const unresolvableRefs = toGroupedItems("unresolvable");
  const dynamicRefs = toGroupedItems("dynamic");
  const externalRefs = toGroupedItems("external");

  // 6. Informational missing-JSDoc signal (excluded from totalCount):
  // flag only exported, entry-point, or >= 25-line functions so short private helpers stay quiet.
  const missingJsdoc: InsightItem[] = [];
  for (const node of dataset.graph.nodes) {
    if (node.kind !== "function") continue;
    if (hasJsdocText(node.jsdoc) || hasJsdocText(dataset.functionMeta[node.id]?.jsdoc)) {
      continue;
    }
    const lineCount =
      node.startLine && node.endLine && node.endLine >= node.startLine
        ? node.endLine - node.startLine + 1
        : 0;
    const isEntryPoint = entryPointFnIds.has(node.id);
    // Fall back to cross-file callers only for older/fixture graphs that omit `exported`.
    const isExported =
      node.exported === true ||
      (node.exported === undefined && crossFileCalleeFnIds.has(node.id));
    if (!isExported && !isEntryPoint && lineCount < LONG_FUNCTION_LINE_THRESHOLD) {
      continue;
    }
    const fileId = node.parentId ?? resolveFileId(dataset, node.id) ?? "";
    const metric = isEntryPoint ? "entry" : isExported ? "export" : `${lineCount}L`;
    missingJsdoc.push({
      id: `insight:missing_jsdoc:${node.id}`,
      kind: "missing_jsdoc",
      fileId,
      nodeId: node.id,
      label: shortFunctionLabel(node.id),
      metric,
    });
  }
  missingJsdoc.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));

  return {
    cycles,
    zeroImportFiles,
    heavilyDependedOn,
    unusuallyLargeFiles,
    unresolvableRefs,
    dynamicRefs,
    externalRefs,
    missingJsdoc,
    totalCount:
      cycles.length +
      zeroImportFiles.length +
      heavilyDependedOn.length +
      unusuallyLargeFiles.length +
      unresolvableRefs.length +
      dynamicRefs.length,
  };
}
