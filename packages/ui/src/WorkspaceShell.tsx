import { useCallback, useEffect, useState } from "react";
import { PanelLeft, Search, X } from "lucide-react";
import { GraphCanvas } from "./GraphCanvas.js";
import { HeaderBar } from "./HeaderBar.js";
import { NavigatorSidebar, type NavigatorTab } from "./NavigatorPanel.js";
import type { InsightItem } from "./rail-insights.js";
import { RightDetailPane } from "./detail-panel/index.js";
import type { IssueItem, VariantProps } from "./types.js";

const PALETTE_PAGE_SIZE = 50;

/**
 * Locked 3-Column Workspace Shell
 * Full-width HeaderBar above docked left NavigatorSidebar, center GraphCanvas,
 * and docked right RightDetailPane.
 */
export function WorkspaceShell(props: VariantProps) {
  const {
    dataset,
    activeModuleId,
    activeEntryPointId,
    expandedModuleId,
    selectedNodeId,
    highlightedNodeId,
    highlightedFileId,
    activeRoleFilter,
    canGoBack,
    viewMode,
    depthCap,
    ambientEnabled,
    edgeAnimationMode,
    onSelectModule,
    onClearModuleFilter,
    onSelectEntryPoint,
    onBackToArchitectureMap,
    onSelectIssue,
    onSelectNode,
    onInspectorBack,
    onRoleFilterChange,
    onViewModeChange,
    onDepthCapChange,
    onAmbientToggle,
    onEdgeAnimationModeChange,
  } = props;

  // TODO(settings): allow user to pick sidebar vs. floating navigator mode inside Settings
  const [navigatorOpen, setNavigatorOpen] = useState(true);
  const [hudTab, setHudTab] = useState<NavigatorTab>("entries");
  const [search, setSearch] = useState("");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteIssueLimit, setPaletteIssueLimit] = useState(PALETTE_PAGE_SIZE);
  const [hoveredFromPane, setHoveredFromPane] = useState<{
    nodeId: string | null;
    fileId: string | null;
  }>({ nodeId: null, fileId: null });
  const [hoveredFromCanvas, setHoveredFromCanvas] = useState<{
    nodeId: string | null;
    fileId: string | null;
  }>({ nodeId: null, fileId: null });

  const handleCanvasHoverChange = useCallback(
    (nodeId: string | null, fileId: string | null) => {
      setHoveredFromCanvas({ nodeId, fileId });
    },
    [],
  );

  const handlePaneHoverFile = useCallback((fileId: string | null) => {
    setHoveredFromPane({ nodeId: null, fileId });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handlePaneClick = () => {
    onSelectNode(null);
    onClearModuleFilter();
  };

  const handleSelectEntryPoint = (entryPointId: string) => {
    onSelectEntryPoint(entryPointId);
  };

  const handleSelectIssue = (issue: IssueItem) => {
    onSelectIssue(issue);
  };

  const handleSelectInsight = (item: InsightItem) => {
    onSelectNode(item.nodeId);
  };

  const handleBackToMap = () => {
    onBackToArchitectureMap();
  };

  const handleNavigateToFile = (fileIdOrPath: string) => {
    const fileId = fileIdOrPath.startsWith("file:")
      ? fileIdOrPath
      : `file:${fileIdOrPath}`;

    const fileNode = dataset.allNodesById[fileId];
    const parentModuleId =
      fileNode?.kind === "file" ? fileNode.parentId : undefined;
    const mod =
      dataset.modules.find((m) => m.node.id === parentModuleId) ??
      dataset.modules.find((m) => m.files.some((f) => f.id === fileId));

    if (mod) {
      const needsModuleSwitch =
        activeModuleId !== mod.node.id ||
        activeEntryPointId !== null ||
        (mod.files.length > 6 && expandedModuleId !== mod.node.id);
      if (needsModuleSwitch) {
        onSelectModule(mod.node.id);
      }
    }
    onSelectNode(fileId);
  };

  const q = paletteQuery.trim().toLowerCase();
  const paletteEntries = dataset.entryPoints.filter(
    (ep) => !q || ep.path.toLowerCase().includes(q) || ep.method.toLowerCase().includes(q),
  );
  const paletteIssues = dataset.issues.filter(
    (i) => !q || i.title.toLowerCase().includes(q) || i.detail.toLowerCase().includes(q),
  );
  const visiblePaletteIssues = paletteIssues.slice(0, paletteIssueLimit);
  const remainingPaletteIssues = paletteIssues.length - visiblePaletteIssues.length;

  useEffect(() => {
    setPaletteIssueLimit(PALETTE_PAGE_SIZE);
  }, [paletteQuery, paletteOpen]);

  const navigatorProps = {
    open: navigatorOpen,
    tab: hudTab,
    search,
    dataset,
    activeModuleId,
    activeEntryPointId,
    activeRoleFilter,
    selectedNodeId,
    onTabChange: setHudTab,
    onSearchChange: setSearch,
    onOpenChange: setNavigatorOpen,
    onClearModuleFilter,
    onSelectEntryPoint: handleSelectEntryPoint,
    onRoleFilterChange,
    onSelectInsight: handleSelectInsight,
  };

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#090B0F] text-zinc-100">
      <HeaderBar
        dataset={dataset}
        activeEntryPointId={activeEntryPointId}
        depthCap={depthCap}
        ambientEnabled={ambientEnabled}
        edgeAnimationMode={edgeAnimationMode}
        onOpenNavigatorInsights={() => setNavigatorOpen(true)}
        onBackToArchitectureMap={handleBackToMap}
        onDepthCapChange={onDepthCapChange}
        onOpenPalette={() => setPaletteOpen(true)}
        onAmbientToggle={onAmbientToggle}
        onEdgeAnimationModeChange={onEdgeAnimationModeChange}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <NavigatorSidebar {...navigatorProps} />

        {/* Center Column: Map / Flow Canvas */}
        <div className="relative min-w-0 flex-1 bg-[#090B0F]">
          {!navigatorOpen && (
            <button
              type="button"
              onClick={() => setNavigatorOpen(true)}
              aria-label="Expand navigator"
              title="Expand navigator"
              className="absolute left-3 top-3 z-20 inline-flex h-8 w-8 items-center justify-center rounded border border-white/[0.08] bg-[#0b0d11]/90 text-zinc-400 transition-colors duration-150 hover:border-white/[0.16] hover:text-zinc-100 active:scale-[0.98]"
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </button>
          )}
          <GraphCanvas
            dataset={dataset}
            activeModuleId={activeModuleId}
            activeEntryPointId={activeEntryPointId}
            expandedModuleId={expandedModuleId}
            selectedNodeId={selectedNodeId}
            highlightedNodeId={highlightedNodeId}
            highlightedFileId={highlightedFileId}
            activeRoleFilter={activeRoleFilter}
            viewMode={viewMode}
            depthCap={depthCap}
            ambientEnabled={ambientEnabled}
            edgeAnimationMode={edgeAnimationMode}
            ambientPreset={props.ambientPreset}
            latticeConfig={props.latticeConfig}
            onSelectModule={onSelectModule}
            onSelectNode={(id) => onSelectNode(id)}
            onSelectIssue={handleSelectIssue}
            onPaneClick={handlePaneClick}
            externalHoveredNodeId={hoveredFromPane.nodeId}
            externalHoveredFileId={hoveredFromPane.fileId}
            onHoverChange={handleCanvasHoverChange}
          />
        </div>

        {/* Docked Right Sidebar: Overview | Ask */}
        <RightDetailPane
          dataset={dataset}
          selectedNodeId={selectedNodeId}
          activeEntryPointId={activeEntryPointId}
          hoveredFileId={hoveredFromCanvas.fileId ?? hoveredFromPane.fileId}
          viewMode={viewMode}
          canGoBack={canGoBack}
          onBack={onInspectorBack}
          onClose={() => onSelectNode(null)}
          onSelectNode={(id) => onSelectNode(id)}
          onSelectFile={handleNavigateToFile}
          onHoverFile={handlePaneHoverFile}
          onSelectEntryPoint={handleSelectEntryPoint}
          onViewModeChange={onViewModeChange}
        />
      </div>

      {/* Command Palette Modal */}
      {paletteOpen && (
        <div
          className="fixed inset-0 z-40 flex items-start justify-center bg-black/60 pt-24 backdrop-blur-sm"
          onClick={() => setPaletteOpen(false)}
        >
          <div
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-white/10 bg-[#0e1219] shadow-lg shadow-black/40"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-white/10 px-4 py-3">
              <Search className="h-4 w-4 text-zinc-400" />
              <input
                autoFocus
                type="text"
                value={paletteQuery}
                onChange={(e) => setPaletteQuery(e.target.value)}
                placeholder="Jump to Entry Point or Issue"
                className="flex-1 bg-transparent font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setPaletteOpen(false)}
                className="rounded p-1 text-zinc-400 transition-colors hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-72 space-y-3 overflow-y-auto p-3 text-xs">
              <div>
                <div className="mb-1 px-2 font-mono text-[11px] text-zinc-400">
                  Entry points
                </div>
                {paletteEntries.map((ep) => (
                  <button
                    key={ep.id}
                    type="button"
                    onClick={() => {
                      handleSelectEntryPoint(ep.id);
                      setPaletteOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-white/5"
                  >
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                      {ep.method}
                    </span>
                    <span className="font-mono text-zinc-200">{ep.path}</span>
                  </button>
                ))}
              </div>
              <div>
                <div className="mb-1 px-2 font-mono text-[11px] text-zinc-400">
                  Issues ({paletteIssues.length})
                </div>
                {visiblePaletteIssues.map((issue) => (
                  <button
                    key={issue.id}
                    type="button"
                    onClick={() => {
                      handleSelectIssue(issue);
                      setPaletteOpen(false);
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left transition-colors hover:bg-white/5"
                  >
                    <span className="text-zinc-200">{issue.title}</span>
                    <span className="font-mono text-[10px] text-zinc-400">
                      {issue.kind}
                    </span>
                  </button>
                ))}
                {remainingPaletteIssues > 0 && (
                  <button
                    type="button"
                    onClick={() => setPaletteIssueLimit((prev) => prev + PALETTE_PAGE_SIZE)}
                    className="mt-1 w-full rounded-lg border border-white/10 px-3 py-2 text-center font-mono text-[11px] text-zinc-300 transition-colors hover:bg-white/5"
                  >
                    Show {Math.min(PALETTE_PAGE_SIZE, remainingPaletteIssues)} more ({remainingPaletteIssues} remaining)
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
