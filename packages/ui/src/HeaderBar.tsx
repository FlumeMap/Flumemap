import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, Search, Settings, Terminal } from "lucide-react";
import { formatFrameworkLabel } from "./detail-panel/helpers.js";
import { MAX_ANIMATED_EDGES } from "./graph-highlight.js";
import type { CanvasSettings, EdgeAnimationMode, FolderNestingDepth, PrototypeDataset } from "./types.js";

const EDGE_ANIMATION_OPTIONS: ReadonlyArray<{ value: EdgeAnimationMode; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "always", label: "Always" },
  { value: "off", label: "Off" },
];

const FOLDER_NESTING_OPTIONS: ReadonlyArray<{ value: FolderNestingDepth; label: string }> = [
  { value: "flat", label: "Flat" },
  { value: 1, label: "1" },
  { value: 2, label: "2" },
  { value: 3, label: "3" },
  { value: 4, label: "4" },
  { value: 5, label: "5" },
  { value: "all", label: "All" },
];

const DEPTH_OPTIONS = [
  { value: "2", label: "Depth 2" },
  { value: "4", label: "Depth 4" },
  { value: "8", label: "Depth 8" },
  { value: "all", label: "All" },
] as const;

export interface ImportResolutionSummary {
  resolvedImports: number;
  totalImports: number;
  externalImports: number;
  unresolvableImports: number;
  dynamicImports: number;
  internalTotal: number;
  internalPct: number;
  hasInternalWarning: boolean;
}

export interface InstallWarning {
  message: string;
  command: string;
}

/**
 * Extracts a structured install prompt from `graph.metadata.warnings` when
 * `node_modules` is missing, without changing the string-array schema.
 */
export function extractInstallWarning(
  warnings: readonly string[] | undefined,
): InstallWarning | null {
  if (!warnings) return null;
  for (const warning of warnings) {
    if (!warning.includes("node_modules not found")) continue;
    const match = warning.match(/"([^"]+\s+install)"/);
    if (match?.[1]) {
      return { message: warning, command: match[1] };
    }
  }
  return null;
}

/**
 * Separates resolved internal imports from external package/built-in imports
 * so the header only warns when internal imports actually failed to resolve.
 */
export function computeImportResolutionSummary(
  dataset: PrototypeDataset,
): ImportResolutionSummary {
  const { resolvedImports, totalImports } = dataset.graph.metadata.resolutionStats;
  const unresolved = dataset.graph.unresolved ?? [];
  let externalImports = 0;
  let unresolvableImports = 0;
  let dynamicImports = 0;
  for (const ref of unresolved) {
    if (ref.kind !== "import") continue;
    if (ref.reason === "external") externalImports += 1;
    else if (ref.reason === "unresolvable") unresolvableImports += 1;
    else if (ref.reason === "dynamic") dynamicImports += 1;
  }
  const internalTotal = Math.max(resolvedImports, totalImports - externalImports);
  const roundedPct = Math.round((resolvedImports / Math.max(1, internalTotal)) * 1000) / 10;
  // Avoid displaying 100% when unresolved internal imports remain (e.g., 6999/7000 -> 99.9%).
  const internalPct = resolvedImports < internalTotal ? Math.min(99.9, roundedPct) : roundedPct;
  const hasInternalWarning = resolvedImports < internalTotal || unresolvableImports > 0;
  return {
    resolvedImports,
    totalImports,
    externalImports,
    unresolvableImports,
    dynamicImports,
    internalTotal,
    internalPct,
    hasInternalWarning,
  };
}

export interface HeaderBarProps {
  dataset: PrototypeDataset;
  activeEntryPointId: string | null;
  depthCap: number;
  canvasSettings: CanvasSettings;
  onOpenNavigatorInsights: () => void;
  onBackToArchitectureMap: () => void;
  onDepthCapChange: (depth: number) => void;
  onOpenPalette: () => void;
  onCanvasSettingsChange: (patch: Partial<CanvasSettings>) => void;
  focusHistoryControl?: ReactNode;
  terminal?: {
    open: boolean;
    onToggle: () => void;
  };
}

/**
 * Full-width top header unifying the left navigator, center canvas, and right detail ledger.
 */
export function HeaderBar({
  dataset,
  activeEntryPointId,
  depthCap,
  canvasSettings,
  onOpenNavigatorInsights,
  onBackToArchitectureMap,
  onDepthCapChange,
  onOpenPalette,
  onCanvasSettingsChange,
  focusHistoryControl,
  terminal,
}: HeaderBarProps) {
  const { ambientEnabled, edgeAnimationMode, bundleOverflowEdges, zoomLodEnabled, minimapEnabled, folderNestingDepth } = canvasSettings;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [resolutionHoverOpen, setResolutionHoverOpen] = useState(false);
  const settingsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!settingsOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSettingsOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [settingsOpen]);
  const frameworkLabel = formatFrameworkLabel(dataset.graph.metadata.frameworks, "Node.js");
  const {
    resolvedImports,
    totalImports,
    externalImports,
    unresolvableImports,
    dynamicImports,
    internalTotal,
    internalPct,
    hasInternalWarning,
  } = computeImportResolutionSummary(dataset);
  const installWarning = extractInstallWarning(dataset.graph.metadata.warnings);
  const unresolvedCount = Math.max(unresolvableImports, internalTotal - resolvedImports);
  const filesSkipped = dataset.graph.metadata.filesSkipped ?? [];
  const skippedFilesTitle =
    filesSkipped.length > 0
      ? filesSkipped
          .slice(0, 8)
          .map((f) => `${f.path} (${f.reason})`)
          .join("\n") + (filesSkipped.length > 8 ? `\n… +${filesSkipped.length - 8} more` : "")
      : undefined;
  const activeEntryPoint = activeEntryPointId
    ? dataset.entryPoints.find((ep) => ep.id === activeEntryPointId) ?? null
    : null;

  return (
    <header className="flex h-11 w-full shrink-0 items-center border-b border-white/[0.08] bg-[#0b0d11] px-4 text-zinc-100">
      {/* Left zone: repo identity */}
      <div className="flex h-full shrink-0 items-center gap-2 pr-3">
        <div className="flex items-center gap-2">
          <img src="/final-symbol-dark.svg" alt="FlumeMap" className="h-6 w-6 shrink-0" />
          <span className="font-sans text-[0.8125rem] font-medium text-zinc-100">{dataset.repoName}</span>
          <span className="inline-flex shrink-0 rounded border border-white/[0.08] bg-white/[0.02] px-1.5 py-0.5 font-mono text-[0.6875rem] text-zinc-400">
            {frameworkLabel}
          </span>
        </div>
      </div>

      {/* Center zone: active route context and command jump */}
      <div className="flex h-full min-w-0 flex-1 items-center justify-between gap-3 px-3">
        <div className="flex min-w-0 items-center gap-2">
          {activeEntryPointId && (
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={onBackToArchitectureMap}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-white/[0.08] bg-white/[0.02] px-2 font-mono text-xs text-zinc-200 transition-colors duration-150 hover:border-white/[0.16] hover:bg-white/[0.05] active:scale-[0.98]"
              >
                <ArrowLeft className="h-3 w-3 text-zinc-400" />
                <span>Architecture Map</span>
              </button>

              {activeEntryPoint && (
                <span className="hidden min-w-0 items-center gap-1.5 truncate rounded border border-white/[0.08] bg-white/[0.02] px-2 py-0.5 font-mono text-xs lg:inline-flex">
                  <span className="font-medium text-emerald-400">{activeEntryPoint.method}</span>
                  <span className="truncate text-zinc-300">{activeEntryPoint.path}</span>
                </span>
              )}

              <select
                value={Number.isFinite(depthCap) ? String(depthCap) : "all"}
                onChange={(e) =>
                  onDepthCapChange(e.target.value === "all" ? Infinity : Number(e.target.value))
                }
                aria-label="Flow depth cap"
                title="Flow depth cap"
                className="h-7 shrink-0 rounded border border-white/[0.08] bg-[#0b0d11] px-2 font-mono text-xs tabular-nums text-zinc-200 transition-colors duration-150 hover:border-white/[0.16] focus:border-white/[0.24] focus:outline-none"
              >
                {DEPTH_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value} className="bg-[#0b0d11]">
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenPalette}
          className="inline-flex h-7 shrink-0 items-center gap-2 rounded border border-white/[0.08] bg-white/[0.02] px-2.5 font-mono text-xs text-zinc-300 transition-colors duration-150 hover:border-white/[0.16] hover:text-zinc-100 active:scale-[0.98]"
        >
          <Search className="h-3 w-3 text-zinc-400" />
          <span className="hidden sm:inline">Jump to Flow or Issue</span>
          <kbd className="rounded border border-white/[0.08] bg-white/[0.04] px-1 py-0.5 font-mono text-[0.6875rem] leading-none text-zinc-400">
            ⌘K
          </kbd>
        </button>
      </div>

      {/* Right zone: skipped files, resolution status, settings popover */}
      <span aria-hidden="true" className="h-4 w-px shrink-0 bg-white/[0.08]" />
      <div className="flex h-full shrink-0 items-center gap-2 pl-3">
        {filesSkipped.length > 0 && (
          <span
            className="inline-flex h-7 items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 font-mono text-xs tabular-nums text-amber-200"
            title={skippedFilesTitle}
          >
            <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
            <span>{filesSkipped.length} skipped</span>
          </span>
        )}

        {(resolvedImports < totalImports || hasInternalWarning) && (
          <div
            className="relative hidden lg:inline-flex"
            onMouseEnter={() => setResolutionHoverOpen(true)}
            onMouseLeave={() => setResolutionHoverOpen(false)}
            onFocus={() => setResolutionHoverOpen(true)}
            onBlur={() => setResolutionHoverOpen(false)}
          >
            <button
              type="button"
              onClick={onOpenNavigatorInsights}
              aria-describedby={resolutionHoverOpen ? "import-resolution-popover" : undefined}
              className={`inline-flex h-7 items-center gap-1.5 rounded border px-2 font-mono text-xs tabular-nums transition-colors duration-150 active:scale-[0.98] ${
                hasInternalWarning
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-200 hover:border-amber-400/60 hover:bg-amber-500/15"
                  : "border-white/[0.08] bg-white/[0.02] text-zinc-300 hover:border-white/[0.16] hover:text-zinc-100"
              }`}
            >
              {hasInternalWarning ? (
                <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
              ) : (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
              )}
              <span>
                {hasInternalWarning
                  ? `${unresolvedCount} unresolved import${unresolvedCount === 1 ? "" : "s"}`
                  : `${resolvedImports} imports mapped`}
              </span>
            </button>

            {resolutionHoverOpen && (
              <div
                id="import-resolution-popover"
                role="tooltip"
                className="absolute right-0 top-full z-50 mt-2 w-72 rounded-md border border-white/[0.1] bg-[#0b0d11] p-3 text-xs shadow-lg shadow-black/50"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="font-mono text-[0.6875rem] font-medium uppercase tracking-wider text-zinc-400">
                    Import Resolution
                  </span>
                  <span className="font-mono text-[0.6875rem] tabular-nums text-zinc-500">
                    {internalPct}% internal
                  </span>
                </div>

                <dl className="space-y-1.5 font-mono text-[0.6875rem]">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-zinc-400">Resolved</dt>
                    <dd className="tabular-nums text-emerald-300">{resolvedImports}</dd>
                  </div>
                  {unresolvableImports > 0 && (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-amber-200/90">
                        Unresolvable
                        {installWarning && (
                          <span className="ml-1 font-sans text-amber-300/70">
                            (missing deps?)
                          </span>
                        )}
                      </dt>
                      <dd className="tabular-nums text-amber-300">{unresolvableImports}</dd>
                    </div>
                  )}
                  {dynamicImports > 0 && (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-zinc-400">Dynamic imports</dt>
                      <dd className="tabular-nums text-zinc-300">{dynamicImports}</dd>
                    </div>
                  )}
                  {externalImports > 0 && (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-zinc-500">External (skipped)</dt>
                      <dd className="tabular-nums text-zinc-400">{externalImports}</dd>
                    </div>
                  )}
                </dl>

                {installWarning && (
                  <div className="mt-2.5 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 font-sans text-[0.6875rem] leading-snug text-amber-200">
                    <code>node_modules</code> not found. Run{" "}
                    <code className="font-mono font-medium text-amber-100">
                      {installWarning.command}
                    </code>{" "}
                    and re-scan.
                  </div>
                )}

                <div className="mt-2 border-t border-white/[0.08] pt-1.5 font-sans text-[0.6875rem] text-zinc-500">
                  Click to inspect in Insights
                </div>
              </div>
            )}
          </div>
        )}

        {focusHistoryControl}

        {terminal && (
          <button
            type="button"
            onClick={terminal.onToggle}
            aria-label="Toggle terminal"
            aria-pressed={terminal.open}
            title="Toggle terminal"
            className={`inline-flex h-7 w-7 items-center justify-center rounded border transition-colors duration-150 active:scale-[0.98] ${
              terminal.open
                ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-300"
                : "border-white/[0.08] bg-white/[0.02] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200"
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
          </button>
        )}

        <div ref={settingsRef} className="relative">
          <button
            type="button"
            onClick={() => setSettingsOpen((prev) => !prev)}
            className={`inline-flex h-7 w-7 items-center justify-center rounded border transition-colors duration-150 active:scale-[0.98] ${
              settingsOpen
                ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-300"
                : "border-white/[0.08] bg-white/[0.02] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200"
            }`}
            title="Settings"
            aria-label="Settings"
            aria-expanded={settingsOpen}
          >
            <Settings className="h-3.5 w-3.5" />
          </button>

          {settingsOpen && (
            <div
              role="dialog"
              aria-label="Display settings"
              className="absolute right-0 top-full z-50 mt-2 w-72 rounded-md border border-white/[0.1] bg-[#0b0d11] p-3 shadow-lg shadow-black/50"
            >
              <div className="mb-2.5 font-mono text-[0.6875rem] font-medium uppercase tracking-wider text-zinc-500">
                Settings
              </div>

              <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.08]">
                <span className="font-sans text-xs text-zinc-200">Ambient background</span>
                <button
                  type="button"
                  aria-pressed={ambientEnabled}
                  onClick={() => onCanvasSettingsChange({ ambientEnabled: !ambientEnabled })}
                  className={`inline-flex h-6 min-w-[44px] items-center justify-center rounded border px-2 font-mono text-[0.6875rem] transition-colors duration-150 active:scale-[0.98] ${
                    ambientEnabled
                      ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-300"
                      : "border-white/[0.08] bg-white/[0.02] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200"
                  }`}
                >
                  {ambientEnabled ? "On" : "Off"}
                </button>
              </div>

              <div className="py-3 border-b border-white/[0.08]">
                <div className="mb-1.5 flex items-baseline justify-between gap-2">
                  <span className="font-sans text-xs text-zinc-200">Edge animations</span>
                  {edgeAnimationMode === "auto" && (
                    <span className="font-mono text-[0.625rem] text-zinc-500">
                      Caps at {MAX_ANIMATED_EDGES} active
                    </span>
                  )}
                </div>
                <div
                  role="group"
                  aria-label="Edge animations"
                  className="grid grid-cols-3 gap-1 rounded border border-white/[0.08] bg-white/[0.02] p-0.5"
                >
                  {EDGE_ANIMATION_OPTIONS.map((opt) => {
                    const active = edgeAnimationMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onCanvasSettingsChange({ edgeAnimationMode: opt.value })}
                        className={`rounded px-1.5 py-1 font-mono text-[0.6875rem] transition-colors duration-150 active:scale-[0.98] ${
                          active
                            ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-300"
                            : "border border-transparent text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 py-3 border-b border-white/[0.08]">
                <span className="font-sans text-xs text-zinc-200">Bundle overflow edges</span>
                <button
                  type="button"
                  aria-pressed={bundleOverflowEdges}
                  onClick={() =>
                    onCanvasSettingsChange({ bundleOverflowEdges: !bundleOverflowEdges })
                  }
                  className={`inline-flex h-6 min-w-[44px] items-center justify-center rounded border px-2 font-mono text-[0.6875rem] transition-colors duration-150 active:scale-[0.98] ${
                    bundleOverflowEdges
                      ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-300"
                      : "border-white/[0.08] bg-white/[0.02] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200"
                  }`}
                >
                  {bundleOverflowEdges ? "On" : "Off"}
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 py-3 border-b border-white/[0.08]">
                <div className="min-w-0">
                  <div className="font-sans text-xs text-zinc-200">Zoom LOD</div>
                  <div className="font-mono text-[0.625rem] text-zinc-500">
                    Simplifies cards zoomed out
                  </div>
                </div>
                <button
                  type="button"
                  aria-pressed={zoomLodEnabled}
                  onClick={() => onCanvasSettingsChange({ zoomLodEnabled: !zoomLodEnabled })}
                  className={`inline-flex h-6 min-w-[44px] shrink-0 items-center justify-center rounded border px-2 font-mono text-[0.6875rem] transition-colors duration-150 active:scale-[0.98] ${
                    zoomLodEnabled
                      ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-300"
                      : "border-white/[0.08] bg-white/[0.02] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200"
                  }`}
                >
                  {zoomLodEnabled ? "On" : "Off"}
                </button>
              </div>

              <div className="py-3 border-b border-white/[0.08]">
                <div className="mb-1.5 flex items-baseline justify-between gap-2">
                  <span className="font-sans text-xs text-zinc-200">Folder nesting</span>
                  <span className="font-mono text-[0.625rem] text-zinc-500">
                    Depth
                  </span>
                </div>
                <div
                  role="group"
                  aria-label="Folder nesting depth"
                  className="grid grid-cols-7 gap-0.5 rounded border border-white/[0.08] bg-white/[0.02] p-0.5"
                >
                  {FOLDER_NESTING_OPTIONS.map((opt) => {
                    const active = folderNestingDepth === opt.value;
                    return (
                      <button
                        key={String(opt.value)}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onCanvasSettingsChange({ folderNestingDepth: opt.value })}
                        className={`rounded px-1 py-1 font-mono text-[0.6875rem] tabular-nums transition-colors duration-150 active:scale-[0.98] ${
                          active
                            ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-300"
                            : "border border-transparent text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-3">
                <span className="font-sans text-xs text-zinc-200">MiniMap</span>
                <button
                  type="button"
                  aria-pressed={minimapEnabled}
                  onClick={() => onCanvasSettingsChange({ minimapEnabled: !minimapEnabled })}
                  className={`inline-flex h-6 min-w-[44px] shrink-0 items-center justify-center rounded border px-2 font-mono text-[0.6875rem] transition-colors duration-150 active:scale-[0.98] ${
                    minimapEnabled
                      ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-300"
                      : "border-white/[0.08] bg-white/[0.02] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200"
                  }`}
                >
                  {minimapEnabled ? "On" : "Off"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
