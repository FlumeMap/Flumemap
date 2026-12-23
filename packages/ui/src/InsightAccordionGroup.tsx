import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { InsightItem } from "./rail-insights.js";

const INSIGHT_PAGE_SIZE = 50;

function splitInsightLabel(label: string): { fileName: string; folder?: string } {
  if (!label.includes("/") || label.includes(" ↔ ")) return { fileName: label };
  const parts = label.split("/");
  return {
    fileName: parts[parts.length - 1] ?? label,
    folder: parts.length >= 2 ? parts[parts.length - 2] : undefined,
  };
}

/**
 * Collapsible, paginated accordion group for the Insights/Issues sidebar (200+ items).
 */
export function InsightAccordionGroup({
  title,
  icon,
  items,
  selectedNodeId,
  onSelectInsight,
  defaultExpanded = true,
}: {
  title: string;
  icon: ReactNode;
  items: InsightItem[];
  selectedNodeId: string | null;
  onSelectInsight: (item: InsightItem) => void;
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [visibleLimit, setVisibleLimit] = useState(INSIGHT_PAGE_SIZE);
  const visibleItems = items.slice(0, visibleLimit);
  const remaining = Math.max(0, items.length - visibleItems.length);

  return (
    <div>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex h-8 w-full items-center justify-between border-b border-white/[0.08] bg-white/[0.02] px-4 text-left text-[0.6875rem] font-medium text-zinc-400 transition-colors hover:bg-white/[0.04]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <ChevronRight
            className={`h-3 w-3 shrink-0 text-zinc-500 transition-transform duration-150 ${expanded ? "rotate-90" : ""}`}
          />
          {icon}
          <span className="truncate">{title}</span>
        </span>
        <span className="font-mono text-[0.6875rem] tabular-nums text-zinc-500">{items.length}</span>
      </button>
      {expanded &&
        visibleItems.map((item) => {
          const isSelected = selectedNodeId === item.nodeId || selectedNodeId === item.fileId;
          const { fileName, folder } = splitInsightLabel(item.label);
          return (
            <button
              key={item.id}
              type="button"
              title={item.label}
              onClick={() => onSelectInsight(item)}
              className={`group flex h-8 w-full items-center justify-between gap-2 border-b border-white/[0.06] px-4 text-left transition-colors active:scale-[0.98] ${
                isSelected ? "bg-emerald-500/10 text-zinc-100" : "text-zinc-300 hover:bg-white/[0.04]"
              }`}
            >
              <span className="tf-scroll-x-hover min-w-0 flex-1 font-mono text-xs">
                {folder && <span className="text-zinc-500">{folder}/</span>}
                <span className="text-zinc-200">{fileName}</span>
              </span>
              <span className="shrink-0 font-mono text-[0.6875rem] tabular-nums text-zinc-500">{item.metric}</span>
            </button>
          );
        })}
      {expanded && remaining > 0 && (
        <button
          type="button"
          onClick={() => setVisibleLimit((prev) => prev + INSIGHT_PAGE_SIZE)}
          className="flex h-8 w-full items-center justify-center border-b border-white/[0.06] bg-white/[0.015] px-4 font-mono text-[0.6875rem] text-emerald-300 transition-colors hover:bg-white/[0.04]"
        >
          Show {Math.min(INSIGHT_PAGE_SIZE, remaining)} more ({remaining} remaining)
        </button>
      )}
    </div>
  );
}
