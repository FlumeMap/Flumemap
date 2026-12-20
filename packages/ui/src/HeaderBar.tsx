import { Activity, AlertTriangle, ArrowLeft, Search } from "lucide-react";
import type { PrototypeDataset } from "./types.js";

const DEPTH_OPTIONS = [
  { value: "2", label: "Depth 2" },
  { value: "4", label: "Depth 4" },
  { value: "8", label: "Depth 8" },
  { value: "all", label: "All" },
] as const;

function formatFrameworkLabel(framework?: string): string {
  if (!framework) return "Node.js";
  return `TypeScript / ${framework.charAt(0).toUpperCase()}${framework.slice(1)}`;
}

export interface ImportResolutionSummary {
  resolvedImports: number;
  totalImports: number;
  externalImports: number;
  unresolvableImports: number;
  internalTotal: number;
  internalPct: number;
  hasInternalWarning: boolean;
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
  for (const ref of unresolved) {
    if (ref.kind !== "import") continue;
    if (ref.reason === "external") externalImports += 1;
    else if (ref.reason === "unresolvable") unresolvableImports += 1;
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
    internalTotal,
    internalPct,
    hasInternalWarning,
  };
}

export interface HeaderBarProps {
  dataset: PrototypeDataset;
  activeEntryPointId: string | null;
  depthCap: number;
  ambientEnabled: boolean;
  onOpenNavigatorInsights: () => void;
  onBackToArchitectureMap: () => void;
  onDepthCapChange: (depth: number) => void;
  onOpenPalette: () => void;
  onAmbientToggle: () => void;
}

/**
 * Full-width top header unifying the left navigator, center canvas, and right detail ledger.
 */
export function HeaderBar({
  dataset,
  activeEntryPointId,
  depthCap,
  ambientEnabled,
  onOpenNavigatorInsights,
  onBackToArchitectureMap,
  onDepthCapChange,
  onOpenPalette,
  onAmbientToggle,
}: HeaderBarProps) {
  const frameworkLabel = formatFrameworkLabel(dataset.graph.metadata.framework);
  const {
    resolvedImports,
    totalImports,
    externalImports,
    unresolvableImports,
    internalTotal,
    internalPct,
    hasInternalWarning,
  } = computeImportResolutionSummary(dataset);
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
          <img src="/final-symbol-dark.svg" alt="TraceFlow" className="h-8 w-8 shrink-0" />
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

      {/* Right zone: skipped files, resolution status, ambient toggle */}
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
          <button
            type="button"
            onClick={onOpenNavigatorInsights}
            className={`hidden h-7 items-center gap-1.5 rounded border px-2 font-mono text-xs tabular-nums transition-colors duration-150 active:scale-[0.98] lg:inline-flex ${
              hasInternalWarning
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200 hover:border-amber-400/60 hover:bg-amber-500/15"
                : "border-white/[0.08] bg-white/[0.02] text-zinc-300 hover:border-white/[0.16] hover:text-zinc-100"
            }`}
            title={
              hasInternalWarning
                ? `Partial graph: ${resolvedImports}/${internalTotal} internal imports resolved (${internalPct}%)${unresolvableImports > 0 ? `, ${unresolvableImports} unresolvable` : ""}. Inspect unresolved refs.`
                : `${resolvedImports}/${internalTotal} internal imports resolved (${internalPct}%)${externalImports > 0 ? ` · ${externalImports} external` : ""}. Inspect insights.`
            }
          >
            {hasInternalWarning ? (
              <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
            ) : (
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
            )}
            <span>
              {resolvedImports}/{internalTotal} internal ({internalPct}%)
            </span>
            {externalImports > 0 && (
              <span className={hasInternalWarning ? "text-amber-300/75" : "text-zinc-500"}>
                · {externalImports} ext
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onAmbientToggle}
          className={`inline-flex h-7 w-7 items-center justify-center rounded border border-white/[0.08] transition-colors duration-150 active:scale-[0.98] ${
            ambientEnabled
              ? "bg-emerald-500/15 text-emerald-300"
              : "bg-white/[0.02] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200"
          }`}
          title="Toggle ambient canvas background"
          aria-label="Toggle ambient canvas background"
        >
          <Activity className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
}
