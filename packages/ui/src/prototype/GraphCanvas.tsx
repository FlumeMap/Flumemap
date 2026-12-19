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
  type EdgeTypes,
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
  FunctionNodeCard,
  ModuleNodeCard,
} from "./CustomNodes.js";
import { TraceFlowEdge } from "./TraceFlowEdge.js";
import { EdgeSelectionOverlay } from "./EdgeSelectionOverlay.js";
import {
  applyBidirectionalOffsets,
  resolveEdgeFocusContext,
} from "./edge-focus-helpers.js";
import { useEdgeInteraction } from "./useEdgeInteraction.js";
import {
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
  type ExpandedScrollWindow,
} from "./graph-highlight.js";
import { matchesRailFilter } from "./rail-taxonomy.js";
import type { IssueItem, PrototypeDataset, ViewMode } from "./types.js";

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

const NODE_TYPES: NodeTypes = {
  moduleNode: ModuleNodeCard,
  entryPointNode: EntryPointNodeCard,
  fileContainerNode: FileContainerNodeCard,
  functionNode: FunctionNodeCard,
};

const EDGE_TYPES: EdgeTypes = {
  traceflowEdge: TraceFlowEdge,
};

export interface GraphCanvasProps {
  dataset: PrototypeDataset;
  activeModuleId: string | null;
  activeEntryPointId: string | null;
  expandedModuleId: string | null;
  selectedNodeId: string | null;
  highlightedNodeId: string | null;
  highlightedFileId: string | null;
  activeRoleFilter: string | null;
  viewMode: ViewMode;
  depthCap: number;
  ambientEnabled: boolean;
  ambientPreset?: AmbientPresetId;
  latticeConfig?: SignalLatticeConfig;
  onSelectModule: (moduleId: string) => void;
  onSelectNode: (nodeId: string) => void;
  onSelectIssue?: (issue: IssueItem) => void;
  onPaneClick?: () => void;
  externalHoveredNodeId?: string | null;
  externalHoveredFileId?: string | null;
  onHoverChange?: (nodeId: string | null, fileId: string | null) => void;
}

function GraphCanvasInner({
  dataset,
  activeModuleId,
  activeEntryPointId,
  expandedModuleId,
  selectedNodeId,
  highlightedNodeId,
  highlightedFileId,
  activeRoleFilter,
  viewMode,
  depthCap,
  ambientEnabled,
  ambientPreset = "signal-lattice",
  latticeConfig,
  onSelectModule,
  onSelectNode,
  onPaneClick,
  externalHoveredNodeId = null,
  externalHoveredFileId = null,
  onHoverChange,
}: GraphCanvasProps) {
  const { fitView, getViewport, getNodesBounds } = useReactFlow();
  const containerRef = useRef<HTMLDivElement>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<RFNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<RFEdge>([]);
  const [fileCollapseOverrides, setFileCollapseOverrides] = useState<Record<string, boolean>>({});
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredFileId, setHoveredFileId] = useState<string | null>(null);
  const [expandedScrollWindow, setExpandedScrollWindow] =
    useState<ExpandedScrollWindow | null>(null);
  const [flowMeta, setFlowMeta] = useState<{
    reachableCount: number;
    truncatedCount: number;
    autoCollapsed: boolean;
  } | null>(null);

  const onSelectNodeRef = useRef(onSelectNode);
  onSelectNodeRef.current = onSelectNode;
  const onPaneClickRef = useRef(onPaneClick);
  onPaneClickRef.current = onPaneClick;
  const onHoverChangeRef = useRef(onHoverChange);
  onHoverChangeRef.current = onHoverChange;

  useEffect(() => {
    onHoverChangeRef.current?.(hoveredNodeId, hoveredFileId);
  }, [hoveredNodeId, hoveredFileId]);

  const effectiveHoveredNodeId = hoveredNodeId ?? externalHoveredNodeId;
  const effectiveHoveredFileId = hoveredFileId ?? externalHoveredFileId;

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
  } = useEdgeInteraction({ edgesRef });

  const prevFitContextRef = useRef<{
    dataset: PrototypeDataset;
    activeEntryPointId: string | null;
  } | null>(null);

  useEffect(() => {
    setFileCollapseOverrides({});
  }, [activeEntryPointId]);

  const handleToggleCollapse = useCallback((fileId: string) => {
    setFileCollapseOverrides((prev) => {
      const currentlyCollapsed =
        prev[fileId] !== undefined
          ? prev[fileId]
          : Boolean(flowMeta?.autoCollapsed);
      return { ...prev, [fileId]: !currentlyCollapsed };
    });
  }, [flowMeta?.autoCollapsed]);

  // Re-run ELK layout ONLY when graph structure or view/depth changes (never on click/select!)
  useEffect(() => {
    let cancelled = false;

    async function compute() {
      setHoveredNodeId(null);
      setHoveredFileId(null);
      resetEdgeInteraction();
      setExpandedScrollWindow(null);
      let expandedNodeRect: NodeRect | null = null;
      if (!activeEntryPointId) {
        const res = await layoutArchitectureMap({ dataset, expandedModuleId });
        if (cancelled) return;
        const rectById = new Map<string, NodeRect>();
        for (const n of res.nodes) rectById.set(n.id, getNodeRect(n));
        if (expandedModuleId !== null) expandedNodeRect = rectById.get(expandedModuleId) ?? null;
        setNodes(
          res.nodes.map((n) =>
            n.type === "moduleNode"
              ? {
                  ...n,
                  zIndex: n.id === expandedModuleId ? 20 : 10,
                  data: {
                    ...n.data,
                    onSelectFile: (fileId: string) => onSelectNodeRef.current(fileId),
                    onHoverFile: setHoveredFileId,
                    onCollapse: () => onPaneClickRef.current?.(),
                    onScrollWindowChange: handleScrollWindowChange,
                  },
                }
              : n,
          ),
        );
        const rawEdges = updateDynamicEdgeHandles(res.edges, rectById).map((e) => ({ ...e, type: "traceflowEdge" }));
        setEdges(applyBidirectionalOffsets(rawEdges, true));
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
                    onSelectFunction: (fnId: string) => onSelectNodeRef.current(fnId),
                  },
                }
              : n,
          ),
        );
        const rawEdges = res.edges.map((e) => ({ ...e, type: "traceflowEdge" }));
        setEdges(applyBidirectionalOffsets(rawEdges, true));
        setFlowMeta({
          reachableCount: res.reachableCount,
          truncatedCount: res.truncatedCount,
          autoCollapsed: res.autoCollapsed,
        });
      }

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
    dataset, activeEntryPointId, expandedModuleId, viewMode, depthCap,
    fileCollapseOverrides, handleToggleCollapse, handleScrollWindowChange,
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

    setNodes((prev) =>
      prev.map((n) => {
        if (n.type === "moduleNode") {
          const dimmedByEdge = edgeEndpoints !== null && !edgeEndpoints.has(n.id);
          return {
            ...n,
            zIndex: n.id === expandedModuleId ? 20 : 10,
            data: {
              ...n.data,
              isSelected: activeModuleId === n.id || selectedNodeId === n.id,
              isHovered: effectiveHoveredNodeId === n.id && effectiveHoveredFileId === null,
              isDimmed:
                dimmedByEdge ||
                (archFocus.hasModuleDimming && !archFocus.connectedModules.has(n.id)),
              // Pass the resolved file id so fn: selections still highlight and scroll their file row.
              selectedNodeId: archFocus.selectedFileId ?? selectedNodeId,
              hoveredFileId: effectiveHoveredFileId,
              edgeHighlightFileIds,
              activeRoleFilter,
              onSelectFile: (fileId: string) => onSelectNodeRef.current(fileId),
              onHoverFile: setHoveredFileId,
              onCollapse: () => onPaneClickRef.current?.(),
              onScrollWindowChange: handleScrollWindowChange,
            },
          };
        }
        if (n.type === "entryPointNode") {
          return {
            ...n,
            data: {
              ...n.data,
              isSelected: selectedNodeId === n.id,
            },
          };
        }
        if (n.type === "fileContainerNode") {
          const fileNode = dataset.allNodesById[n.id];
          const isRoleDimmed =
            activeRoleFilter !== null &&
            fileNode?.kind === "file" &&
            !matchesRailFilter(fileNode, activeRoleFilter);
          return {
            ...n,
            data: {
              ...n.data,
              isSelected: selectedNodeId === n.id,
              isDimmed: isRoleDimmed || (edgeEndpoints !== null && !edgeEndpoints.has(n.id)),
              selectedNodeId,
              highlightedNodeId,
            },
          };
        }
        if (n.type === "functionNode") {
          return {
            ...n,
            data: {
              ...n.data,
              isSelected: selectedNodeId === n.id,
              isHighlighted: highlightedNodeId === n.id,
            },
          };
        }
        return n;
      }),
    );

    setEdges((prev) =>
      styleEdgesForFocus({
        edges: applyBidirectionalOffsets(prev, true),
        dataset,
        activeEntryPointId,
        archFocus,
        selectedNodeId,
        hoveredNodeId: effectiveHoveredNodeId,
        hoveredFileId: effectiveHoveredFileId,
        hoveredEdgeId,
        selectedEdgeId,
        contextMenuEdgeIds,
        activeRoleFilter,
        expandedModuleId,
        expandedScrollWindow,
      }),
    );
  }, [
    dataset, activeModuleId, activeEntryPointId, expandedModuleId, expandedScrollWindow,
    selectedNodeId, effectiveHoveredNodeId, effectiveHoveredFileId,
    hoveredEdgeId, selectedEdgeId, contextMenu,
    highlightedNodeId, highlightedFileId, activeRoleFilter, handleScrollWindowChange,
  ]);

  const handleNodesChange: OnNodesChange<RFNode> = useCallback(
    (changes) => {
      onNodesChange(changes);
      const posChanges = changes
        .getByType("position")
        .filter((c) => c.position !== undefined);
      if (posChanges.length === 0) return;

      const rectById = new Map<string, NodeRect>();
      for (const n of nodesRef.current) {
        rectById.set(n.id, getNodeRect(n));
      }
      for (const c of posChanges) {
        if (c.position) {
          const prevRect = rectById.get(c.id);
          rectById.set(c.id, {
            x: c.position.x,
            y: c.position.y,
            width: prevRect?.width ?? 288,
            height: prevRect?.height ?? 160,
          });
        }
      }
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
      clearSelectedEdge();
      if (node.type === "moduleNode") {
        onSelectModule(node.id);
      } else {
        onSelectNodeRef.current(node.id);
      }
    },
    [onSelectModule, clearSelectedEdge],
  );

  const handlePaneClick = useCallback(() => {
    clearSelectedEdge();
    onPaneClick?.();
  }, [onPaneClick, clearSelectedEdge]);

  const selectedEdge = edges.find((e) => e.id === selectedEdgeId) ?? null;

  return (
    <div
      ref={containerRef}
      onContextMenu={handleCanvasContextMenu}
      className="relative h-full w-full bg-[#090B0F]"
    >
      <AmbientBackground enabled={ambientEnabled} preset={ambientPreset} latticeConfig={latticeConfig} />

      {/* Top-Left Node Count on Entry Point Flow */}
      {activeEntryPointId && flowMeta && (
        <div className="pointer-events-none absolute left-3 top-3 z-10 flex items-center gap-2 rounded border border-white/[0.08] bg-[#0b0d11]/95 px-2.5 py-1 font-mono text-[0.6875rem] tabular-nums text-zinc-300 backdrop-blur">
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
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodesChange={handleNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={handleNodeClick}
        onNodeMouseEnter={(_, node) => setHoveredNodeId(node.id)}
        onNodeMouseLeave={() => setHoveredNodeId(null)}
        onPaneClick={handlePaneClick}
        nodesDraggable
        nodesConnectable={false}
        elevateEdgesOnSelect={false}
        fitView
        minZoom={0.25}
        maxZoom={1.75}
        proOptions={{ hideAttribution: true }}
      >
        {!ambientEnabled && (
          <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="rgba(255,255,255,0.12)" />
        )}
        <Controls showInteractive={false} position="top-right" />
        <MiniMap
          pannable
          zoomable
          nodeColor={(n) => (n.type === "entryPointNode" || n.type === "moduleNode" ? "#34d399" : n.type === "fileContainerNode" ? "#52525b" : "#27272a")}
        />
      </ReactFlow>

      <EdgeSelectionOverlay
        selectedEdge={selectedEdge}
        onClearSelectedEdge={clearSelectedEdge}
        contextMenu={contextMenu}
        onHoverContextEdge={setHoveredEdgeId}
        onSelectContextEdge={(edgeId) => setSelectedEdgeId(edgeId)}
        onCloseContextMenu={closeContextMenu}
      />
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
