import type { Edge as RFEdge } from "@xyflow/react";
import type { ArchEdgeData } from "../arch-layout-helpers.js";
import type { TraceFlowEdgeData, TraceFlowEdgeVisualState } from "./TraceFlowEdge.js";

/** Intermediate styled edge entry before animation flags and reference reuse are applied. */
export interface StyledEdgeEntry {
  original: RFEdge;
  base: RFEdge;
  hidden: boolean | undefined;
  labelText: string | undefined;
  isFlowEdge: boolean;
  visual: TraceFlowEdgeVisualState;
  stroke: string;
  strokeWidth: number;
  opacity: number;
  isBundled?: boolean;
}

export function isOverflowHandle(handle: string | null | undefined): boolean {
  return Boolean(handle && (handle.includes(":above:") || handle.includes(":below:")));
}

export function isOverflowEdge(edge: RFEdge): boolean {
  return isOverflowHandle(edge.sourceHandle) || isOverflowHandle(edge.targetHandle);
}

export function getOverflowBundleKey(edge: RFEdge): string {
  return `${edge.source}::${edge.sourceHandle ?? ""}::${edge.target}::${edge.targetHandle ?? ""}`;
}

function mergeFileIds(
  entries: ReadonlyArray<StyledEdgeEntry>,
  singleKey: "sourceFile" | "targetFile",
  listKey: "sourceFiles" | "targetFiles",
): string[] {
  const seen = new Set<string>();
  for (const entry of entries) {
    const data = entry.base.data as ArchEdgeData | undefined;
    const single = data?.[singleKey];
    if (single) seen.add(single);
    const list = data?.[listKey];
    if (list) {
      for (const id of list) {
        if (id) seen.add(id);
      }
    }
  }
  return Array.from(seen);
}

function buildBundledEntry(
  groupKey: string,
  group: StyledEdgeEntry[],
  hoveredEdgeId: string | null,
  selectedEdgeId: string | null,
): StyledEdgeEntry {
  const first = group[0]!;
  const bundleId = `bundle:${groupKey}`;
  const isInbound = group.some((g) => g.visual.isInbound);
  const isOutbound = group.some((g) => g.visual.isOutbound);
  const isCycle = group.some((g) => g.visual.isCycle);
  const isHandles = group.some((g) => g.visual.isHandles);
  const isHovered = hoveredEdgeId === bundleId || group.some((g) => g.visual.isHovered);
  const isSelected = selectedEdgeId === bundleId || group.some((g) => g.visual.isSelected);
  const isDimmed = !isHovered && !isSelected && group.every((g) => g.visual.isDimmed);
  const isActive =
    isCycle || isInbound || isOutbound || isHovered || isSelected || group.some((g) => g.visual.isActive);

  const sourceFiles = mergeFileIds(group, "sourceFile", "sourceFiles");
  const targetFiles = mergeFileIds(group, "targetFile", "targetFiles");
  const labelText = String(group.length);

  const firstData = first.base.data as (ArchEdgeData & TraceFlowEdgeData) | undefined;
  const bundledData: ArchEdgeData & TraceFlowEdgeData = {
    ...firstData,
    sourceFiles,
    targetFiles,
    isCycle,
    label: labelText,
    offset: 0,
  };

  const base: RFEdge = {
    ...first.base,
    id: bundleId,
    label: labelText,
    data: bundledData as unknown as Record<string, unknown>,
  };

  const stroke =
    isInbound || isSelected || isHovered
      ? "#34d399"
      : isOutbound || isCycle
        ? "#f59e0b"
        : "#3f3f46";

  return {
    original: base,
    base,
    hidden: false,
    labelText,
    isFlowEdge: first.isFlowEdge,
    isBundled: true,
    visual: {
      isInbound,
      isOutbound,
      isCycle,
      isHandles,
      isHovered,
      isSelected,
      isDimmed,
      isActive,
    },
    stroke,
    strokeWidth: isActive ? 2 : 1.5,
    opacity: isDimmed ? 0.25 : 1,
  };
}

/**
 * Bundles non-hidden overflow edges (`:above:` / `:below:` handles) that share
 * the exact same source/target anchor pair into a single representative edge
 * with a count badge and merged file metadata. Normal edges are untouched.
 */
export function bundleOverflowEdges(
  entries: StyledEdgeEntry[],
  hoveredEdgeId: string | null,
  selectedEdgeId: string | null,
): { entries: StyledEdgeEntry[]; bundled: boolean } {
  const groups = new Map<string, StyledEdgeEntry[]>();
  const firstIndexByKey = new Map<string, number>();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.hidden || !isOverflowEdge(entry.base)) continue;
    const key = getOverflowBundleKey(entry.base);
    let group = groups.get(key);
    if (!group) {
      group = [];
      groups.set(key, group);
      firstIndexByKey.set(key, i);
    }
    group.push(entry);
  }

  let hasMultiEdgeGroup = false;
  for (const group of groups.values()) {
    if (group.length >= 2) {
      hasMultiEdgeGroup = true;
      break;
    }
  }
  if (!hasMultiEdgeGroup) {
    return { entries, bundled: false };
  }

  const emittedKeys = new Set<string>();
  const out: StyledEdgeEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.hidden || !isOverflowEdge(entry.base)) {
      out.push(entry);
      continue;
    }
    const key = getOverflowBundleKey(entry.base);
    const group = groups.get(key);
    if (!group || group.length < 2) {
      out.push(entry);
      continue;
    }
    if (emittedKeys.has(key) || firstIndexByKey.get(key) !== i) {
      continue;
    }
    emittedKeys.add(key);
    out.push(buildBundledEntry(key, group, hoveredEdgeId, selectedEdgeId));
  }

  return { entries: out, bundled: true };
}
