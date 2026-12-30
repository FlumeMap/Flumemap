import type { FocusTone } from "@flumemap/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Edge as RFEdge,
  type Node as RFNode,
  type NodeTypes,
  type OnNodesChange,
} from "@xyflow/react";
import {
  AmbientBackground,
  type AmbientPresetId,
  type SignalLatticeConfig,
} from "./AmbientBackground.js";
import {
  EntryPointNodeCard,
  FileContainerNodeCard,
  FolderFrameNodeCard,
  FunctionNodeCard,
  ModuleNodeCard,
} from "./CustomNodes.js";
import {
  applyBidirectionalOffsets,
  CanvasEdgeLayer,
  EdgeSelectionOverlay,
  resolveEdgeFocusContext,
  useEdgeInteraction,
  type ResolvedEdgeGeometry,
} from "./edges/index.js";
import {
  buildAbsoluteRectMap,
  computeExpandedModuleFitOptions,
  getNodeRect,
  updateDynamicEdgeHandles,
  type NodeRect,
} from "./arch-layout-helpers.js";
import { layoutArchitectureMap, layoutEntryPointFlow } from "./flow-layout.js";
import {
  applyScrollWindowHandles,
  computeArchFocusContext,
  styleEdgesForFocus,
  type BlastPathHover,
  type ExpandedScrollWindow,
} from "./graph-highlight.js";
import { getFileIdForNode } from "./graph-queries.js";
import { updateNodesForFocus } from "./node-focus.js";
import { NodeContextMenu, type NodeContextMenuState } from "./NodeContextMenu.js";
import type { SummaryCoverageFilter } from "./summary-resolution.js";
import { ZoomLodController } from "./ZoomLodController.js";
import type { CanvasSettings, IssueItem, PrototypeDataset, ViewMode } from "./types.js";

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

const NODE_TYPES: NodeTypes = {
  folderFrameNode: FolderFrameNodeCard,
  moduleNode: ModuleNodeCard,
  entryPointNode: EntryPointNodeCard,
  fileContainerNode: FileContainerNodeCard,
  functionNode: FunctionNodeCard,
};

function getMiniMapNodeColor(n: RFNode): string { return n.type === "entryPointNode" || n.type === "moduleNode" ? "#34d399" : n.type === "fileContainerNode" ? "#52525b" : "#27272a"; }

export interface GraphCanvasProps {
  dataset: PrototypeDataset;
  activeModuleId: string | null;
  activeEntryPointId: string | null;
  expandedModuleId: string | null;
  selectedNodeId: string | null;
  highlightedNodeId: string | null;
  highlightedFileId: string | null;
  activeRoleFilter: string | null;
  summaryCoverageFilter?: SummaryCoverageFilter;
  viewMode: ViewMode;
  depthCap: number;
  canvasSettings: CanvasSettings;
  ambientPreset?: AmbientPresetId;
  latticeConfig?: SignalLatticeConfig;
  onSelectModule: (moduleId: string) => void;
  onSelectNode: (nodeId: string) => void;
  onSelectIssue?: (issue: IssueItem) => void;
  onPaneClick?: () => void;
  externalHoveredNodeId?: string | null;
  externalHoveredFileId?: string | null;
  externalBlastPath?: BlastPathHover | null;
  focusTones?: ReadonlyMap<string, FocusTone>;
  onFocusNode?: (nodeId: string, tone?: FocusTone) => void;
  onAddFocusNode?: (nodeId: string, tone?: FocusTone) => void;
  onHoverChange?: (nodeId: string | null, fileId: string | null) => void;
}

function GraphCanvasInner({
  dataset, activeModuleId, activeEntryPointId, expandedModuleId, selectedNodeId,
  highlightedNodeId, highlightedFileId, activeRoleFilter, summaryCoverageFilter = "all", viewMode, depthCap,
  canvasSettings, ambientPreset = "signal-lattice", latticeConfig,
  onSelectModule, onSelectNode, onPaneClick,
  externalHoveredNodeId = null, externalHoveredFileId = null, externalBlastPath = null,
  focusTones, onFocusNode, onAddFocusNode, onHoverChange,
}: GraphCanvasProps) {
  const { ambientEnabled, edgeAnimationMode, bundleOverflowEdges, folderNestingDepth } = canvasSettings;
  const { fitView, getViewport, getNodesBounds } = useReactFlow();
  const containerRef = useRef<HTMLDivElement>(null);
  const isMovingRef = useRef(false);
  const activeMoveCountRef = useRef(0);
  const moveEndTimerRef = useRef<number | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<RFNode>([]);
  const [edges, setEdges] = useEdgesState<RFEdge>([]);
  const edgeGeometriesRef = useRef<ResolvedEdgeGeometry[]>([]);
  const [fileCollapseOverrides, setFileCollapseOverrides] = useState<Record<string, boolean>>({});
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredFileId, setHoveredFileId] = useState<string | null>(null);
  const [hoveredFunctionId, setHoveredFunctionId] = useState<string | null>(null);
  const [nodeMenu, setNodeMenu] = useState<NodeContextMenuState | null>(null);
  const [expandedScrollWindow, setExpandedScrollWindow] =
    useState<ExpandedScrollWindow | null>(null);
  const [flowMeta, setFlowMeta] = useState<{
    reachableCount: number;
    truncatedCount: number;
    autoCollapsed: boolean;
  } | null>(null);

  const onSelectNodeRef = useRef(onSelectNode); onSelectNodeRef.current = onSelectNode;
  const onPaneClickRef = useRef(onPaneClick); onPaneClickRef.current = onPaneClick;
  const onHoverChangeRef = useRef(onHoverChange); onHoverChangeRef.current = onHoverChange;
  const onFocusNodeRef = useRef(onFocusNode); onFocusNodeRef.current = onFocusNode;

  useEffect(() => { onHoverChangeRef.current?.(hoveredNodeId, hoveredFileId); }, [hoveredNodeId, hoveredFileId]);

  const effectiveHoveredNodeId = hoveredNodeId ?? externalHoveredNodeId;
  const externalHoveredFnId = externalHoveredNodeId?.startsWith("fn:")
    ? externalHoveredNodeId
    : null;
  const effectiveHoveredFunctionId = hoveredFunctionId ?? externalHoveredFnId;
  const effectiveHoveredFileId =
    hoveredFileId ??
    externalHoveredFileId ??
    (externalHoveredFnId
      ? (getFileIdForNode(dataset.allNodesById, externalHoveredFnId) ?? null)
      : null);

  const handleScrollWindowChange = useCallback(
    (window: ExpandedScrollWindow) => {
      setExpandedScrollWindow((prev) => {
        if (
          prev &&
          prev.moduleId === window.moduleId &&
          setsEqual(prev.aboveFileIds, window.aboveFileIds) &&
          setsEqual(prev.visibleFileIds, window.visibleFileIds) &&
          setsEqual(prev.belowFileIds, window.belowFileIds)
        ) {
          return prev;
        }
        return window;
      });
    },
    [],
  );

  const expandedScrollWindowRef = useRef<ExpandedScrollWindow | null>(null);
  useEffect(() => { expandedScrollWindowRef.current = expandedScrollWindow; }, [expandedScrollWindow]);
  const expandedModuleIdRef = useRef<string | null>(expandedModuleId);
  useEffect(() => { expandedModuleIdRef.current = expandedModuleId; }, [expandedModuleId]);
  const nodesRef = useRef<RFNode[]>([]);
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);
  const edgesRef = useRef<RFEdge[]>([]);
  useEffect(() => { edgesRef.current = edges; }, [edges]);
  const {
    hoveredEdgeId,
    setHoveredEdgeId,
    selectedEdgeId,
    setSelectedEdgeId,
    contextMenu,
    resetEdgeInteraction,
    clearSelectedEdge,
    closeContextMenu,
    handleCanvasContextMenu,
  } = useEdgeInteraction({ edgeGeometriesRef, containerRef, getViewport });

  // Clear edge selection/hover when overflow bundling toggles so stale bundle or raw IDs cannot linger.
  const prevBundleOverflowRef = useRef(bundleOverflowEdges);
  useEffect(() => {
    if (prevBundleOverflowRef.current === bundleOverflowEdges) return;
    prevBundleOverflowRef.current = bundleOverflowEdges;
    resetEdgeInteraction();
  }, [bundleOverflowEdges, resetEdgeInteraction]);

  const prevFitContextRef = useRef<{
    dataset: PrototypeDataset;
    activeEntryPointId: string | null;
  } | null>(null);

  useEffect(() => { setFileCollapseOverrides({}); setHoveredFunctionId(null); }, [activeEntryPointId]);

  const handleSelectNodeStable = useCallback((id: string) => { onSelectNodeRef.current(id); }, []);
  const handleCollapseStable = useCallback(() => { onPaneClickRef.current?.(); }, []);
  const closeContextMenuRef = useRef(closeContextMenu); closeContextMenuRef.current = closeContextMenu;
  const handleContextMenuNodeStable = useCallback((nodeId: string, x: number, y: number) => {
    if (!onFocusNodeRef.current) return;
    closeContextMenuRef.current();
    setNodeMenu({ position: { x, y }, nodeId, label: nodeId.replace(/^(module|file|entry|fn):/, "") });
  }, []);

  const handleToggleCollapse = useCallback((fileId: string) => {
    setFileCollapseOverrides((prev) => {
      const currentlyCollapsed =
        prev[fileId] !== undefined
          ? prev[fileId]
          : Boolean(flowMeta?.autoCollapsed);
      return { ...prev, [fileId]: !currentlyCollapsed };
    });
  }, [flowMeta?.autoCollapsed]);

  const focusRef = useRef({ activeModuleId, selectedNodeId, highlightedNodeId, hoveredNodeId: externalHoveredNodeId, hoveredFileId: externalHoveredFileId, hoveredFunctionId, blastPath: externalBlastPath, activeRoleFilter, edgeAnimationMode, bundleOverflowEdges });
  focusRef.current = { activeModuleId, selectedNodeId, highlightedNodeId, hoveredNodeId: externalHoveredNodeId, hoveredFileId: externalHoveredFileId, hoveredFunctionId, blastPath: externalBlastPath, activeRoleFilter, edgeAnimationMode, bundleOverflowEdges };

  // Re-run ELK layout ONLY when graph structure or view/depth changes (never on click/select!)
  useEffect(() => {
    let cancelled = false;

    async function compute() {
      setHoveredNodeId(null); setHoveredFileId(null); setHoveredFunctionId(null);
      resetEdgeInteraction();
      setExpandedScrollWindow(null);
      let expandedNodeRect: NodeRect | null = null;
      let rawEdges: RFEdge[] = [];
      if (!activeEntryPointId) {
        const res = await layoutArchitectureMap({ dataset, expandedModuleId, folderNestingDepth });
        if (cancelled) return;
        const rectById = buildAbsoluteRectMap(res.nodes);
        if (expandedModuleId !== null) expandedNodeRect = rectById.get(expandedModuleId) ?? null;
        setNodes(
          res.nodes.map((n) =>
            n.type === "moduleNode"
              ? {
                  ...n,
                  zIndex: n.id === expandedModuleId ? 20 : 10,
                  data: {
                    ...n.data,
                    onSelectFile: handleSelectNodeStable,
                    onHoverFile: setHoveredFileId,
                    onContextMenuFile: handleContextMenuNodeStable,
                    onCollapse: handleCollapseStable,
                    onScrollWindowChange: handleScrollWindowChange,
                  },
                }
              : n,
          ),
        );
        rawEdges = updateDynamicEdgeHandles(res.edges, rectById).map((e) => ({ ...e, type: "flumemapEdge" }));
        setFlowMeta(null);
      } else {
        const res = await layoutEntryPointFlow({
          dataset,
          entryPointId: activeEntryPointId,
          viewMode,
          depthCap,
          fileCollapseOverrides,
        });
        if (cancelled) return;
        setNodes(
          res.nodes.map((n) =>
            n.type === "fileContainerNode"
              ? {
                  ...n,
                  data: {
                    ...n.data,
                    onToggleCollapse: handleToggleCollapse,
                    onSelectFunction: handleSelectNodeStable,
                    onHoverFunction: setHoveredFunctionId,
                    onContextMenuFunction: handleContextMenuNodeStable,
                  },
                }
              : n,
          ),
        );
        rawEdges = res.edges.map((e) => ({ ...e, type: "flumemapEdge" }));
        setFlowMeta({ reachableCount: res.reachableCount, truncatedCount: res.truncatedCount, autoCollapsed: res.autoCollapsed });
      }
      // Style edges immediately so visual state and isFlowEdge apply on first paint without waiting for hover.
      const f = focusRef.current;
      const archFocus = !activeEntryPointId ? computeArchFocusContext(dataset, f.activeModuleId, f.selectedNodeId, f.highlightedNodeId) : { connectedModules: new Set<string>(), hasModuleDimming: false, hasSelection: false, archSelectId: null, selectedFileId: null };
      setEdges(styleEdgesForFocus({ edges: applyBidirectionalOffsets(rawEdges, true), dataset, activeEntryPointId, archFocus, selectedNodeId: f.selectedNodeId, hoveredNodeId: f.hoveredNodeId, hoveredFileId: f.hoveredFileId, hoveredFunctionId: f.hoveredFunctionId, blastPath: f.blastPath, activeRoleFilter: f.activeRoleFilter, expandedModuleId, expandedScrollWindow: null, edgeAnimationMode: f.edgeAnimationMode, bundleOverflowEdges: f.bundleOverflowEdges }));

      const prevContext = prevFitContextRef.current;
      const contextChanged =
        prevContext === null ||
        prevContext.dataset !== dataset ||
        prevContext.activeEntryPointId !== activeEntryPointId;
      prevFitContextRef.current = { dataset, activeEntryPointId };

      if (contextChanged) {
        requestAnimationFrame(() => {
          if (!cancelled) {
            void fitView({ padding: 0.16, duration: 220 });
          }
        });
      } else if (expandedModuleId !== null) {
        requestAnimationFrame(() => {
          if (cancelled) return;
          const opts = computeExpandedModuleFitOptions({
            expandedModuleId,
            viewport: getViewport(),
            containerRect: containerRef.current?.getBoundingClientRect(),
            expandedNodeRect,
            fallbackRect: getNodesBounds([expandedModuleId]),
          });
          if (opts) void fitView(opts);
        });
      }
    }

    void compute();
    return () => {
      cancelled = true;
    };
  }, [
    dataset, activeEntryPointId, expandedModuleId, folderNestingDepth, viewMode, depthCap,
    fileCollapseOverrides, handleToggleCollapse, handleScrollWindowChange,
    handleSelectNodeStable, handleCollapseStable,
    resetEdgeInteraction, fitView, getViewport, getNodesBounds,
  ]);

  // Update selection, highlights, hover, and role filter in-place without resetting positions or zoom
  useEffect(() => {
    const archFocus = !activeEntryPointId
      ? computeArchFocusContext(
          dataset,
          activeModuleId,
          selectedNodeId,
          highlightedNodeId,
        )
      : {
          connectedModules: new Set<string>(),
          hasModuleDimming: false,
          hasSelection: false,
          archSelectId: null,
          selectedFileId: null,
        };

    const { edgeEndpoints, highlightFileIds: edgeHighlightFileIds, contextMenuEdgeIds } =
      resolveEdgeFocusContext(edgesRef.current, hoveredEdgeId, selectedEdgeId, contextMenu);
    setNodes((prev) => updateNodesForFocus({
      nodes: prev, dataset, activeModuleId, expandedModuleId, selectedNodeId, highlightedNodeId,
      hoveredNodeId: effectiveHoveredNodeId, hoveredFileId: effectiveHoveredFileId, hoveredFunctionId: effectiveHoveredFunctionId,
      activeRoleFilter, summaryCoverageFilter, archFocus, edgeEndpoints, edgeHighlightFileIds, focusTones,
      callbacks: {
        onSelectFile: handleSelectNodeStable, onHoverFile: setHoveredFileId, onHoverFunction: setHoveredFunctionId,
        onContextMenuFile: handleContextMenuNodeStable, onContextMenuFunction: handleContextMenuNodeStable,
        onCollapse: handleCollapseStable, onScrollWindowChange: handleScrollWindowChange,
      },
    }));

    setEdges((prev) =>
      styleEdgesForFocus({
        edges: prev,
        dataset,
        activeEntryPointId,
        archFocus,
        selectedNodeId,
        hoveredNodeId: effectiveHoveredNodeId,
        hoveredFileId: effectiveHoveredFileId,
        hoveredFunctionId: effectiveHoveredFunctionId,
        blastPath: externalBlastPath,
        hoveredEdgeId,
        selectedEdgeId,
        contextMenuEdgeIds,
        activeRoleFilter,
        expandedModuleId,
        expandedScrollWindow,
        edgeAnimationMode,
        bundleOverflowEdges,
      }),
    );
  }, [
    dataset, activeModuleId, activeEntryPointId, expandedModuleId, expandedScrollWindow,
    selectedNodeId, effectiveHoveredNodeId, effectiveHoveredFileId, effectiveHoveredFunctionId, externalBlastPath,
    hoveredEdgeId, selectedEdgeId, contextMenu, highlightedNodeId, highlightedFileId, activeRoleFilter, summaryCoverageFilter,
    edgeAnimationMode, bundleOverflowEdges, focusTones,
    handleScrollWindowChange, handleSelectNodeStable, handleCollapseStable, handleContextMenuNodeStable,
  ]);

  const handleNodesChange: OnNodesChange<RFNode> = useCallback(
    (changes) => {
      onNodesChange(changes);
      const posChanges = changes
        .getByType("position")
        .filter((c) => c.position !== undefined);
      if (posChanges.length === 0) return;

      const nextNodes = nodesRef.current.map((n) => {
        const pos = posChanges.find((c) => c.id === n.id)?.position;
        return pos ? { ...n, position: pos } : n;
      });
      const rectById = buildAbsoluteRectMap(nextNodes);
      setEdges((prev) => {
        const updated = updateDynamicEdgeHandles(prev, rectById);
        const scrollWindow = expandedScrollWindowRef.current;
        if (!scrollWindow || scrollWindow.moduleId !== expandedModuleIdRef.current) {
          return updated;
        }
        return updated.map((e) => applyScrollWindowHandles(e, scrollWindow));
      });
    },
    [onNodesChange, setEdges],
  );

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: RFNode) => {
      clearSelectedEdge(); setNodeMenu(null);
      if (node.type === "moduleNode") onSelectModule(node.id);
      else onSelectNodeRef.current(node.id);
    },
    [onSelectModule, clearSelectedEdge],
  );
  const handleNodeContextMenu = useCallback((event: React.MouseEvent, node: RFNode) => {
    // Let right-clicks inside folder frames bubble to handleCanvasContextMenu for edge hit-testing.
    if (node.type === "folderFrameNode") return;
    if (!onFocusNode) return;
    event.preventDefault(); event.stopPropagation();
    handleContextMenuNodeStable(node.id, event.clientX, event.clientY);
  }, [onFocusNode, handleContextMenuNodeStable]);
  const handlePaneClick = useCallback(() => {
    clearSelectedEdge(); setNodeMenu(null); onPaneClick?.();
  }, [onPaneClick, clearSelectedEdge]);

  useEffect(() => () => { if (moveEndTimerRef.current !== null) window.clearTimeout(moveEndTimerRef.current); }, []);
  const handleMoveStart = useCallback(() => {
    if (moveEndTimerRef.current !== null) { window.clearTimeout(moveEndTimerRef.current); moveEndTimerRef.current = null; }
    activeMoveCountRef.current += 1;
    isMovingRef.current = true;
    if (containerRef.current) containerRef.current.dataset.moving = "true";
  }, []);
  const handleMoveEnd = useCallback(() => {
    activeMoveCountRef.current = Math.max(0, activeMoveCountRef.current - 1);
    if (activeMoveCountRef.current !== 0) return;
    if (moveEndTimerRef.current !== null) window.clearTimeout(moveEndTimerRef.current);
    moveEndTimerRef.current = window.setTimeout(() => {
      moveEndTimerRef.current = null;
      isMovingRef.current = false;
      if (containerRef.current) delete containerRef.current.dataset.moving;
    }, 150);
  }, []);

  const selectedEdge = edges.find((e) => e.id === selectedEdgeId) ?? null;

  return (
    <div
      ref={containerRef}
      onContextMenu={handleCanvasContextMenu}
      className="relative h-full w-full bg-[#090B0F]"
    >
      <AmbientBackground enabled={ambientEnabled} preset={ambientPreset} latticeConfig={latticeConfig} pausedRef={isMovingRef} />

      {/* Top-Left Repo Breadcrumb on Architecture Map */}
      {!activeEntryPointId && (
        <div className="pointer-events-none absolute left-3 top-3 z-10 inline-flex items-center gap-1.5 rounded border border-white/[0.06] bg-[#0b0d11]/80 px-2 py-1 font-mono text-[0.6875rem] text-zinc-400">
          <span>{dataset.repoName}/</span>
        </div>
      )}

      {/* Top-Left Node Count on Entry Point Flow */}
      {activeEntryPointId && flowMeta && (
        <div className="pointer-events-none absolute left-3 top-3 z-10 flex items-center gap-2 rounded border border-white/[0.08] bg-[#0b0d11]/95 px-2.5 py-1 font-mono text-[0.6875rem] tabular-nums text-zinc-300">
          <span>{flowMeta.reachableCount} nodes</span>
          {flowMeta.autoCollapsed && (
            <span className="text-sky-300">· files auto-collapsed (150+)</span>
          )}
          {flowMeta.truncatedCount > 0 && (
            <span className="text-amber-300">
              · +{flowMeta.truncatedCount} beyond depth {depthCap}
            </span>
          )}
        </div>
      )}

      <ReactFlow
        nodes={nodes}
        edges={[]}
        nodeTypes={NODE_TYPES}
        onNodesChange={handleNodesChange}
        onNodeClick={handleNodeClick}
        onNodeContextMenu={handleNodeContextMenu}
        onNodeMouseEnter={(_, node) => setHoveredNodeId(node.id)}
        onNodeMouseLeave={() => setHoveredNodeId(null)}
        onPaneClick={handlePaneClick}
        onMoveStart={handleMoveStart}
        onMoveEnd={handleMoveEnd}
        onNodeDragStart={handleMoveStart}
        onNodeDragStop={handleMoveEnd}
        nodesDraggable
        nodesConnectable={false}
        elevateEdgesOnSelect={false}
        fitView
        minZoom={0.25}
        maxZoom={1.75}
        proOptions={{ hideAttribution: true }}
      >
        <CanvasEdgeLayer
          edges={edges}
          containerRef={containerRef}
          edgeGeometriesRef={edgeGeometriesRef}
          isMovingRef={isMovingRef}
        />
        <ZoomLodController containerRef={containerRef} enabled={canvasSettings.zoomLodEnabled} />
        {!ambientEnabled && (
          <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="rgba(255,255,255,0.12)" />
        )}
        <Controls showInteractive={false} position="top-right" />
        {canvasSettings.minimapEnabled && <MiniMap pannable zoomable nodeColor={getMiniMapNodeColor} />}
      </ReactFlow>

      <EdgeSelectionOverlay
        selectedEdge={selectedEdge}
        onClearSelectedEdge={clearSelectedEdge}
        contextMenu={contextMenu}
        onHoverContextEdge={setHoveredEdgeId}
        onSelectContextEdge={(edgeId) => setSelectedEdgeId(edgeId)}
        onCloseContextMenu={closeContextMenu}
      />
      {nodeMenu && onFocusNode && (
        <NodeContextMenu menu={nodeMenu} onFocusNode={onFocusNode} onAddFocusNode={onAddFocusNode} onClose={() => setNodeMenu(null)} />
      )}
    </div>
  );
}

export function GraphCanvas(props: GraphCanvasProps) {
  return (
    <ReactFlowProvider>
      <GraphCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
