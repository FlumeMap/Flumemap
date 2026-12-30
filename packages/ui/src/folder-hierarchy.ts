import type { FolderNestingDepth, ModuleSummary } from "./types.js";

/** A quiet compound container frame representing a collapsed folder path. */
export interface FolderFrame {
  id: string;
  dirPath: string;
  label: string;
  parentFrameId: string | null;
  depth: number;
  collapsedChain: boolean;
  fileCount: number;
  directFileCount: number;
  groupCount: number;
}

/** Result of grouping leaf modules into nested compound folder frames. */
export interface FolderHierarchyResult {
  frames: FolderFrame[];
  modules: ModuleSummary[];
  /** Maps each module ID to its enclosing frame ID, or `null` when top-level. */
  moduleParentFrameId: Record<string, string | null>;
}

interface RawFolderNode {
  segment: string;
  dirPath: string;
  directModule: ModuleSummary | null;
  children: Map<string, RawFolderNode>;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function getDirPath(moduleId: string): string {
  const raw = moduleId.startsWith("module:") ? moduleId.slice("module:".length) : moduleId;
  const normalized = raw.replace(/^\/+|\/+$/g, "");
  return normalized || ".";
}

function relativeLabel(dirPath: string, parentDirPath: string | null): string {
  if (dirPath === ".") return "root";
  if (!parentDirPath || parentDirPath === ".") return dirPath;
  const prefix = `${parentDirPath}/`;
  return dirPath.startsWith(prefix) ? dirPath.slice(prefix.length) : dirPath;
}

function countSubtreeFiles(node: RawFolderNode): number {
  let total = node.directModule?.files.length ?? 0;
  for (const child of node.children.values()) {
    total += countSubtreeFiles(child);
  }
  return total;
}

function collectSubtreeModules(node: RawFolderNode, out: ModuleSummary[]): void {
  if (node.directModule) {
    out.push(node.directModule);
  }
  const keys = Array.from(node.children.keys()).sort(compareAscii);
  for (const key of keys) {
    collectSubtreeModules(node.children.get(key)!, out);
  }
}

/**
 * Builds nested compound folder frames from leaf `ModuleSummary` cards.
 * - Never wraps the repo root (`.`) in a frame.
 * - Collapses single-child intermediate folder chains (e.g., `packages/core/src`).
 * - Groups mixed-folder direct files into one Option A leaf card with empty title.
 * - Caps frame depth to `nestingDepth` (`"flat"`, `1..5`, or `"all"`).
 */
export function buildFolderHierarchy(
  modules: ModuleSummary[],
  nestingDepth: FolderNestingDepth,
): FolderHierarchyResult {
  if (modules.length === 0 || nestingDepth === "flat") {
    const moduleParentFrameId: Record<string, string | null> = {};
    for (const mod of modules) {
      moduleParentFrameId[mod.node.id] = null;
    }
    return { frames: [], modules, moduleParentFrameId };
  }

  const maxDepth = nestingDepth === "all" ? Number.POSITIVE_INFINITY : nestingDepth;

  const root: RawFolderNode = {
    segment: ".",
    dirPath: ".",
    directModule: null,
    children: new Map(),
  };

  for (const mod of modules) {
    const dirPath = getDirPath(mod.node.id);
    if (dirPath === ".") {
      root.directModule = mod;
      continue;
    }
    const segments = dirPath.split("/");
    let cursor = root;
    let runningPath = "";
    for (const seg of segments) {
      runningPath = runningPath ? `${runningPath}/${seg}` : seg;
      let next = cursor.children.get(seg);
      if (!next) {
        next = {
          segment: seg,
          dirPath: runningPath,
          directModule: null,
          children: new Map(),
        };
        cursor.children.set(seg, next);
      }
      cursor = next;
    }
    cursor.directModule = mod;
  }

  const frames: FolderFrame[] = [];
  const emittedModules: ModuleSummary[] = [];
  const moduleParentFrameId: Record<string, string | null> = {};

  function emitModule(
    mod: ModuleSummary,
    parentFrameId: string | null,
    parentDirPath: string | null,
    isDirectFilesGroup = false,
  ): void {
    const nextLabel = isDirectFilesGroup
      ? ""
      : relativeLabel(getDirPath(mod.node.id), parentDirPath);
    const updated: ModuleSummary =
      mod.label === nextLabel && Boolean(mod.isDirectFilesGroup) === isDirectFilesGroup
        ? mod
        : isDirectFilesGroup
          ? { ...mod, label: "", isDirectFilesGroup: true }
          : { ...mod, label: nextLabel };
    emittedModules.push(updated);
    moduleParentFrameId[updated.node.id] = parentFrameId;
  }

  function emitSubtree(
    node: RawFolderNode,
    parentFrameId: string | null,
    parentDirPath: string | null,
    nextDepth: number,
  ): void {
    let current = node;
    let collapsedSegments = 1;
    while (!current.directModule && current.children.size === 1) {
      const onlyChild = current.children.values().next().value!;
      current = onlyChild;
      collapsedSegments += 1;
    }

    // Never wrap a single leaf module in a redundant outer frame.
    if (current.children.size === 0) {
      if (current.directModule) {
        emitModule(current.directModule, parentFrameId, parentDirPath, false);
      }
      return;
    }

    if (nextDepth > maxDepth) {
      const descendants: ModuleSummary[] = [];
      collectSubtreeModules(current, descendants);
      for (const mod of descendants) {
        emitModule(mod, parentFrameId, parentDirPath, false);
      }
      return;
    }

    const frameId = `frame:${current.dirPath}`;
    frames.push({
      id: frameId,
      dirPath: current.dirPath,
      label: relativeLabel(current.dirPath, parentDirPath),
      parentFrameId,
      depth: nextDepth,
      collapsedChain: collapsedSegments > 1,
      fileCount: countSubtreeFiles(current),
      directFileCount: current.directModule?.files.length ?? 0,
      groupCount: current.children.size,
    });

    // Option A: mixed-folder direct files become one leaf card with empty title.
    if (current.directModule) {
      emitModule(current.directModule, frameId, current.dirPath, true);
    }

    const childKeys = Array.from(current.children.keys()).sort(compareAscii);
    for (const key of childKeys) {
      emitSubtree(current.children.get(key)!, frameId, current.dirPath, nextDepth + 1);
    }
  }

  if (root.directModule) {
    emitModule(root.directModule, null, null, false);
  }
  const topKeys = Array.from(root.children.keys()).sort(compareAscii);
  for (const key of topKeys) {
    emitSubtree(root.children.get(key)!, null, null, 1);
  }

  return { frames, modules: emittedModules, moduleParentFrameId };
}
