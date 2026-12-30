import type { FocusStore, FocusTone } from "@flumemap/core";
import type {
  Edge,
  EntryPointNode,
  FileNode,
  FunctionNode,
  Graph,
  ModuleNode,
  UnresolvedReference,
} from "@flumemap/core/schema";
import type { SummariesStore, SummaryFreshness } from "@flumemap/core/summary";
import type { Ref } from "react";
import type { SummaryCoverageFilter } from "./summary-resolution.js";
import type { TauriPtyClient } from "./tauri-pty.js";
import type { TerminalPanelHandle } from "./TerminalPanel.js";
import type {
  AmbientPresetId,
  SignalLatticeConfig,
} from "./AmbientBackground.js";

export type ViewMode = "plain" | "code";
export type DatasetPreset = "standard" | "large";
export type EdgeAnimationMode = "auto" | "always" | "off";
export type FolderNestingDepth = "flat" | 1 | 2 | 3 | 4 | 5 | "all";

export interface CanvasSettings {
  ambientEnabled: boolean;
  edgeAnimationMode: EdgeAnimationMode;
  bundleOverflowEdges: boolean;
  zoomLodEnabled: boolean;
  minimapEnabled: boolean;
  folderNestingDepth: FolderNestingDepth;
}

export const DEFAULT_CANVAS_SETTINGS: CanvasSettings = {
  ambientEnabled: true,
  edgeAnimationMode: "auto",
  bundleOverflowEdges: true,
  zoomLodEnabled: true,
  minimapEnabled: true,
  folderNestingDepth: 3,
};

export interface VariantProps {
  dataset: PrototypeDataset;
  datasetPreset: DatasetPreset;
  activeModuleId: string | null;
  activeEntryPointId: string | null;
  expandedModuleId: string | null;
  selectedNodeId: string | null;
  highlightedNodeId: string | null;
  highlightedFileId: string | null;
  activeIssueId: string | null;
  activeRoleFilter: string | null;
  summaryCoverageFilter?: SummaryCoverageFilter;
  canGoBack: boolean;
  viewMode: ViewMode;
  depthCap: number;
  canvasSettings: CanvasSettings;
  ambientPreset?: AmbientPresetId;
  latticeConfig?: SignalLatticeConfig;
  onSelectModule: (moduleId: string, opts?: { preserveHistory?: boolean }) => void;
  onClearModuleFilter: () => void;
  onSelectEntryPoint: (entryPointId: string) => void;
  onBackToArchitectureMap: () => void;
  onSelectIssue: (issue: IssueItem) => void;
  onSelectNode: (nodeId: string | null) => void;
  onInspectorBack: () => void;
  onRoleFilterChange: (role: string | null) => void;
  onSummaryCoverageFilterChange?: (filter: SummaryCoverageFilter) => void;
  onViewModeChange: (mode: ViewMode) => void;
  onDepthCapChange: (depth: number) => void;
  onCanvasSettingsChange: (patch: Partial<CanvasSettings>) => void;
  onDatasetPresetChange: (preset: DatasetPreset) => void;
  focusStore?: FocusStore;
  onFocusNode?: (nodeId: string, tone?: FocusTone) => void;
  onAddFocusNode?: (nodeId: string, tone?: FocusTone) => void;
  onClearFocus?: () => void;
  onRestoreFocus?: (entryId: string) => void;
  onSetFocusMaxHistory?: (maxHistory: number) => void;
  /** Optional PTY client override (defaults to Tauri global IPC adapter). */
  terminalPtyClient?: TauriPtyClient;
  /** Optional controlled open state for the bottom terminal dock. */
  terminalOpen?: boolean;
  /** Called when the bottom terminal dock is opened or closed. */
  onTerminalOpenChange?: (open: boolean) => void;
  /** Called when the embedded PTY becomes ready or stops. */
  onTerminalReadyChange?: (ready: boolean) => void;
  /** Called when the user types or pastes directly into the embedded terminal. */
  onTerminalUserInput?: () => void;
  /** Optional ref to focus or write to the embedded terminal handle. */
  terminalRef?: Ref<TerminalPanelHandle>;
}

export type IssueItem =
  | {
      id: string;
      kind: "unresolved";
      severity: "warning" | "error";
      moduleId: string;
      fileId: string;
      nodeId: string;
      title: string;
      detail: string;
      ref: UnresolvedReference;
    }
  | {
      id: string;
      kind: "cycle";
      severity: "warning";
      moduleId: string;
      fileId: string;
      nodeId: string;
      title: string;
      detail: string;
      cyclePath: string[];
    };

export interface FunctionMeta {
  name: string;
  signature: string;
  jsdoc?: string;
  /** Strict 1-line deterministic fallback: role + entry + callees */
  deterministicFallback: string;
  isAsync?: boolean;
  callsExternal?: boolean;
}

export interface ModuleSummary {
  node: ModuleNode;
  label: string;
  description: string;
  files: FileNode[];
  entryPoints: EntryPointNode[];
  roleCounts: Record<string, number>;
  hubs: Array<{
    fileId: string;
    path: string;
    role: string;
    edgeCount: number;
  }>;
  unresolvedCount: number;
  cycleCount: number;
  /** True when this card groups a mixed folder's direct files inside its parent frame (Option A). */
  isDirectFilesGroup?: boolean;
}

export interface PrototypeDataset {
  repoName: string;
  repoRoot?: string;
  graph: Graph;
  modules: ModuleSummary[];
  moduleEdges: Array<{
    fromModule: string;
    toModule: string;
    edgeCount: number;
    kinds: Edge["kind"][];
  }>;
  functionMeta: Record<string, FunctionMeta>;
  issues: IssueItem[];
  entryPoints: Array<EntryPointNode & { moduleId: string; method: string; path: string }>;
  allNodesById: Record<string, ModuleNode | FileNode | FunctionNode | EntryPointNode>;
  summaries?: SummariesStore;
  summaryFreshness?: Record<string, SummaryFreshness>;
}
