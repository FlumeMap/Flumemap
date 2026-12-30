import type { Edge as RFEdge, Node as RFNode } from "@xyflow/react";
import type { Edge, FileNode } from "@flumemap/core/schema";
import type { PrototypeDataset } from "./types.js";
import { projectFileEdges, type NodeLookup } from "./graph-queries.js";
import type { EdgeFileMeta } from "./edges/index.js";

export interface InOutCount {
  inCount: number;
  outCount: number;
}

export interface NodeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function getNodeRect(n: RFNode): NodeRect {
  return {
    x: n.position.x,
    y: n.position.y,
    width: n.measured?.width ?? (typeof n.style?.width === "number" ? n.style.width : 288),
    height: n.measured?.height ?? (typeof n.style?.height === "number" ? n.style.height : 160),
  };
}

/**
 * Builds a map of node IDs to absolute canvas rectangles by summing `parentId`
 * offsets so edge handles orient properly across nested compound folder frames.
 */
export function buildAbsoluteRectMap(nodes: RFNode[]): Map<string, NodeRect> {
  const byId = new Map<string, RFNode>();
  for (const n of nodes) byId.set(n.id, n);

  const cache = new Map<string, NodeRect>();
  const resolve = (node: RFNode): NodeRect => {
    const cached = cache.get(node.id);
    if (cached) return cached;
    const local = getNodeRect(node);
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    const abs: NodeRect = parent
      ? {
          x: local.x + resolve(parent).x,
          y: local.y + resolve(parent).y,
          width: local.width,
          height: local.height,
        }
      : local;
    cache.set(node.id, abs);
    return abs;
  };

  for (const n of nodes) resolve(n);
  return cache;
}

export function isRectInViewport(
  rect: NodeRect,
  vp: { x: number; y: number; zoom: number },
  vpW: number,
  vpH: number,
  pad = 24,
): boolean {
  const left = rect.x * vp.zoom + vp.x;
  const top = rect.y * vp.zoom + vp.y;
  const right = (rect.x + rect.width) * vp.zoom + vp.x;
  const bottom = (rect.y + rect.height) * vp.zoom + vp.y;
  return left >= pad && top >= pad && right <= vpW - pad && bottom <= vpH - pad;
}

export interface ArchEdgeData extends EdgeFileMeta {
  sourceHandleBase?: string;
  targetHandleBase?: string;
  isCycle?: boolean;
}

export function computeFileInOut(
  edges: Edge[],
  allNodesById: NodeLookup,
): Record<string, InOutCount> {
  const fileInOut: Record<string, InOutCount> = {};
  for (const { fromFileId: f1, toFileId: f2 } of projectFileEdges(allNodesById, edges)) {
    fileInOut[f1] ??= { inCount: 0, outCount: 0 };
    fileInOut[f2] ??= { inCount: 0, outCount: 0 };
    fileInOut[f1].outCount += 1;
    fileInOut[f2].inCount += 1;
  }
  return fileInOut;
}

export function sortModuleFilesByConnectedY(
  files: FileNode[],
  moduleId: string,
  edges: Edge[],
  allNodesById: NodeLookup,
  moduleYById: Map<string, number>,
  moduleIdMap?: Record<string, string>,
): FileNode[] {
  const ySums = new Map<string, { sum: number; count: number }>();

  for (const { fromFileId: fromFile, toFileId: toFile } of projectFileEdges(allNodesById, edges)) {
    const rawFromMod = allNodesById[fromFile]?.parentId;
    const rawToMod = allNodesById[toFile]?.parentId;
    const fromMod = rawFromMod ? (moduleIdMap?.[rawFromMod] ?? rawFromMod) : undefined;
    const toMod = rawToMod ? (moduleIdMap?.[rawToMod] ?? rawToMod) : undefined;
    if (!fromMod || !toMod || fromMod === toMod) continue;

    if (fromMod === moduleId) {
      const targetY = moduleYById.get(toMod);
      if (targetY !== undefined) {
        const acc = ySums.get(fromFile) ?? { sum: 0, count: 0 };
        acc.sum += targetY;
        acc.count += 1;
        ySums.set(fromFile, acc);
      }
    }
    if (toMod === moduleId) {
      const sourceY = moduleYById.get(fromMod);
      if (sourceY !== undefined) {
        const acc = ySums.get(toFile) ?? { sum: 0, count: 0 };
        acc.sum += sourceY;
        acc.count += 1;
        ySums.set(toFile, acc);
      }
    }
  }

  return files
    .map((file, idx) => {
      const acc = ySums.get(file.id);
      const avgY = acc ? acc.sum / acc.count : Number.POSITIVE_INFINITY;
      return { file, idx, avgY };
    })
    .sort((a, b) => (a.avgY !== b.avgY ? a.avgY - b.avgY : a.idx - b.idx))
    .map((entry) => entry.file);
}

export function buildArchitectureEdges(
  edges: Edge[],
  allNodesById: NodeLookup,
  displayedFileIds: Set<string>,
  moduleXById: Map<string, number>,
  moduleIdMap?: Record<string, string>,
  fallbackModuleEdges?: PrototypeDataset["moduleEdges"],
): RFEdge[] {
  const pairCounts = new Map<
    string,
    {
      fromModule: string;
      toModule: string;
      sourceBase: string;
      targetBase: string;
      sourceFile?: string;
      targetFile?: string;
      sourceFiles: Set<string>;
      targetFiles: Set<string>;
      edgeCount: number;
    }
  >();

  for (const { fromFileId: fromFile, toFileId: toFile } of projectFileEdges(allNodesById, edges)) {
    const rawFromMod = allNodesById[fromFile]?.parentId;
    const rawToMod = allNodesById[toFile]?.parentId;
    const fromModule = rawFromMod ? (moduleIdMap?.[rawFromMod] ?? rawFromMod) : undefined;
    const toModule = rawToMod ? (moduleIdMap?.[rawToMod] ?? rawToMod) : undefined;
    if (!fromModule || !toModule || fromModule === toModule) continue;

    const sourceIsDisplayed = displayedFileIds.has(fromFile);
    const targetIsDisplayed = displayedFileIds.has(toFile);
    const sourceBase = sourceIsDisplayed ? fromFile : fromModule;
    const targetBase = targetIsDisplayed ? toFile : toModule;
    const key = `${fromModule}|${toModule}|${sourceBase}|${targetBase}`;

    const existing = pairCounts.get(key);
    if (existing) {
      existing.edgeCount += 1;
      existing.sourceFiles.add(fromFile);
      existing.targetFiles.add(toFile);
    } else {
      pairCounts.set(key, {
        fromModule,
        toModule,
        sourceBase,
        targetBase,
        sourceFile: sourceIsDisplayed ? fromFile : undefined,
        targetFile: targetIsDisplayed ? toFile : undefined,
        sourceFiles: new Set([fromFile]),
        targetFiles: new Set([toFile]),
        edgeCount: 1,
      });
    }
  }

  const rfEdges: RFEdge[] = [];
  let edgeIdx = 0;
  for (const pair of pairCounts.values()) {
    const sourceX = moduleXById.get(pair.fromModule) ?? 0;
    const targetX = moduleXById.get(pair.toModule) ?? 0;
    const forward = targetX >= sourceX;

    rfEdges.push({
      id: `mod-edge-${edgeIdx++}`,
      source: pair.fromModule,
      target: pair.toModule,
      sourceHandle: `${pair.sourceBase}:source:${forward ? "right" : "left"}`,
      targetHandle: `${pair.targetBase}:target:${forward ? "left" : "right"}`,
      label: pair.edgeCount > 1 ? `${pair.edgeCount}` : undefined,
      type: "default",
      zIndex: 0,
      data: {
        sourceHandleBase: pair.sourceBase,
        targetHandleBase: pair.targetBase,
        sourceFile: pair.sourceFile,
        targetFile: pair.targetFile,
        sourceFiles: Array.from(pair.sourceFiles),
        targetFiles: Array.from(pair.targetFiles),
      } satisfies ArchEdgeData,
      style: {
        stroke: "#3f3f46",
        strokeWidth: 1.5,
      },
      labelStyle: {
        fill: "#a1a1aa",
        fontSize: 11,
        fontFamily: "var(--font-mono)",
      },
      labelBgStyle: {
        fill: "#0f1219",
        fillOpacity: 0.9,
      },
    });
  }

  // When no file-level edges are loaded yet (e.g. initial /api/overview load),
  // render aggregated Module-to-Module edges directly from overview.moduleEdges.
  if (rfEdges.length === 0 && fallbackModuleEdges) {
    for (const me of fallbackModuleEdges) {
      if (me.fromModule === me.toModule) continue;
      const sourceX = moduleXById.get(me.fromModule) ?? 0;
      const targetX = moduleXById.get(me.toModule) ?? 0;
      const forward = targetX >= sourceX;
      rfEdges.push({
        id: `mod-edge-${edgeIdx++}`,
        source: me.fromModule,
        target: me.toModule,
        sourceHandle: `${me.fromModule}:source:${forward ? "right" : "left"}`,
        targetHandle: `${me.toModule}:target:${forward ? "left" : "right"}`,
        label: me.edgeCount > 1 ? `${me.edgeCount}` : undefined,
        type: "default",
        zIndex: 0,
        data: {
          sourceHandleBase: me.fromModule,
          targetHandleBase: me.toModule,
        } satisfies ArchEdgeData,
        style: {
          stroke: "#3f3f46",
          strokeWidth: 1.5,
        },
        labelStyle: {
          fill: "#a1a1aa",
          fontSize: 11,
          fontFamily: "var(--font-mono)",
        },
        labelBgStyle: {
          fill: "#0f1219",
          fillOpacity: 0.9,
        },
      });
    }
  }

  return rfEdges;
}

/**
 * Updates edge source/target handles based on current node horizontal center positions.
 * Always connects to per-file (or module) left/right handles so edges stay anchored to file rows.
 */
export function updateDynamicEdgeHandles(
  edges: RFEdge[],
  rectById: Map<string, NodeRect>,
): RFEdge[] {
  let changed = false;
  const next = edges.map((e) => {
    const data = e.data as ArchEdgeData | undefined;
    const sourceBase = data?.sourceHandleBase;
    const targetBase = data?.targetHandleBase;
    if (!sourceBase || !targetBase) return e;

    const sRect = rectById.get(e.source);
    const tRect = rectById.get(e.target);
    if (!sRect || !tRect) return e;

    const sourceCenterX = sRect.x + sRect.width / 2;
    const targetCenterX = tRect.x + tRect.width / 2;
    const forward = targetCenterX >= sourceCenterX;
    const nextSourceHandle = `${sourceBase}:source:${forward ? "right" : "left"}`;
    const nextTargetHandle = `${targetBase}:target:${forward ? "left" : "right"}`;

    if (
      e.sourceHandle === nextSourceHandle &&
      e.targetHandle === nextTargetHandle
    ) {
      return e;
    }
    changed = true;
    return {
      ...e,
      sourceHandle: nextSourceHandle,
      targetHandle: nextTargetHandle,
    };
  });
  return changed ? next : edges;
}

/**
 * Computes React Flow `fitView` options when expanding a module card,
 * or returns `null` if the expanded card already fits comfortably in the viewport.
 */
export function computeExpandedModuleFitOptions(params: {
  expandedModuleId: string;
  viewport: { x: number; y: number; zoom: number };
  containerRect: { width: number; height: number } | undefined;
  expandedNodeRect: NodeRect | null;
  fallbackRect: NodeRect;
}): {
  nodes: Array<{ id: string }>;
  padding: number;
  duration: number;
  minZoom?: number;
  maxZoom?: number;
} | null {
  const { expandedModuleId, viewport, containerRect, expandedNodeRect, fallbackRect } = params;
  const READABLE_MIN_ZOOM = 0.75;
  const READABLE_TARGET_ZOOM = 0.8;

  if (viewport.zoom < READABLE_MIN_ZOOM) {
    return {
      nodes: [{ id: expandedModuleId }],
      padding: 0.35,
      duration: 220,
      minZoom: READABLE_TARGET_ZOOM,
      maxZoom: READABLE_TARGET_ZOOM,
    };
  }

  const rect = expandedNodeRect ?? fallbackRect;
  if (
    containerRect &&
    containerRect.width > 0 &&
    containerRect.height > 0 &&
    rect.width > 0 &&
    rect.height > 0 &&
    isRectInViewport(rect, viewport, containerRect.width, containerRect.height)
  ) {
    return null;
  }

  return {
    nodes: [{ id: expandedModuleId }],
    padding: 0.3,
    duration: 220,
    maxZoom: viewport.zoom,
  };
}
