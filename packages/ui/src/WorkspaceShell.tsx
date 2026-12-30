import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanelLeft } from "lucide-react";
import { clampDescendantScrolls } from "./clamp-scroll.js";
import { FocusCanvasOverlay, FocusHistoryControl } from "./FocusBar.js";
import {
  buildActiveFocusToneMap,
  resolveFocusEscAction,
} from "./focus-highlights.js";
import { GraphCanvas } from "./GraphCanvas.js";
import type { BlastPathHover } from "./graph-highlight.js";
import { HeaderBar, extractInstallWarning } from "./HeaderBar.js";
import { NavigatorSidebar, type NavigatorTab } from "./NavigatorPanel.js";
import type { InsightItem } from "./rail-insights.js";
import { RightDetailPane } from "./detail-panel/index.js";
import { TerminalDock } from "./TerminalDock.js";
import { createTauriPtyClient } from "./tauri-pty.js";
import type { IssueItem, VariantProps } from "./types.js";
import { CommandPaletteModal, InstallWarningToast } from "./WorkspaceOverlays.js";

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
    summaryCoverageFilter = "all",
    canGoBack,
    viewMode,
    depthCap,
    canvasSettings,
    onSelectModule,
    onClearModuleFilter,
    onSelectEntryPoint,
    onBackToArchitectureMap,
    onSelectIssue,
    onSelectNode,
    onInspectorBack,
    onRoleFilterChange,
    onSummaryCoverageFilterChange,
    onViewModeChange,
    onDepthCapChange,
    onCanvasSettingsChange,
    focusStore,
    onFocusNode,
    onAddFocusNode,
    onClearFocus,
    onRestoreFocus,
    onSetFocusMaxHistory,
  } = props;

  const focusTones = useMemo(
    () => buildActiveFocusToneMap(focusStore?.active),
    [focusStore?.active],
  );

  const workspaceRowRef = useRef<HTMLDivElement | null>(null);
  // TODO(settings): allow user to pick sidebar vs. floating navigator mode inside Settings
  const [navigatorOpen, setNavigatorOpen] = useState(true);
  const [internalTerminalOpen, setInternalTerminalOpen] = useState(false);
  const terminalOpen = props.terminalOpen ?? internalTerminalOpen;
  const setTerminalOpen = props.onTerminalOpenChange ?? setInternalTerminalOpen;

  // Re-clamp sidebar scroll containers when the workspace row resizes (e.g., terminal drag),
  // preventing WebKitGTK from leaving stale scrollTop and blank space below panel lists.
  useEffect(() => {
    const row = workspaceRowRef.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      clampDescendantScrolls(row);
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  const terminalClient = useMemo(
    () => props.terminalPtyClient ?? createTauriPtyClient(),
    [props.terminalPtyClient],
  );
  const [hudTab, setHudTab] = useState<NavigatorTab>("entries");
  const [insightsRequestKey, setInsightsRequestKey] = useState(0);
  const [search, setSearch] = useState("");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteIssueLimit, setPaletteIssueLimit] = useState(PALETTE_PAGE_SIZE);
  const installWarning = useMemo(
    () => extractInstallWarning(dataset.graph.metadata.warnings),
    [dataset.graph.metadata.warnings],
  );
  const installDismissStorageKey = `flumemap:dismiss-install:${dataset.repoName}`;
  const [installToastDismissed, setInstallToastDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(installDismissStorageKey) === "1";
    } catch {
      return false;
    }
  });
  const [installCommandCopied, setInstallCommandCopied] = useState(false);

  useEffect(() => {
    try {
      setInstallToastDismissed(window.localStorage.getItem(installDismissStorageKey) === "1");
    } catch {
      setInstallToastDismissed(false);
    }
    setInstallCommandCopied(false);
  }, [installDismissStorageKey]);

  const handleDismissInstallToast = () => {
    setInstallToastDismissed(true);
    try {
      window.localStorage.setItem(installDismissStorageKey, "1");
    } catch {
      // Ignore storage errors (e.g., private mode or sandboxed iframes).
    }
  };

  const handleCopyInstallCommand = async () => {
    if (!installWarning) return;
    try {
      await navigator.clipboard.writeText(installWarning.command);
      setInstallCommandCopied(true);
      window.setTimeout(() => setInstallCommandCopied(false), 1800);
    } catch {
      // Ignore clipboard permission errors.
    }
  };
  const [hoveredFromPane, setHoveredFromPane] = useState<{
    nodeId: string | null;
    fileId: string | null;
  }>({ nodeId: null, fileId: null });
  const [hoveredFromCanvas, setHoveredFromCanvas] = useState<{
    nodeId: string | null;
    fileId: string | null;
  }>({ nodeId: null, fileId: null });
  const [hoveredBlastPath, setHoveredBlastPath] = useState<BlastPathHover | null>(null);

  useEffect(() => {
    setHoveredBlastPath(null);
  }, [selectedNodeId, activeEntryPointId]);

  const handleCanvasHoverChange = useCallback(
    (nodeId: string | null, fileId: string | null) => {
      setHoveredFromCanvas({ nodeId, fileId });
    },
    [],
  );

  const handlePaneHoverFile = useCallback((fileId: string | null) => {
    setHoveredFromPane({ nodeId: null, fileId });
  }, []);

  const handlePaneHoverNode = useCallback((nodeId: string | null) => {
    setHoveredFromPane({ nodeId, fileId: null });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        const hasContextMenu =
          document.querySelector('[role="menu"][aria-label="Node actions"], [role="menu"][aria-label="Overlapping edges"], [role="dialog"][aria-label="Display settings"], [data-testid="focus-history-menu"]') !==
          null;
        const hasTemporaryLens =
          selectedNodeId !== null ||
          hoveredFromCanvas.nodeId !== null ||
          hoveredFromCanvas.fileId !== null ||
          hoveredFromPane.nodeId !== null ||
          hoveredFromPane.fileId !== null ||
          hoveredBlastPath !== null;
        const action = resolveFocusEscAction({
          paletteOpen,
          hasContextMenu,
          hasTemporaryLens,
          hasActiveFocus: Boolean(focusStore?.active),
        });
        if (action === "palette") {
          setPaletteOpen(false);
        } else if (action === "temporaryLens") {
          setHoveredBlastPath(null);
          setHoveredFromPane({ nodeId: null, fileId: null });
          setHoveredFromCanvas({ nodeId: null, fileId: null });
          onSelectNode(null);
          onClearModuleFilter();
        } else if (action === "focus") {
          onClearFocus?.();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    paletteOpen,
    selectedNodeId,
    hoveredFromCanvas,
    hoveredFromPane,
    hoveredBlastPath,
    focusStore?.active,
    onSelectNode,
    onClearModuleFilter,
    onClearFocus,
  ]);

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
        onSelectModule(mod.node.id, { preserveHistory: true });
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
    summaryCoverageFilter,
    selectedNodeId,
    insightsRequestKey,
    onTabChange: setHudTab,
    onSearchChange: setSearch,
    onOpenChange: setNavigatorOpen,
    onClearModuleFilter,
    onSelectEntryPoint: handleSelectEntryPoint,
    onRoleFilterChange,
    onSummaryCoverageFilterChange,
    onHoverFile: handlePaneHoverFile,
    onSelectFile: handleNavigateToFile,
    onSelectInsight: handleSelectInsight,
  };

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#090B0F] text-zinc-100">
      <HeaderBar
        dataset={dataset}
        activeEntryPointId={activeEntryPointId}
        depthCap={depthCap}
        canvasSettings={canvasSettings}
        onOpenNavigatorInsights={() => {
          setNavigatorOpen(true);
          setInsightsRequestKey((k) => k + 1);
        }}
        onBackToArchitectureMap={handleBackToMap}
        onDepthCapChange={onDepthCapChange}
        onOpenPalette={() => setPaletteOpen(true)}
        onCanvasSettingsChange={onCanvasSettingsChange}
        focusHistoryControl={
          focusStore && onRestoreFocus && onSetFocusMaxHistory ? (
            <FocusHistoryControl
              focusStore={focusStore}
              onRestoreFocus={onRestoreFocus}
              onSetMaxHistory={onSetFocusMaxHistory}
            />
          ) : null
        }
        terminal={
          terminalClient.isAvailable
            ? { open: terminalOpen, onToggle: () => setTerminalOpen(!terminalOpen) }
            : undefined
        }
      />

      <div ref={workspaceRowRef} className="flex min-h-0 flex-1 overflow-hidden">
        <NavigatorSidebar {...navigatorProps} />

        {/* Center Column: Map / Flow Canvas */}
        <div className="relative min-w-0 flex-1 bg-[#090B0F]">
          {(!navigatorOpen || (focusStore?.active && onClearFocus)) && (
            <div className="pointer-events-none absolute left-3 top-3 z-20 flex max-w-[calc(100%-5rem)] items-center gap-2">
              {!navigatorOpen && (
                <button
                  type="button"
                  onClick={() => setNavigatorOpen(true)}
                  aria-label="Expand navigator"
                  title="Expand navigator"
                  className="pointer-events-auto inline-flex h-8 w-8 shrink-0 items-center justify-center rounded border border-white/[0.08] bg-[#0b0d11]/90 text-zinc-400 transition-colors duration-150 hover:border-white/[0.16] hover:text-zinc-100 active:scale-[0.98]"
                >
                  <PanelLeft className="h-3.5 w-3.5" />
                </button>
              )}
              {focusStore?.active && onClearFocus && (
                <FocusCanvasOverlay
                  active={focusStore.active}
                  onClearFocus={onClearFocus}
                />
              )}
            </div>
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
            summaryCoverageFilter={summaryCoverageFilter}
            viewMode={viewMode}
            depthCap={depthCap}
            canvasSettings={canvasSettings}
            ambientPreset={props.ambientPreset}
            latticeConfig={props.latticeConfig}
            onSelectModule={onSelectModule}
            onSelectNode={(id) => onSelectNode(id)}
            onSelectIssue={handleSelectIssue}
            onPaneClick={handlePaneClick}
            externalHoveredNodeId={hoveredFromPane.nodeId}
            externalHoveredFileId={hoveredFromPane.fileId}
            externalBlastPath={hoveredBlastPath}
            focusTones={focusTones}
            onFocusNode={onFocusNode}
            onAddFocusNode={focusStore?.active ? onAddFocusNode : undefined}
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
          onFocusNode={onFocusNode}
          onClose={() => onSelectNode(null)}
          onSelectNode={(id) => onSelectNode(id)}
          onSelectFile={handleNavigateToFile}
          onHoverFile={handlePaneHoverFile}
          onHoverNode={handlePaneHoverNode}
          onHoverBlastTarget={setHoveredBlastPath}
          onSelectEntryPoint={handleSelectEntryPoint}
          onViewModeChange={onViewModeChange}
        />
      </div>

      {/* Full-width bottom terminal dock (VS Code style) below both side panels */}
      <TerminalDock
        ref={props.terminalRef}
        open={terminalOpen}
        repoKey={dataset.repoName}
        ptyClient={terminalClient}
        onClose={() => setTerminalOpen(false)}
        onReadyChange={props.onTerminalReadyChange}
        onUserInput={props.onTerminalUserInput}
      />

      {/* Missing node_modules install popup */}
      {installWarning && !installToastDismissed && (
        <InstallWarningToast
          command={installWarning.command}
          copied={installCommandCopied}
          onDismiss={handleDismissInstallToast}
          onCopy={() => {
            void handleCopyInstallCommand();
          }}
        />
      )}

      {/* Command Palette Modal */}
      {paletteOpen && (
        <CommandPaletteModal
          query={paletteQuery}
          entries={paletteEntries}
          issues={visiblePaletteIssues}
          totalIssueCount={paletteIssues.length}
          remainingIssueCount={remainingPaletteIssues}
          pageSize={PALETTE_PAGE_SIZE}
          onQueryChange={setPaletteQuery}
          onClose={() => setPaletteOpen(false)}
          onSelectEntryPoint={handleSelectEntryPoint}
          onSelectIssue={handleSelectIssue}
          onShowMoreIssues={() => setPaletteIssueLimit((prev) => prev + PALETTE_PAGE_SIZE)}
        />
      )}
    </div>
  );
}
