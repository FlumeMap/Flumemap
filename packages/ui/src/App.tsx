import type { FocusEntry, FocusStore, FocusTone } from "@flumemap/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildDatasetFromApi,
  type EntriesResponse,
  type FlowResponse,
  type OverviewResponse,
} from "./api-dataset.js";
import {
  buildFocusEntry,
  createEmptyUiFocusStore,
  createFocusTransport,
  createPtyFocusNotifier,
  focusItemsEqual,
  mergeFocusItem,
} from "./focus-transport.js";
import { applyFolderFolding } from "./folder-folding.js";
import type { SummaryCoverageFilter } from "./summary-resolution.js";
import { createTauriPtyClient } from "./tauri-pty.js";
import type { TerminalPanelHandle } from "./TerminalPanel.js";
import { loadCanvasSettings, persistCanvasSettingsPatch } from "./canvas-settings.js";
import { popInspectorHistory, pushInspectorHistory } from "./detail-panel/helpers.js";
import {
  type CanvasSettings,
  type IssueItem,
  type VariantProps,
  type ViewMode,
} from "./types.js";
import { WorkspaceShell } from "./WorkspaceShell.js";

const DEFAULT_DEPTH_CAP = 8;

function parseDepthParam(raw: string | null): number {
  if (!raw) return DEFAULT_DEPTH_CAP;
  if (raw === "all") return Infinity;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_DEPTH_CAP;
}

function readUrlState(): {
  moduleId: string | null;
  entryId: string | null;
  depthCap: number;
} {
  const params = new URLSearchParams(window.location.search);
  return {
    moduleId: params.get("module"),
    entryId: params.get("entry"),
    depthCap: parseDepthParam(params.get("depth")),
  };
}

function writeUrlState(next: {
  moduleId: string | null;
  entryId: string | null;
  depthCap?: number;
}) {
  const params = new URLSearchParams(window.location.search);
  params.delete("variant");
  params.delete("page");
  params.delete("ambient");
  params.delete("dataset");
  if (next.moduleId) {
    params.set("module", next.moduleId);
  } else {
    params.delete("module");
  }
  if (next.entryId) {
    params.set("entry", next.entryId);
  } else {
    params.delete("entry");
  }
  if (next.depthCap !== undefined) {
    if (!Number.isFinite(next.depthCap)) {
      params.set("depth", "all");
    } else if (next.depthCap !== DEFAULT_DEPTH_CAP) {
      params.set("depth", String(next.depthCap));
    } else {
      params.delete("depth");
    }
  }
  const query = params.toString();
  const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}`;
  window.history.pushState(null, "", nextUrl);
}

/**
 * FlumeMap Phase 2 workspace (Architecture Map + Entry Points/Issues + Flow Canvas),
 * wired to live `/api/overview`, `/api/entries`, and lazy `/api/flow?entry=...`.
 */
export function App() {
  const initial = useMemo(() => readUrlState(), []);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [entriesRes, setEntriesRes] = useState<EntriesResponse | null>(null);
  const [flowsByEntry, setFlowsByEntry] = useState<Record<string, FlowResponse>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [flowLoading, setFlowLoading] = useState(false);

  const [activeModuleId, setActiveModuleId] = useState<string | null>(initial.moduleId);
  const [activeEntryPointId, setActiveEntryPointId] = useState<string | null>(
    initial.entryId,
  );
  const [expandedModuleId, setExpandedModuleId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    initial.entryId ?? initial.moduleId,
  );
  const [inspectorHistory, setInspectorHistory] = useState<string[]>([]);
  const [highlightedNodeId, setHighlightedNodeId] = useState<string | null>(null);
  const [highlightedFileId, setHighlightedFileId] = useState<string | null>(null);
  const [activeIssueId, setActiveIssueId] = useState<string | null>(null);
  const [activeRoleFilter, setActiveRoleFilter] = useState<string | null>(null);
  const [summaryCoverageFilter, setSummaryCoverageFilter] =
    useState<SummaryCoverageFilter>("all");
  const [viewMode, setViewMode] = useState<ViewMode>("plain");
  const [depthCap, setDepthCap] = useState<number>(initial.depthCap);
  const [focusStore, setFocusStore] = useState<FocusStore>(() => createEmptyUiFocusStore());
  const terminalClient = useMemo(() => createTauriPtyClient(), []);
  const terminalRef = useRef<TerminalPanelHandle | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const ptyFocusNotifier = useMemo(
    () =>
      terminalClient.isAvailable
        ? createPtyFocusNotifier({
            openTerminal: () => {
              setTerminalOpen(true);
              // Focus after React renders/unhides the dock so WebKitGTK paints immediately.
              window.requestAnimationFrame(() => terminalRef.current?.focus());
            },
            writePty: (data) => terminalClient.write(data),
          })
        : null,
    [terminalClient],
  );
  const focusTransport = useMemo(
    () => createFocusTransport(ptyFocusNotifier ? { onNotify: ptyFocusNotifier.notify } : undefined),
    [ptyFocusNotifier],
  );
  const handleTerminalReadyChange = useCallback(
    (ready: boolean) => ptyFocusNotifier?.setReady(ready),
    [ptyFocusNotifier],
  );
  const handleTerminalUserInput = useCallback(() => ptyFocusNotifier?.markUserInput(), [ptyFocusNotifier]);
  const [canvasSettings, setCanvasSettings] = useState<CanvasSettings>(loadCanvasSettings);
  const handleCanvasSettingsChange = useCallback((patch: Partial<CanvasSettings>) => {
    persistCanvasSettingsPatch(patch);
    setCanvasSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const inFlightFlowsRef = useRef<Set<string>>(new Set());
  const lastAppliedFocusIdRef = useRef<string | null>(null);

  const applyFocusViewSwitch = useCallback(
    (entry: FocusEntry | null) => {
      if (!entry || lastAppliedFocusIdRef.current === entry.id) return;
      lastAppliedFocusIdRef.current = entry.id;
      if (entry.entryPointId) {
        setActiveEntryPointId(entry.entryPointId);
        writeUrlState({ moduleId: null, entryId: entry.entryPointId, depthCap });
      } else if (entry.view === "architecture") {
        setActiveEntryPointId(null);
        writeUrlState({ moduleId: null, entryId: null, depthCap });
      }
    },
    [depthCap],
  );

  useEffect(() => {
    let cancelled = false;
    void focusTransport.fetchFocus().then((store) => {
      if (!cancelled) {
        setFocusStore(store);
        applyFocusViewSwitch(store.active);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [focusTransport, applyFocusViewSwitch]);

  const handleFocusNode = useCallback(
    (nodeId: string, tone: FocusTone = "info") => {
      const items = [{ id: nodeId, tone }];
      if (focusStore.active && focusItemsEqual(focusStore.active.items, items)) {
        return;
      }
      const entry = buildFocusEntry({
        items,
        ...(activeEntryPointId
          ? { entryPointId: activeEntryPointId, view: "flow" as const }
          : { view: "architecture" as const }),
      });
      void focusTransport.push(entry).then((nextStore) => {
        lastAppliedFocusIdRef.current = nextStore.active?.id ?? null;
        setFocusStore(nextStore);
        setActionError(null);
      }).catch((err) => {
        setActionError(err instanceof Error ? err.message : String(err));
      });
    },
    [activeEntryPointId, focusStore.active, focusTransport],
  );

  const handleAddFocusNode = useCallback(
    (nodeId: string, tone: FocusTone = "info") => {
      const current = focusStore.active;
      const items = current ? mergeFocusItem(current.items, nodeId, tone) : [{ id: nodeId, tone }];
      if (current && focusItemsEqual(current.items, items)) {
        return;
      }
      const entryPointId = current?.entryPointId ?? activeEntryPointId ?? undefined;
      const view = current?.view ?? (activeEntryPointId ? "flow" : "architecture");
      const entry = buildFocusEntry({
        items,
        ...(entryPointId ? { entryPointId } : {}),
        view,
      });
      void focusTransport.push(entry).then((nextStore) => {
        lastAppliedFocusIdRef.current = nextStore.active?.id ?? null;
        setFocusStore(nextStore);
        setActionError(null);
      }).catch((err) => {
        setActionError(err instanceof Error ? err.message : String(err));
      });
    },
    [activeEntryPointId, focusStore.active, focusTransport],
  );

  const handleClearFocus = useCallback(() => {
    lastAppliedFocusIdRef.current = null;
    void focusTransport.clear().then((nextStore) => {
      setFocusStore(nextStore);
      setActionError(null);
    }).catch((err) => {
      setActionError(err instanceof Error ? err.message : String(err));
    });
  }, [focusTransport]);

  const handleRestoreFocus = useCallback(
    (entryId: string) => {
      void focusTransport.restore(entryId).then((nextStore) => {
        setFocusStore(nextStore);
        applyFocusViewSwitch(nextStore.active);
        setActionError(null);
      }).catch((err) => {
        setActionError(err instanceof Error ? err.message : String(err));
      });
    },
    [focusTransport, applyFocusViewSwitch],
  );

  const handleSetFocusMaxHistory = useCallback(
    (maxHistory: number) => {
      void focusTransport.setMaxHistory(maxHistory).then((nextStore) => {
        setFocusStore(nextStore);
        setActionError(null);
      }).catch((err) => {
        setActionError(err instanceof Error ? err.message : String(err));
      });
    },
    [focusTransport],
  );

  useEffect(() => {
    let cancelled = false;
    async function loadInitial() {
      try {
        const [ovRes, enRes] = await Promise.all([
          fetch("/api/overview"),
          fetch("/api/entries"),
        ]);
        if (!ovRes.ok) {
          throw new Error(`Failed to load /api/overview (${ovRes.status})`);
        }
        if (!enRes.ok) {
          throw new Error(`Failed to load /api/entries (${enRes.status})`);
        }
        const [ovJson, enJson] = (await Promise.all([
          ovRes.json(),
          enRes.json(),
        ])) as [OverviewResponse, EntriesResponse];
        if (!cancelled) {
          setOverview(ovJson);
          setEntriesRes(enJson);
          setLoadError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      }
    }
    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, []);

  // Lazily fetch `/api/flow?entry=...` only when an Entry Point is selected.
  useEffect(() => {
    if (!activeEntryPointId) return;
    if (flowsByEntry[activeEntryPointId]) return;
    if (inFlightFlowsRef.current.has(activeEntryPointId)) return;

    const entryId = activeEntryPointId;
    let cancelled = false;
    inFlightFlowsRef.current.add(entryId);
    setFlowLoading(true);

    fetch(`/api/flow?entry=${encodeURIComponent(entryId)}`)
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Failed to load flow for ${entryId} (${res.status})`);
        }
        return (await res.json()) as FlowResponse;
      })
      .then((flow) => {
        if (!cancelled) {
          setFlowsByEntry((prev) => ({ ...prev, [entryId]: flow }));
          setActionError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setActionError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        inFlightFlowsRef.current.delete(entryId);
        if (!cancelled) {
          setFlowLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeEntryPointId, flowsByEntry]);

  const rawDataset = useMemo(() => {
    if (!overview || !entriesRes) return null;
    return buildDatasetFromApi(overview, entriesRes, flowsByEntry);
  }, [overview, entriesRes, flowsByEntry]);

  const dataset = useMemo(
    () => (rawDataset ? applyFolderFolding(rawDataset) : null),
    [rawDataset],
  );

  useEffect(() => {
    const onPopState = () => {
      const next = readUrlState();
      setActiveModuleId(next.moduleId);
      setActiveEntryPointId(next.entryId);
      setDepthCap(next.depthCap);
      setExpandedModuleId(null);
      setSelectedNodeId(next.entryId ?? next.moduleId);
      setInspectorHistory([]);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const handleSelectNode = useCallback((nodeId: string | null) => {
    if (nodeId === null) {
      setSelectedNodeId(null);
      setInspectorHistory([]);
      return;
    }
    setSelectedNodeId((prev) => {
      if (prev && prev !== nodeId) {
        setInspectorHistory((hist) => pushInspectorHistory(hist, prev, nodeId));
      }
      return nodeId;
    });
  }, []);

  const handleInspectorBack = useCallback(() => {
    setInspectorHistory((prev) => {
      const popped = popInspectorHistory(prev);
      if (popped.previousId !== null) {
        setSelectedNodeId(popped.previousId);
      }
      return popped.history;
    });
  }, []);

  const handleSelectModule = useCallback(
    (moduleId: string, opts?: { preserveHistory?: boolean }) => {
      const mod = dataset?.modules.find((m) => m.node.id === moduleId);
      setActiveModuleId(moduleId);
      setActiveEntryPointId(null);
      setExpandedModuleId(mod && mod.files.length > 6 ? moduleId : null);
      setHighlightedNodeId(null);
      setHighlightedFileId(null);
      setActiveIssueId(null);
      if (!opts?.preserveHistory) {
        setInspectorHistory([]);
        setSelectedNodeId(moduleId);
      }
      writeUrlState({ moduleId, entryId: null, depthCap });
    },
    [dataset, depthCap],
  );

  const handleClearModuleFilter = useCallback(() => {
    setActiveModuleId(null);
    setExpandedModuleId(null);
    writeUrlState({ moduleId: null, entryId: activeEntryPointId, depthCap });
  }, [activeEntryPointId, depthCap]);

  const handleSelectEntryPoint = useCallback(
    (entryPointId: string) => {
      setActiveEntryPointId(entryPointId);
      setExpandedModuleId(null);
      setHighlightedNodeId(null);
      setHighlightedFileId(null);
      setActiveIssueId(null);
      setInspectorHistory([]);
      setSelectedNodeId(entryPointId);
      writeUrlState({ moduleId: activeModuleId, entryId: entryPointId, depthCap });
    },
    [activeModuleId, depthCap],
  );

  const handleBackToArchitectureMap = useCallback(() => {
    setActiveEntryPointId(null);
    setHighlightedNodeId(null);
    setHighlightedFileId(null);
    setInspectorHistory([]);
    setSelectedNodeId(activeModuleId);
    writeUrlState({ moduleId: activeModuleId, entryId: null, depthCap });
  }, [activeModuleId, depthCap]);

  const handleSelectIssue = useCallback(
    (issue: IssueItem) => {
      setActiveEntryPointId(null);
      setActiveModuleId(issue.moduleId);
      setExpandedModuleId(issue.moduleId);
      setHighlightedFileId(issue.fileId);
      setHighlightedNodeId(issue.nodeId);
      setActiveIssueId(issue.id);
      setInspectorHistory([]);
      setSelectedNodeId(issue.nodeId);
      writeUrlState({ moduleId: issue.moduleId, entryId: null, depthCap });
    },
    [depthCap],
  );

  const handleDepthCapChange = useCallback(
    (nextDepth: number) => {
      setDepthCap(nextDepth);
      writeUrlState({ moduleId: activeModuleId, entryId: activeEntryPointId, depthCap: nextDepth });
    },
    [activeModuleId, activeEntryPointId],
  );

  if (loadError) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#090B0F] p-6 text-zinc-100">
        <div className="max-w-md rounded-md border border-rose-500/40 bg-rose-500/10 p-4 font-mono text-xs text-rose-200">
          <div className="mb-1 font-semibold text-rose-100">FlumeMap failed to load</div>
          <div>{loadError}</div>
        </div>
      </div>
    );
  }

  if (!dataset) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#090B0F] font-mono text-xs text-zinc-400">
        Loading architecture map…
      </div>
    );
  }

  const sharedProps: VariantProps = {
    dataset,
    datasetPreset: "standard",
    activeModuleId,
    activeEntryPointId,
    expandedModuleId,
    selectedNodeId,
    highlightedNodeId,
    highlightedFileId,
    activeIssueId,
    activeRoleFilter,
    summaryCoverageFilter,
    canGoBack: inspectorHistory.length > 0,
    viewMode,
    depthCap,
    canvasSettings,
    onSelectModule: handleSelectModule,
    onClearModuleFilter: handleClearModuleFilter,
    onSelectEntryPoint: handleSelectEntryPoint,
    onBackToArchitectureMap: handleBackToArchitectureMap,
    onSelectIssue: handleSelectIssue,
    onSelectNode: handleSelectNode,
    onInspectorBack: handleInspectorBack,
    onRoleFilterChange: setActiveRoleFilter,
    onSummaryCoverageFilterChange: setSummaryCoverageFilter,
    onViewModeChange: setViewMode,
    onDepthCapChange: handleDepthCapChange,
    onCanvasSettingsChange: handleCanvasSettingsChange,
    onDatasetPresetChange: () => {},
    focusStore,
    onFocusNode: handleFocusNode,
    onAddFocusNode: handleAddFocusNode,
    onClearFocus: handleClearFocus,
    onRestoreFocus: handleRestoreFocus,
    onSetFocusMaxHistory: handleSetFocusMaxHistory,
    terminalPtyClient: terminalClient,
    terminalOpen,
    onTerminalOpenChange: setTerminalOpen,
    onTerminalReadyChange: handleTerminalReadyChange,
    onTerminalUserInput: handleTerminalUserInput,
    terminalRef,
  };

  return (
    <>
      <WorkspaceShell {...sharedProps} />
      {flowLoading && (
        <div className="pointer-events-none fixed bottom-3 right-3 z-50 rounded border border-white/[0.1] bg-[#0b0d11]/90 px-2.5 py-1 font-mono text-[0.6875rem] text-zinc-300">
          Loading flow…
        </div>
      )}
      {actionError && (
        <div
          role="alert"
          className="fixed bottom-3 right-3 z-50 flex max-w-sm items-start gap-2.5 rounded-md border border-rose-500/40 bg-[#1a0d12]/95 px-3 py-2 font-mono text-[0.6875rem] text-rose-200 shadow-lg shadow-black/50 backdrop-blur-sm"
        >
          <span className="min-w-0 flex-1 break-words">{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
            className="shrink-0 rounded px-1 text-rose-300/80 transition-colors hover:bg-rose-500/20 hover:text-rose-100"
          >
            ×
          </button>
        </div>
      )}
    </>
  );
}
