import type { FocusEntry, FocusTone } from "@flumemap/core";
import { extractFileIdFromNodeId } from "@flumemap/core/schema";
import { DEFAULT_UI_FOCUS_TONE } from "./focus-transport.js";
import type { PrototypeDataset } from "./types.js";

/** Maps each targeted Node ID in an active Focus entry to its resolved semantic tone. */
export function buildActiveFocusToneMap(
  activeFocus: FocusEntry | null | undefined,
): Map<string, FocusTone> {
  const tones = new Map<string, FocusTone>();
  if (!activeFocus) return tones;
  for (const item of activeFocus.items) {
    tones.set(item.id, item.tone ?? DEFAULT_UI_FOCUS_TONE);
  }
  return tones;
}

export interface FocusNodeTargets {
  hasActiveFocus: boolean;
  /** Module IDs directly targeted by Focus (receive a Module-border highlight). */
  focusedModuleIds: Set<string>;
  /** Module IDs that stay undimmed because they are targeted or contain a targeted File/Function. */
  undimmedModuleIds: Set<string>;
  /** File IDs that stay undimmed because they are targeted or contain a targeted Function. */
  undimmedFileIds: Set<string>;
  /** Per-module map of targeted File IDs to their Focus tone (row-level highlight only). */
  fileTonesByModule: Map<string, Record<string, FocusTone>>;
  /** Per-file map of targeted Function IDs to their Focus tone (row-level highlight only). */
  functionTonesByFile: Map<string, Record<string, FocusTone>>;
}

/**
 * Classifies active Focus targets so File/Function Focus highlights only its row
 * while keeping ancestor containers undimmed, and Module Focus highlights its border.
 */
export function computeFocusNodeTargets(
  focusTones: ReadonlyMap<string, FocusTone>,
  dataset: PrototypeDataset,
): FocusNodeTargets {
  const focusedModuleIds = new Set<string>();
  const undimmedModuleIds = new Set<string>();
  const undimmedFileIds = new Set<string>();
  const fileTonesByModule = new Map<string, Record<string, FocusTone>>();
  const functionTonesByFile = new Map<string, Record<string, FocusTone>>();

  for (const [id, tone] of focusTones) {
    const node = dataset.allNodesById[id];
    if (node?.kind === "module" || id.startsWith("module:")) {
      focusedModuleIds.add(id);
      undimmedModuleIds.add(id);
      continue;
    }

    if (node?.kind === "file" || id.startsWith("file:")) {
      undimmedFileIds.add(id);
      const moduleId = node?.kind === "file" ? node.parentId : undefined;
      if (moduleId) {
        undimmedModuleIds.add(moduleId);
        let map = fileTonesByModule.get(moduleId);
        if (!map) {
          map = {};
          fileTonesByModule.set(moduleId, map);
        }
        map[id] = tone;
      }
      continue;
    }

    if (node?.kind === "function" || id.startsWith("fn:")) {
      const fileId =
        node?.kind === "function" ? node.parentId : extractFileIdFromNodeId(id);
      if (fileId) {
        undimmedFileIds.add(fileId);
        let fnMap = functionTonesByFile.get(fileId);
        if (!fnMap) {
          fnMap = {};
          functionTonesByFile.set(fileId, fnMap);
        }
        fnMap[id] = tone;
        const fileNode = dataset.allNodesById[fileId];
        if (fileNode?.kind === "file" && fileNode.parentId) {
          undimmedModuleIds.add(fileNode.parentId);
        }
      }
      continue;
    }

    if (node?.kind === "entry_point" || id.startsWith("entry:")) {
      const fileId = node?.kind === "entry_point" ? node.parentId : undefined;
      if (fileId) {
        undimmedFileIds.add(fileId);
        const fileNode = dataset.allNodesById[fileId];
        if (fileNode?.kind === "file" && fileNode.parentId) {
          undimmedModuleIds.add(fileNode.parentId);
        }
      }
    }
  }

  return {
    hasActiveFocus: focusTones.size > 0,
    focusedModuleIds,
    undimmedModuleIds,
    undimmedFileIds,
    fileTonesByModule,
    functionTonesByFile,
  };
}

export function shallowToneRecordEqual(
  a: Record<string, FocusTone> | undefined,
  b: Record<string, FocusTone> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => a[k] === b[k]);
}

export type FocusEscAction =
  | "palette"
  | "contextMenu"
  | "temporaryLens"
  | "focus"
  | "none";

/**
 * Determines what `Esc` should dismiss first: modals/menus, then temporary
 * hover/click lens, and only then persistent Focus.
 */
export function resolveFocusEscAction(state: {
  paletteOpen: boolean;
  hasContextMenu: boolean;
  hasTemporaryLens: boolean;
  hasActiveFocus: boolean;
}): FocusEscAction {
  if (state.paletteOpen) return "palette";
  if (state.hasContextMenu) return "contextMenu";
  if (state.hasTemporaryLens) return "temporaryLens";
  if (state.hasActiveFocus) return "focus";
  return "none";
}
