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

  for (const frame of hierarchy.frames) {
    const isOuter = frame.parentFrameId === null;
    // Mixed folders put the folder label on the merged direct-files card, so omit the extra header gap.
    const topPadding = frame.directFileCount > 0 ? (isOuter ? 14 : 12) : isOuter ? 34 : 30;
    const elkFrame: ElkNode = {
      id: frame.id,
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "RIGHT",
        "elk.padding": isOuter
          ? `[top=${topPadding},left=14,bottom=14,right=14]`
          : `[top=${topPadding},left=12,bottom=12,right=12]`,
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

  const elkEdges = folded.moduleEdges.map((me, idx) => ({
    id: `mod-edge-${idx}`,
    sources: [me.fromModule],
    targets: [me.toModule],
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
