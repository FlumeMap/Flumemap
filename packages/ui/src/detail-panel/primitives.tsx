import type { MouseEvent as ReactMouseEvent } from "react";
import { ArrowLeft, Crosshair, Loader2, Maximize2, Minimize2, Sparkles, X } from "lucide-react";
import { roleDotClass } from "../rail-taxonomy.js";
import { RichProse } from "../RichProse.js";
import type { PrototypeDataset } from "../types.js";
import { REVIEW_STATUSES, type ReviewStatus } from "./helpers.js";

export interface CachedExplanation {
  summary: string;
  model: string;
}

const REVIEW_LABELS: Record<ReviewStatus, string> = {
  unreviewed: "Unreviewed",
  reviewed: "Reviewed",
  flagged: "Flagged",
};

const REVIEW_DOT: Record<ReviewStatus, string> = {
  unreviewed: "bg-zinc-600",
  reviewed: "bg-emerald-400",
  flagged: "bg-amber-400",
};

export function UnderlineTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: readonly { id: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex border-b border-white/[0.08] px-4">
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`relative mr-4 py-2 text-[0.8125rem] font-medium transition-colors active:scale-[0.98] ${active ? "text-zinc-100" : "text-zinc-500 hover:text-zinc-300"}`}
          >
            {tab.label}
            {active && <span className="absolute inset-x-0 -bottom-px h-0.5 bg-cyan-400" />}
          </button>
        );
      })}
    </div>
  );
}

export function ReviewStatusControl({
  value,
  onChange,
}: {
  value: ReviewStatus;
  onChange: (next: ReviewStatus) => void;
}) {
  return (
    <div className="inline-flex items-center rounded border border-white/[0.08] bg-white/[0.02] p-0.5">
      {REVIEW_STATUSES.map((status) => {
        const active = value === status;
        const style =
          status === "reviewed"
            ? "bg-emerald-500/15 text-emerald-300"
            : status === "flagged"
              ? "bg-amber-500/15 text-amber-300"
              : "bg-white/[0.08] text-zinc-100";
        return (
          <button
            key={status}
            type="button"
            onClick={() => onChange(status)}
            className={`rounded-sm px-2 py-0.5 text-xs font-medium transition-colors active:scale-[0.98] ${active ? style : "text-zinc-500 hover:text-zinc-300"}`}
          >
            {REVIEW_LABELS[status]}
          </button>
        );
      })}
    </div>
  );
}

export function SpecRow({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="group flex h-8 items-center justify-between gap-3 border-b border-white/[0.06] px-4 text-xs">
      <span className="shrink-0 text-zinc-500">{label}</span>
      <span className="tf-scroll-x-hover min-w-0 font-mono text-xs tabular-nums text-zinc-200">{value}</span>
    </div>
  );
}

export function SectionHeading({ title, meta }: { title: string; meta?: string | number }) {
  return (
    <div className="flex h-8 items-center justify-between border-b border-white/[0.08] bg-white/[0.02] px-4 text-[0.6875rem] font-medium text-zinc-400">
      <span>{title}</span>
      {meta !== undefined && (
        <span className="font-mono text-[0.6875rem] tabular-nums text-zinc-500">{meta}</span>
      )}
    </div>
  );
}

export function LedgerFileRow({
  label,
  role,
  reviewStatus,
  count,
  badge,
  hint,
  isHovered,
  isSelected,
  onClick,
  onMouseEnter,
  onMouseLeave,
}: {
  label: string;
  role?: string;
  reviewStatus?: ReviewStatus;
  count?: number | string;
  badge?: string;
  hint?: string;
  isHovered?: boolean;
  isSelected?: boolean;
  onClick: () => void;
  onMouseEnter?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onMouseLeave?: () => void;
}) {
  const rowHighlight = isSelected
    ? "bg-cyan-500/15 ring-1 ring-inset ring-cyan-400/40"
    : isHovered
      ? "bg-cyan-500/10"
      : "hover:bg-white/[0.04]";
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={`group w-full border-b border-white/[0.06] px-4 text-left transition-colors active:scale-[0.98] ${hint ? "py-1.5" : "h-8"} ${rowHighlight}`}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          {role && (
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${roleDotClass(role)}`}
            />
          )}
          <span className="tf-scroll-x-hover min-w-0 font-mono text-xs text-zinc-200">{label}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {badge && <span className="font-mono text-[0.6875rem] text-zinc-500">{badge}</span>}
          {reviewStatus && (
            <span
              className={`h-1.5 w-1.5 rounded-full ${REVIEW_DOT[reviewStatus]}`}
              title={REVIEW_LABELS[reviewStatus]}
            />
          )}
          {count !== undefined && (
            <span className="font-mono text-xs tabular-nums text-zinc-400">{count}</span>
          )}
        </span>
      </span>
      {hint && (
        <span
          className="tf-scroll-x-hover mt-0.5 block pl-3.5 font-mono text-[0.6875rem] text-cyan-400/80"
          title={hint}
        >
          calls {hint}
        </span>
      )}
    </button>
  );
}

export function StickyHeader({
  title,
  kindLabel,
  canGoBack,
  onBack,
  onFocus,
  isExpanded,
  onToggleExpand,
  onClose,
}: {
  title: string;
  kindLabel: string;
  canGoBack?: boolean;
  onBack?: () => void;
  onFocus?: () => void;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  onClose: () => void;
}) {
  return (
    <div className="group sticky top-0 z-10 flex h-10 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0b0d11]/95 px-4 backdrop-blur-sm">
      <div className="flex min-w-0 items-center gap-2">
        {canGoBack && onBack && (
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-white/[0.08] px-1.5 text-xs text-zinc-300 transition-colors hover:border-white/20 hover:text-zinc-100 active:scale-[0.98]"
          >
            <ArrowLeft className="h-3 w-3" /> Back
          </button>
        )}
        <span className="shrink-0 font-mono text-[0.6875rem] text-zinc-500">{kindLabel}</span>
        <span
          className="tf-scroll-x-hover min-w-0 font-mono text-[0.8125rem] font-medium text-zinc-100"
          title={title}
        >
          {title}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onFocus && (
          <button
            type="button"
            onClick={onFocus}
            data-testid="inspector-focus-button"
            aria-label="Focus node"
            title="Focus node"
            className="inline-flex h-6 items-center gap-1 rounded border border-white/[0.08] bg-white/[0.02] px-1.5 font-mono text-[0.6875rem] text-zinc-300 transition-colors hover:border-sky-400/50 hover:bg-sky-500/10 hover:text-sky-200 active:scale-[0.98]"
          >
            <Crosshair className="h-3 w-3" />
            <span>Focus</span>
          </button>
        )}
        {onToggleExpand && (
          <button
            type="button"
            onClick={onToggleExpand}
            data-testid="inspector-expand-button"
            aria-label={isExpanded ? "Restore panel width" : "Expand panel width"}
            title={isExpanded ? "Restore width" : "Expand"}
            className="rounded p-1 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 active:scale-[0.98]"
          >
            {isExpanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close inspector"
          className="rounded p-1 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 active:scale-[0.98]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

export function ExplanationBlock({
  contentHash,
  cached,
  isExplaining,
  emptyHint,
  dataset,
  onExplain,
  onSelectNode,
}: {
  contentHash: string;
  cached?: CachedExplanation;
  isExplaining: boolean;
  emptyHint: string;
  dataset: PrototypeDataset;
  onExplain: () => void;
  onSelectNode: (id: string) => void;
}) {
  return (
    <div className="space-y-3 border-b border-white/[0.08] p-4">
      <div className="flex items-center justify-between">
        <span className="font-mono text-[0.6875rem] text-zinc-500">
          Hash {contentHash}
          {cached ? ` · ${cached.model}` : ""}
        </span>
        <button
          type="button"
          onClick={onExplain}
          disabled={isExplaining}
          className="inline-flex h-7 items-center gap-1.5 rounded border border-cyan-500/30 bg-cyan-500/10 px-2.5 text-xs font-medium text-cyan-300 transition-colors hover:bg-cyan-500/20 disabled:opacity-50 active:scale-[0.98]"
        >
          {isExplaining ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Sparkles className="h-3 w-3" />
          )}
          {cached ? "Regenerate" : "Explain"}
        </button>
      </div>
      {cached ? (
        <RichProse text={cached.summary} dataset={dataset} onSelectNode={onSelectNode} />
      ) : (
        <p className="text-xs text-zinc-500">{emptyHint}</p>
      )}
    </div>
  );
}
