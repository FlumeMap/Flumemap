import { useMemo } from "react";
import type { FileNode } from "@flumemap/core/schema";
import { getSummaryFreshness } from "@flumemap/core/summary";
import { matchesRailFilter, roleDotClass } from "./rail-taxonomy.js";
import {
  computeSummaryCoverageCounts,
  matchesSummaryCoverageFilter,
  type SummaryCoverageFilter,
} from "./summary-resolution.js";
import type { PrototypeDataset } from "./types.js";

const COVERAGE_ITEMS = [
  { key: "fresh", label: "Fresh" },
  { key: "stale", label: "Stale" },
  { key: "missing", label: "Missing" },
] as const;

interface SummaryCoverageFilterBarProps {
  dataset: PrototypeDataset;
  activeFilter: SummaryCoverageFilter;
  activeRoleFilter?: string | null;
  onChange?: (filter: SummaryCoverageFilter) => void;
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
        <div className="grid grid-cols-3 gap-1">
          {COVERAGE_ITEMS.map(({ key, label }) => {
            const active = activeFilter === key;
            const count = counts[key];
            return (
              <button
                key={key}
                type="button"
                data-coverage={key}
                aria-pressed={active}
                onClick={() => onChange?.(active ? "all" : key)}
                className={`flex flex-col items-center rounded border px-1.5 py-1 text-[0.6875rem] transition-colors active:scale-[0.98] ${
                  active
                    ? "border-white/[0.2] bg-white/[0.08] text-zinc-100"
                    : "border-white/[0.06] bg-white/[0.02] text-zinc-400 hover:border-white/[0.12] hover:text-zinc-200"
                }`}
              >
                <span>{label}</span>
                <span
                  data-testid={`coverage-count-${key}`}
                  className="font-mono text-[0.6875rem] tabular-nums text-zinc-500"
                >
                  {count}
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
              <div
                key={file.id}
                data-testid="coverage-filtered-file-item"
                className="flex h-8 items-center gap-2 border-t border-white/[0.06] px-4"
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${roleDotClass(file.role)}`} />
                <span className="truncate font-mono text-xs text-zinc-300">
                  {file.id.replace(/^file:/, "")}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </>
  );
}
