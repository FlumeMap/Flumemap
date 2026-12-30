import { useMemo } from "react";
import type { FileNode } from "@flumemap/core/schema";
import { getSummaryFreshness, type SummaryFreshness } from "@flumemap/core/summary";
import { matchesRailFilter, roleDotClass } from "./rail-taxonomy.js";
import {
  computeSummaryCoverageCounts,
  formatCoverageCountTitle,
  matchesSummaryCoverageFilter,
  type SummaryCoverageFilter,
} from "./summary-resolution.js";
import type { PrototypeDataset } from "./types.js";

const COVERAGE_ITEMS = [
  { key: "fresh", label: "Fresh", meaning: "Summary matches current source code" },
  { key: "stale", label: "Stale", meaning: "Source changed since summary was written" },
  { key: "missing", label: "Missing", meaning: "No summary written yet" },
] as const;

const COVERAGE_CHIP_STYLES: Record<
  SummaryFreshness,
  {
    active: string;
    inactive: string;
    dotActive: string;
    dotInactive: string;
    countActive: string;
  }
> = {
  fresh: {
    active: "border-emerald-400/40 bg-emerald-500/10 text-emerald-100",
    inactive: "border-white/[0.06] bg-white/[0.02] text-zinc-400 hover:border-white/[0.12] hover:text-zinc-200",
    dotActive: "bg-emerald-400",
    dotInactive: "bg-emerald-400/70",
    countActive: "text-emerald-200",
  },
  stale: {
    active: "border-amber-400/40 bg-amber-500/10 text-amber-100",
    inactive: "border-white/[0.06] bg-white/[0.02] text-zinc-400 hover:border-white/[0.12] hover:text-zinc-200",
    dotActive: "bg-amber-400",
    dotInactive: "bg-amber-400/70",
    countActive: "text-amber-200",
  },
  missing: {
    active: "border-dashed border-rose-400/40 bg-rose-500/[0.08] text-rose-100",
    inactive: "border-dashed border-white/[0.10] bg-white/[0.015] text-zinc-400 hover:border-white/[0.18] hover:text-zinc-200",
    dotActive: "border border-dashed border-rose-400 bg-transparent",
    dotInactive: "border border-dashed border-zinc-500 bg-transparent",
    countActive: "text-rose-200",
  },
};

export const COVERAGE_CARD_STYLES: Record<
  SummaryFreshness,
  {
    border: string;
    bar: string;
    row: string;
    dot: string;
    text: string;
    hint: string;
  }
> = {
  fresh: {
    border: "border-emerald-400/35",
    bar: "bg-emerald-400/70",
    row: "bg-emerald-500/10 text-emerald-200",
    dot: "bg-emerald-400",
    text: "text-emerald-200",
    hint: "text-emerald-300/80",
  },
  stale: {
    border: "border-amber-400/35",
    bar: "bg-amber-400/70",
    row: "bg-amber-500/10 text-amber-200",
    dot: "bg-amber-400",
    text: "text-amber-200",
    hint: "text-amber-300/80",
  },
  missing: {
    border: "border-dashed border-rose-400/35",
    bar: "bg-rose-400/50",
    row: "bg-rose-500/[0.08] text-rose-200/90",
    dot: "border border-dashed border-rose-400/75 bg-transparent",
    text: "text-zinc-200",
    hint: "text-rose-300/80",
  },
};

interface SummaryCoverageFilterBarProps {
  dataset: PrototypeDataset;
  activeFilter: SummaryCoverageFilter;
  activeRoleFilter?: string | null;
  onChange?: (filter: SummaryCoverageFilter) => void;
  onHoverFile?: (fileId: string | null) => void;
  onSelectFile?: (fileId: string) => void;
}

/** Quiet badge shown beside a cached Summary whose hash no longer matches source. */
export function StaleSummaryBadge({
  compact = false,
  testId,
}: {
  compact?: boolean;
  testId?: string;
}) {
  return (
    <span
      data-testid={testId}
      title="Cached summary does not match current source hash"
      className={`shrink-0 rounded border border-white/[0.12] bg-white/[0.04] font-mono text-zinc-400 ${
        compact ? "px-1 text-[0.5625rem]" : "px-1.5 py-0.5 text-[0.625rem]"
      }`}
    >
      stale
    </span>
  );
}

/**
 * Quiet Summary coverage filter (`Fresh` / `Stale` / `Missing`) kept separate
 * from warning and insight badges so optional missing Summaries do not cause alarm fatigue.
 */
export function SummaryCoverageFilterBar({
  dataset,
  activeFilter,
  activeRoleFilter = null,
  onChange,
  onHoverFile,
  onSelectFile,
}: SummaryCoverageFilterBarProps) {
  const counts = useMemo(
    () =>
      computeSummaryCoverageCounts(
        dataset.graph.nodes,
        dataset.summaries?.entries ?? {},
        dataset.summaryFreshness,
      ),
    [dataset.graph.nodes, dataset.summaries, dataset.summaryFreshness],
  );

  const filteredFiles = useMemo(() => {
    if (activeFilter === "all") return [];
    const entries = dataset.summaries?.entries ?? {};
    return dataset.graph.nodes
      .filter((n): n is FileNode => {
        if (n.kind !== "file") return false;
        if (activeRoleFilter && !matchesRailFilter(n, activeRoleFilter)) return false;
        const status =
          dataset.summaryFreshness?.[n.id] ?? getSummaryFreshness(n, entries) ?? "missing";
        return matchesSummaryCoverageFilter(status, activeFilter);
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }, [dataset.graph.nodes, dataset.summaries, dataset.summaryFreshness, activeRoleFilter, activeFilter]);

  return (
    <>
      <div
        data-testid="summary-coverage-filter"
        className="border-t border-white/[0.08] px-4 py-3"
      >
        <div className="mb-2 flex items-center justify-between text-[0.6875rem] text-zinc-500">
          <span>Summary coverage</span>
          <span className="font-mono tabular-nums">
            {counts.fresh}/{counts.total}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {COVERAGE_ITEMS.map(({ key, label, meaning }) => {
            const active = activeFilter === key;
            const kindCounts = counts.byKind[key];
            const isEmpty = kindCounts.fn === 0 && kindCounts.file === 0;
            const style = COVERAGE_CHIP_STYLES[key];
            return (
              <button
                key={key}
                type="button"
                data-coverage={key}
                aria-pressed={active}
                disabled={isEmpty && !active}
                title={`${meaning}\n${formatCoverageCountTitle(kindCounts)}`}
                onClick={() => onChange?.(active ? "all" : key)}
                className={`flex flex-col rounded border px-2 py-1.5 text-left transition-colors active:scale-[0.98] ${
                  active
                    ? style.active
                    : isEmpty
                      ? "cursor-default border-white/[0.05] bg-white/[0.01] text-zinc-500 opacity-45"
                      : style.inactive
                }`}
              >
                <span className="flex items-center gap-1.5 text-[0.6875rem] font-medium leading-none">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      active ? style.dotActive : style.dotInactive
                    }`}
                  />
                  <span>{label}</span>
                </span>
                <span
                  data-testid={`coverage-count-${key}`}
                  className="mt-1.5 flex w-full flex-col gap-0.5 font-mono text-[0.6875rem] leading-tight tabular-nums"
                >
                  <span className="flex items-baseline justify-between gap-1">
                    <span className={active ? style.countActive : "text-zinc-200"}>
                      {kindCounts.fn}
                    </span>
                    <span className="text-[0.625rem] text-zinc-500">fn</span>
                  </span>
                  <span className="flex items-baseline justify-between gap-1">
                    <span className={active ? style.countActive : "text-zinc-200"}>
                      {kindCounts.file}
                    </span>
                    <span className="text-[0.625rem] text-zinc-500">fl</span>
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {activeFilter !== "all" && (
        <div
          data-testid="coverage-filtered-files"
          className="border-t border-white/[0.08]"
        >
          <div className="flex h-7 items-center justify-between bg-white/[0.02] px-4 text-[0.6875rem] text-zinc-500">
            <span className="capitalize">{activeFilter} files</span>
            <span className="font-mono tabular-nums">{filteredFiles.length}</span>
          </div>
          {filteredFiles.length === 0 ? (
            <div className="px-4 py-3 font-mono text-xs text-zinc-500">
              No matching files
            </div>
          ) : (
            filteredFiles.map((file) => (
              <button
                key={file.id}
                type="button"
                data-testid="coverage-filtered-file-item"
                onClick={() => onSelectFile?.(file.id)}
                onMouseEnter={() => onHoverFile?.(file.id)}
                onMouseLeave={() => onHoverFile?.(null)}
                className="flex h-8 w-full cursor-pointer items-center gap-2 border-t border-white/[0.06] px-4 text-left transition-colors hover:bg-white/[0.04] active:scale-[0.98]"
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${roleDotClass(file.role)}`} />
                <span className="truncate font-mono text-xs text-zinc-300">
                  {file.id.replace(/^file:/, "")}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </>
  );
}
