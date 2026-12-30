import ELK from "elkjs/lib/elk.bundled.js";
import type { ElkNode } from "elkjs/lib/elk-api.js";
import type { Edge as RFEdge, Node as RFNode } from "@xyflow/react";
import {
  buildArchitectureEdges,
  computeFileInOut,
  sortModuleFilesByConnectedY,
} from "./arch-layout-helpers.js";
import {
  buildFolderHierarchy,
  computeFoldedModuleHeight,
  foldModules,
  type FolderFrame,
} from "./folder-folding.js";
import type { FolderNestingDepth, ModuleSummary, PrototypeDataset } from "./types.js";

const elk = new ELK();

export interface ArchitectureLayoutOptions {
  dataset: PrototypeDataset;
  expandedModuleId: string | null;
  folderNestingDepth?: FolderNestingDepth;
}

export async function layoutArchitectureMap(
  opts: ArchitectureLayoutOptions,
): Promise<{ nodes: RFNode[]; edges: RFEdge[] }> {
  const { dataset, expandedModuleId, folderNestingDepth = 3 } = opts;

  const rfNodes: RFNode[] = [];

  // Fold small/deep directories bottom-up before grouping into compound folder frames.
  const folded = foldModules(dataset.modules, dataset.moduleEdges);
  const hierarchy = buildFolderHierarchy(folded.modules, folderNestingDepth);
  const moduleById = new Map<string, ModuleSummary>(
    hierarchy.modules.map((m) => [m.node.id, m]),
  );
  const frameById = new Map<string, FolderFrame>(
    hierarchy.frames.map((f) => [f.id, f]),
  );

  // Compute per-file and per-module inbound/outbound edge counts
  const fileInOut = computeFileInOut(dataset.graph.edges, dataset.allNodesById);
  const modInOut: Record<string, { inCount: number; outCount: number }> = {};
  for (const mod of hierarchy.modules) {
    modInOut[mod.node.id] = { inCount: 0, outCount: 0 };
  }
  for (const me of folded.moduleEdges) {
    if (modInOut[me.fromModule]) modInOut[me.fromModule].outCount += me.edgeCount;
    if (modInOut[me.toModule]) modInOut[me.toModule].inCount += me.edgeCount;
  }

  const elkNodeById = new Map<string, ElkNode>();
  const elkChildren: ElkNode[] = [];

  const directModuleByFrameId = new Map<string, ModuleSummary>();
  const directModuleToFrameId = new Map<string, string>();
  for (const mod of hierarchy.modules) {
    if (!mod.isDirectFilesGroup) continue;
    const parentFrameId = hierarchy.moduleParentFrameId[mod.node.id] ?? null;
    if (parentFrameId) {
      directModuleByFrameId.set(parentFrameId, mod);
      directModuleToFrameId.set(mod.node.id, parentFrameId);
    }
  }

  for (const frame of hierarchy.frames) {
    const isOuter = frame.parentFrameId === null;
    const isMixed = directModuleByFrameId.has(frame.id);
    // Mixed folders attach their direct-files header flush at y=0 post-ELK, so omit extra top gap.
    const topPadding = isMixed ? 12 : isOuter ? 34 : 30;
    const sidePadding = isMixed ? 12 : isOuter ? 14 : 12;
    const elkFrame: ElkNode = {
      id: frame.id,
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "RIGHT",
        "elk.padding": `[top=${topPadding},left=${sidePadding},bottom=${sidePadding},right=${sidePadding}]`,
        "elk.spacing.nodeNode": "22",
        "elk.layered.spacing.nodeNodeBetweenLayers": "64",
      },
      children: [],
    };
    elkNodeById.set(frame.id, elkFrame);
    if (frame.parentFrameId) {
      elkNodeById.get(frame.parentFrameId)?.children?.push(elkFrame);
    } else {
      elkChildren.push(elkFrame);
    }
  }

  for (const mod of hierarchy.modules) {
    // Mixed-folder direct-files cards are mounted flush at the top of their frame after ELK.
    if (directModuleToFrameId.has(mod.node.id)) continue;
    const isExpanded = expandedModuleId === mod.node.id;
    const io = modInOut[mod.node.id] ?? { inCount: 0, outCount: 0 };
    const elkMod: ElkNode = {
      id: mod.node.id,
      width: 288,
      height: computeFoldedModuleHeight(mod.files.length, io.inCount, isExpanded),
    };
    const parentFrameId = hierarchy.moduleParentFrameId[mod.node.id] ?? null;
    if (parentFrameId) {
      elkNodeById.get(parentFrameId)?.children?.push(elkMod);
    } else {
      elkChildren.push(elkMod);
    }
  }

  // Redirect ELK edges from omitted direct-files cards to their enclosing frame so layout keeps dependencies.
  const elkEdges = folded.moduleEdges
    .map((me) => ({
      from: directModuleToFrameId.get(me.fromModule) ?? me.fromModule,
      to: directModuleToFrameId.get(me.toModule) ?? me.toModule,
    }))
    .filter((e) => e.from !== e.to)
    .map((e, idx) => ({
      id: `mod-edge-${idx}`,
      sources: [e.from],
      targets: [e.to],
    }));

  const laidOut = await elk.layout({
    id: "arch-root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.spacing.nodeNode": "44",
      "elk.layered.spacing.nodeNodeBetweenLayers": "136",
      "elk.spacing.edgeNode": "24",
      "elk.spacing.edgeEdge": "16",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    },
    children: elkChildren,
    edges: elkEdges,
  });

  // Bottom-up pass: attach merged direct-files headers flush at (0, 0) and expand ancestor frames.
  const attachMergedDirectHeaders = (node: ElkNode): void => {
    const children = node.children ?? [];
    const oldHeights = new Map<string, number>();
    const oldWidths = new Map<string, number>();
    for (const child of children) {
      oldHeights.set(child.id, child.height ?? 0);
      oldWidths.set(child.id, child.width ?? 0);
      attachMergedDirectHeaders(child);
    }

    const anyResized = children.some(
      (child) =>
        (child.height ?? 0) !== oldHeights.get(child.id) ||
        (child.width ?? 0) !== oldWidths.get(child.id),
    );

    if (anyResized) {
      const byY = [...children].sort((a, b) => (a.y ?? 0) - (b.y ?? 0));
      const extraShiftY = new Map<string, number>();
      for (const child of byY) {
        const shift = extraShiftY.get(child.id) ?? 0;
        const origY = child.y ?? 0;
        child.y = origY + shift;
        const oldH = oldHeights.get(child.id) ?? 0;
        const deltaH = (child.height ?? 0) - oldH;
        if (deltaH <= 0) continue;
        const cx1 = child.x ?? 0;
        const cx2 = cx1 + (child.width ?? 0);
        const oldBottom = origY + oldH;
        for (const other of byY) {
          if (other.id === child.id) continue;
          const ox1 = other.x ?? 0;
          const ox2 = ox1 + (other.width ?? 0);
          if (ox1 < cx2 && ox2 > cx1 && (other.y ?? 0) >= oldBottom - 1) {
            extraShiftY.set(other.id, Math.max(extraShiftY.get(other.id) ?? 0, shift + deltaH));
          }
        }
      }

      const byX = [...children].sort((a, b) => (a.x ?? 0) - (b.x ?? 0));
      const extraShiftX = new Map<string, number>();
      for (const child of byX) {
        const shift = extraShiftX.get(child.id) ?? 0;
        const origX = child.x ?? 0;
        child.x = origX + shift;
        const oldW = oldWidths.get(child.id) ?? 0;
        const deltaW = (child.width ?? 0) - oldW;
        if (deltaW <= 0) continue;
        const cy1 = child.y ?? 0;
        const cy2 = cy1 + (child.height ?? 0);
        const oldRight = origX + oldW;
        for (const other of byX) {
          if (other.id === child.id) continue;
          const oy1 = other.y ?? 0;
          const oy2 = oy1 + (other.height ?? 0);
          if (oy1 < cy2 && oy2 > cy1 && (other.x ?? 0) >= oldRight - 1) {
            extraShiftX.set(other.id, Math.max(extraShiftX.get(other.id) ?? 0, shift + deltaW));
          }
        }
      }
    }

    const frame = frameById.get(node.id);
    if (!frame) return;

    const directMod = directModuleByFrameId.get(frame.id);
    const pad = frame.parentFrameId === null && !directMod ? 14 : 12;

    if (anyResized) {
      let maxRight = 0;
      let maxBottom = 0;
      for (const child of children) {
        maxRight = Math.max(maxRight, (child.x ?? 0) + (child.width ?? 0));
        maxBottom = Math.max(maxBottom, (child.y ?? 0) + (child.height ?? 0));
      }
      node.width = Math.max(node.width ?? 0, maxRight + pad);
      node.height = Math.max(node.height ?? 0, maxBottom + pad);
    }

    if (directMod) {
      const isExpanded = expandedModuleId === directMod.node.id;
      const io = modInOut[directMod.node.id] ?? { inCount: 0, outCount: 0 };
      const directHeight = computeFoldedModuleHeight(directMod.files.length, io.inCount, isExpanded);
      const frameWidth = Math.max(node.width ?? 0, 288);
      node.width = frameWidth;

      for (const child of children) {
        child.y = (child.y ?? 0) + directHeight;
      }

      let maxBottom = directHeight;
      for (const child of children) {
        maxBottom = Math.max(maxBottom, (child.y ?? 0) + (child.height ?? 0));
      }
      node.height = Math.max((node.height ?? 0) + directHeight, maxBottom + pad);

      children.unshift({
        id: directMod.node.id,
        x: 0,
        y: 0,
        width: frameWidth,
        height: directHeight,
      });
    }
  };
  attachMergedDirectHeaders(laidOut);

  // Collect absolute coordinates across nested compound frames so edge handles orient correctly.
  const moduleXById = new Map<string, number>();
  const moduleYById = new Map<string, number>();
  const collectModuleCoords = (children: ElkNode[] | undefined, offsetX: number, offsetY: number): void => {
    for (const child of children ?? []) {
      const absX = offsetX + (child.x ?? 0);
      const absY = offsetY + (child.y ?? 0);
      if (moduleById.has(child.id)) {
        moduleXById.set(child.id, absX);
        moduleYById.set(child.id, absY + (child.height ?? 160) / 2);
      } else {
        collectModuleCoords(child.children, absX, absY);
      }
    }
  };
  collectModuleCoords(laidOut.children, 0, 0);

  const displayedFileIds = new Set<string>();

  // Preorder emit guarantees every parent folderFrameNode precedes its child nodes for React Flow.
  const emitNodes = (children: ElkNode[] | undefined): void => {
    for (const child of children ?? []) {
      const frame = frameById.get(child.id);
      if (frame) {
        rfNodes.push({
          id: frame.id,
          type: "folderFrameNode",
          parentId: frame.parentFrameId ?? undefined,
          position: { x: child.x ?? 0, y: child.y ?? 0 },
          zIndex: Math.max(0, frame.depth - 1),
          draggable: true,
          selectable: false,
          focusable: false,
          style: {
            width: child.width ?? 320,
            height: child.height ?? 180,
          },
          data: { frame },
        });
        emitNodes(child.children);
        continue;
      }

      const mod = moduleById.get(child.id);
      if (!mod) continue;

      const isExpanded = expandedModuleId === mod.node.id;
      const isMergedDirect = directModuleToFrameId.has(mod.node.id);
      const io = modInOut[mod.node.id] ?? { inCount: 0, outCount: 0 };
      const parentFrameId = hierarchy.moduleParentFrameId[mod.node.id] ?? null;
      const sortedFiles = sortModuleFilesByConnectedY(
        mod.files,
        mod.node.id,
        dataset.graph.edges,
        dataset.allNodesById,
        moduleYById,
        folded.moduleIdMap,
      );

      if (isExpanded) {
        for (const f of sortedFiles) {
          displayedFileIds.add(f.id);
        }
      } else {
        for (const f of sortedFiles.slice(0, 6)) {
          displayedFileIds.add(f.id);
        }
      }

      rfNodes.push({
        id: mod.node.id,
        type: "moduleNode",
        parentId: parentFrameId ?? undefined,
        extent: parentFrameId ? "parent" : undefined,
        position: { x: child.x ?? 0, y: child.y ?? 0 },
        zIndex: isExpanded ? 20 : 10,
        draggable: isMergedDirect ? false : undefined,
        style: {
          width: child.width ?? 288,
          height: child.height ?? computeFoldedModuleHeight(mod.files.length, io.inCount, isExpanded),
        },
        data: {
          module: { ...mod, files: sortedFiles },
          inCount: io.inCount,
          outCount: io.outCount,
          fileInOut,
          isSelected: false,
          isExpanded,
          activeRoleFilter: null,
        },
      });
    }
  };
  emitNodes(laidOut.children);

  const rfEdges = buildArchitectureEdges(
    dataset.graph.edges,
    dataset.allNodesById,
    displayedFileIds,
    moduleXById,
    folded.moduleIdMap,
    folded.moduleEdges,
  );

  return { nodes: rfNodes, edges: rfEdges };
}
