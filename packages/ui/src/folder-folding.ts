import type { Edge, EntryPointNode, FileNode } from "@flumemap/core/schema";
import type { ModuleSummary, PrototypeDataset } from "./types.js";

export {
  buildFolderHierarchy,
  type FolderFrame,
  type FolderHierarchyResult,
} from "./folder-hierarchy.js";

export interface ModuleEdgeSummary {
  fromModule: string;
  toModule: string;
  edgeCount: number;
  kinds: Edge["kind"][];
}

export interface FoldModulesResult {
  modules: ModuleSummary[];
  moduleEdges: ModuleEdgeSummary[];
  /** Maps each original module ID to its folded module ID. */
  moduleIdMap: Record<string, string>;
}

interface TreeDirNode {
  dirPath: string;
  parentDirPath: string | null;
  depth: number;
  originalModule?: ModuleSummary;
  sourceModuleIds: string[];
  files: FileNode[];
  entryPoints: EntryPointNode[];
  hubs: ModuleSummary["hubs"];
  unresolvedCount: number;
  cycleCount: number;
}

function getDirPath(moduleId: string): string {
  const raw = moduleId.startsWith("module:") ? moduleId.slice("module:".length) : moduleId;
  const normalized = raw.replace(/^\/+|\/+$/g, "");
  return normalized || ".";
}

function getParentDirPath(dirPath: string): string | null {
  if (dirPath === "." || dirPath === "") return null;
  const idx = dirPath.lastIndexOf("/");
  return idx === -1 ? "." : dirPath.slice(0, idx);
}

function getDepth(dirPath: string): number {
  if (dirPath === "." || dirPath === "") return 0;
  return dirPath.split("/").length;
}

function toModuleId(dirPath: string): string {
  return dirPath === "." ? "module:." : `module:${dirPath}`;
}

function createEmptyDirNode(dirPath: string): TreeDirNode {
  return {
    dirPath,
    parentDirPath: getParentDirPath(dirPath),
    depth: getDepth(dirPath),
    sourceModuleIds: [],
    files: [],
    entryPoints: [],
    hubs: [],
    unresolvedCount: 0,
    cycleCount: 0,
  };
}

function isLeafDir(dirPath: string, activeNodes: Map<string, TreeDirNode>): boolean {
  if (dirPath === ".") return activeNodes.size <= 1;
  const prefix = `${dirPath}/`;
  for (const otherPath of activeNodes.keys()) {
    if (otherPath !== dirPath && otherPath.startsWith(prefix)) {
      return false;
    }
  }
  return true;
}

function mergeDirIntoParent(
  activeNodes: Map<string, TreeDirNode>,
  dirPath: string,
): boolean {
  const node = activeNodes.get(dirPath);
  if (!node || node.parentDirPath === null) return false;

  const parentPath = node.parentDirPath;
  let parent = activeNodes.get(parentPath);
  if (!parent) {
    parent = createEmptyDirNode(parentPath);
    activeNodes.set(parentPath, parent);
  }

  const seenFiles = new Set(parent.files.map((f) => f.id));
  for (const file of node.files) {
    if (!seenFiles.has(file.id)) {
      seenFiles.add(file.id);
      parent.files.push(file);
    }
  }

  const seenEntries = new Set(parent.entryPoints.map((ep) => ep.id));
  for (const ep of node.entryPoints) {
    if (!seenEntries.has(ep.id)) {
      seenEntries.add(ep.id);
      parent.entryPoints.push(ep);
    }
  }

  const seenHubs = new Set(parent.hubs.map((h) => h.fileId));
  for (const hub of node.hubs) {
    if (!seenHubs.has(hub.fileId)) {
      seenHubs.add(hub.fileId);
      parent.hubs.push(hub);
    }
  }

  parent.sourceModuleIds.push(...node.sourceModuleIds);
  parent.unresolvedCount += node.unresolvedCount;
  parent.cycleCount += node.cycleCount;

  activeNodes.delete(dirPath);
  return true;
}

function toModuleSummary(node: TreeDirNode): ModuleSummary {
  const isUnchangedOriginal =
    node.originalModule !== undefined &&
    node.sourceModuleIds.length === 1 &&
    node.sourceModuleIds[0] === node.originalModule.node.id;

  if (isUnchangedOriginal && node.originalModule) {
    return node.originalModule;
  }

  const roleCounts: Record<string, number> = {};
  for (const file of node.files) {
    roleCounts[file.role] = (roleCounts[file.role] ?? 0) + 1;
  }

  const hubs = [...node.hubs].sort((a, b) => b.edgeCount - a.edgeCount);
  const moduleId = node.originalModule?.node.id ?? toModuleId(node.dirPath);

  return {
    node: {
      id: moduleId,
      kind: "module",
      parentId: node.originalModule?.node.parentId,
    },
    label: node.originalModule?.label ?? (node.dirPath === "." ? "root" : node.dirPath),
    description: node.originalModule?.description ?? "",
    files: node.files,
    entryPoints: node.entryPoints,
    roleCounts,
    hubs,
    unresolvedCount: node.unresolvedCount,
    cycleCount: node.cycleCount,
  };
}

/**
 * Assigns each visible module the shortest trailing path suffix that is unique
 * among all modules in the list. Root (`.`) always keeps `"root"`.
 */
export function assignShortestUniqueLabels(modules: ModuleSummary[]): ModuleSummary[] {
  if (modules.length === 0) return [];

  interface LabelState {
    isRoot: boolean;
    segments: string[];
    depth: number;
    label: string;
  }

  const states: LabelState[] = modules.map((mod) => {
    const dirPath = getDirPath(mod.node.id);
    if (dirPath === ".") {
      return { isRoot: true, segments: ["root"], depth: 1, label: "root" };
    }
    const segments = dirPath.split("/");
    return {
      isRoot: false,
      segments,
      depth: 1,
      label: segments[segments.length - 1] ?? dirPath,
    };
  });

  // Expand colliding suffixes by one parent segment per round until unique or full path reached.
  let expanded = true;
  while (expanded) {
    expanded = false;
    const counts = new Map<string, number>();
    for (const state of states) {
      counts.set(state.label, (counts.get(state.label) ?? 0) + 1);
    }

    for (const state of states) {
      if (state.isRoot) continue;
      if ((counts.get(state.label) ?? 0) > 1 && state.depth < state.segments.length) {
        state.depth += 1;
        state.label = state.segments.slice(-state.depth).join("/");
        expanded = true;
      }
    }
  }

  return modules.map((mod, idx) => {
    const nextLabel = states[idx]!.label;
    return mod.label === nextLabel ? mod : { ...mod, label: nextLabel };
  });
}

/**
 * Folds a directory-tree of modules bottom-up:
 * 1. Working from deepest directory upward, merges any directory with `< 2` files into its parent.
 * 2. If folded node count is still `>= targetMaxNodes`, merges smallest leaf directories upward
 *    until total folded nodes `< targetMaxNodes`.
 * 3. Recomputes module-to-module edges between the resulting folded modules.
 * 4. Assigns shortest unique trailing path labels to the resulting modules.
 */
export function foldModules(
  modules: ModuleSummary[],
  moduleEdges: ModuleEdgeSummary[],
  targetMaxNodes = 30,
): FoldModulesResult {
  if (modules.length === 0) {
    return { modules: [], moduleEdges: [], moduleIdMap: {} };
  }

  const activeNodes = new Map<string, TreeDirNode>();

  for (const mod of modules) {
    const dirPath = getDirPath(mod.node.id);
    const existing = activeNodes.get(dirPath);
    if (existing) {
      existing.sourceModuleIds.push(mod.node.id);
      existing.files.push(...mod.files);
      existing.entryPoints.push(...mod.entryPoints);
      existing.hubs.push(...mod.hubs);
      existing.unresolvedCount += mod.unresolvedCount;
      existing.cycleCount += mod.cycleCount;
    } else {
      activeNodes.set(dirPath, {
        dirPath,
        parentDirPath: getParentDirPath(dirPath),
        depth: getDepth(dirPath),
        originalModule: mod,
        sourceModuleIds: [mod.node.id],
        files: [...mod.files],
        entryPoints: [...mod.entryPoints],
        hubs: [...mod.hubs],
        unresolvedCount: mod.unresolvedCount,
        cycleCount: mod.cycleCount,
      });
    }
  }

  // Pass 1: Bottom-up merge of directories with fewer than 2 files.
  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    const candidates = Array.from(activeNodes.values())
      .filter((n) => n.files.length < 2 && n.parentDirPath !== null)
      .sort((a, b) => (b.depth !== a.depth ? b.depth - a.depth : a.dirPath.localeCompare(b.dirPath)));

    for (const candidate of candidates) {
      if (!activeNodes.has(candidate.dirPath)) continue;
      if (candidate.files.length < 2 && mergeDirIntoParent(activeNodes, candidate.dirPath)) {
        mergedAny = true;
      }
    }
  }

  // Pass 2: If still >= targetMaxNodes, merge smallest leaf directories upward until < targetMaxNodes.
  while (activeNodes.size >= targetMaxNodes) {
    const leaves = Array.from(activeNodes.values())
      .filter((n) => n.parentDirPath !== null && isLeafDir(n.dirPath, activeNodes))
      .sort((a, b) => {
        if (a.files.length !== b.files.length) return a.files.length - b.files.length;
        if (b.depth !== a.depth) return b.depth - a.depth;
        return a.dirPath.localeCompare(b.dirPath);
      });

    const smallest = leaves[0];
    if (!smallest || !mergeDirIntoParent(activeNodes, smallest.dirPath)) {
      break;
    }
  }

  const foldedModules: ModuleSummary[] = [];
  const moduleIdMap: Record<string, string> = {};

  const sortedNodes = Array.from(activeNodes.values()).sort((a, b) =>
    a.dirPath.localeCompare(b.dirPath),
  );
  for (const node of sortedNodes) {
    const summary = toModuleSummary(node);
    foldedModules.push(summary);
    for (const origId of node.sourceModuleIds) {
      moduleIdMap[origId] = summary.node.id;
    }
  }

  // Recompute folded module-to-module edges.
  const edgeMap = new Map<
    string,
    { fromModule: string; toModule: string; edgeCount: number; kinds: Set<Edge["kind"]> }
  >();
  for (const edge of moduleEdges) {
    const fromModule = moduleIdMap[edge.fromModule] ?? edge.fromModule;
    const toModule = moduleIdMap[edge.toModule] ?? edge.toModule;
    if (fromModule === toModule) continue;

    const key = `${fromModule}->${toModule}`;
    const existing = edgeMap.get(key);
    if (existing) {
      existing.edgeCount += edge.edgeCount;
      for (const kind of edge.kinds) existing.kinds.add(kind);
    } else {
      edgeMap.set(key, {
        fromModule,
        toModule,
        edgeCount: edge.edgeCount,
        kinds: new Set(edge.kinds),
      });
    }
  }

  const foldedEdges: ModuleEdgeSummary[] = Array.from(edgeMap.values()).map((e) => ({
    fromModule: e.fromModule,
    toModule: e.toModule,
    edgeCount: e.edgeCount,
    kinds: Array.from(e.kinds),
  }));

  return {
    modules: assignShortestUniqueLabels(foldedModules),
    moduleEdges: foldedEdges,
    moduleIdMap,
  };
}

/**
 * Applies `foldModules` to a `PrototypeDataset` without mutating the input,
 * registering synthesized folded modules in `allNodesById` and updating each
 * folded file's `parentId` to its folded module ID.
 */
export function applyFolderFolding(
  dataset: PrototypeDataset,
  targetMaxNodes?: number,
): PrototypeDataset {
  const folded = foldModules(dataset.modules, dataset.moduleEdges, targetMaxNodes);
  const allNodesById: PrototypeDataset["allNodesById"] = { ...dataset.allNodesById };

  const modules = folded.modules.map((mod) => {
    allNodesById[mod.node.id] = mod.node;
    const files = mod.files.map((file) => {
      const updatedFile: FileNode =
        file.parentId === mod.node.id ? file : { ...file, parentId: mod.node.id };
      allNodesById[updatedFile.id] = updatedFile;
      return updatedFile;
    });
    return {
      ...mod,
      files,
    };
  });

  return {
    ...dataset,
    modules,
    moduleEdges: folded.moduleEdges,
    allNodesById,
  };
}

/**
 * Computes module card height:
 * - Folded cards include exact space for `+N more files` and a subtle inbound fan-in bonus (capped at 16px).
 * - Expanded panels fit up to 10 discrete 28px rows + header + top/bottom indicator bars (`220..420`).
 */
export function computeFoldedModuleHeight(
  fileCount: number,
  inboundCount: number,
  isExpanded: boolean,
): number {
  if (isExpanded) {
    const visibleRows = Math.min(Math.max(0, fileCount), 10);
    const indicatorSpace = fileCount > 10 ? 52 : 0;
    return Math.min(Math.max(visibleRows * 28 + 88 + indicatorSpace, 220), 420);
  }
  const visibleRows = Math.min(Math.max(0, fileCount), 6);
  const moreRow = fileCount > 6 ? 26 : 0;
  const fanInBonus = Math.min(Math.max(0, inboundCount) * 2, 16);
  return 76 + visibleRows * 26 + moreRow + fanInBonus;
}

/**
 * Compact height for merged direct-files cards pinned flush at the top of a folder frame.
 * Omits the two-row header overhead and fan-in padding so no empty black band sits after the last file.
 */
export function computeMergedDirectHeaderHeight(
  fileCount: number,
  isExpanded: boolean,
): number {
  if (isExpanded) {
    const visibleRows = Math.min(Math.max(0, fileCount), 10);
    const indicatorSpace = fileCount > 10 ? 44 : 0;
    return Math.min(Math.max(visibleRows * 28 + 42 + indicatorSpace, 120), 380);
  }
  const visibleRows = Math.min(Math.max(0, fileCount), 6);
  const moreRow = fileCount > 6 ? 24 : 0;
  return 38 + visibleRows * 26 + moreRow;
}
