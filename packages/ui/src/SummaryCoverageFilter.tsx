import { useMemo } from "react";
import {
  computeSummaryCoverageCounts,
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
  onChange?: (filter: SummaryCoverageFilter) => void;
}

/**
 * Quiet Summary coverage filter (`Fresh` / `Stale` / `Missing`) kept separate
 * from warning and insight badges so optional missing Summaries do not cause alarm fatigue.
 */
export function SummaryCoverageFilterBar({
  dataset,
  activeFilter,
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

  return (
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
  );
}
