import { DEFAULT_CANVAS_SETTINGS, type CanvasSettings, type FolderNestingDepth } from "./types.js";

const FOLDER_NESTING_DEPTH_STORAGE_KEY = "flumemap.canvas.folderNestingDepth";

function parseFolderNestingDepth(raw: string | null): FolderNestingDepth | null {
  if (raw === "flat" || raw === "all") return raw;
  const n = Number(raw);
  if (n === 1 || n === 2 || n === 3 || n === 4 || n === 5) return n;
  return null;
}

/** Loads persisted canvas settings from `localStorage`, defaulting safely when unavailable. */
export function loadCanvasSettings(): CanvasSettings {
  try {
    const parsed = parseFolderNestingDepth(
      window.localStorage.getItem(FOLDER_NESTING_DEPTH_STORAGE_KEY),
    );
    if (parsed !== null) {
      return { ...DEFAULT_CANVAS_SETTINGS, folderNestingDepth: parsed };
    }
  } catch {
    // Ignore storage errors (e.g., private browsing or disabled storage).
  }
  return DEFAULT_CANVAS_SETTINGS;
}

/** Persists changed canvas settings fields that survive reloads. */
export function persistCanvasSettingsPatch(patch: Partial<CanvasSettings>): void {
  if (patch.folderNestingDepth === undefined) return;
  try {
    window.localStorage.setItem(
      FOLDER_NESTING_DEPTH_STORAGE_KEY,
      String(patch.folderNestingDepth),
    );
  } catch {
    // Ignore storage errors.
  }
}
