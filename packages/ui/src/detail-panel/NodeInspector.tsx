import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Copy,
  GitFork,
  Terminal,
} from "lucide-react";
import type { Node as GraphNode, UnresolvedReference } from "@flumemap/core/schema";
import type { BlastPathHover } from "../graph-highlight.js";
import { computeBlastRadius } from "../graph-queries.js";
import { StaleSummaryBadge } from "../SummaryCoverageFilter.js";
import { resolveNodeSummary } from "../summary-resolution.js";
import type { PrototypeDataset, ViewMode } from "../types.js";
import { CodeTab } from "./CodeTab.js";
import type { ReviewStatus } from "./helpers.js";
import {
  ReviewStatusControl,
  SectionHeading,
  StickyHeader,
} from "./primitives.js";
import { UnresolvedSection } from "./UnresolvedSection.js";

export function NodeInspector({
  dataset,
  selectedNode,
  activeEntryPointId,
  viewMode,
  reviewStatuses,
  highlightedLine,
  copiedFocus,
  onCopyFocus,
  canGoBack,
  onBack,
  onFocusNode,
  isExpanded,
  onToggleExpand,
  onClose,
  onViewModeChange,
  onChangeReviewStatus,
  onSelectNode,
  onSelectEntryPoint,
  onJumpToRef,
  onHoverNode,
  onHoverFile,
  onHoverBlastTarget,
}: {
  dataset: PrototypeDataset;
  selectedNode: GraphNode;
  activeEntryPointId?: string | null;
  viewMode: ViewMode;
  reviewStatuses: Record<string, ReviewStatus>;
  highlightedLine?: number | null;
  copiedFocus: boolean;
  onCopyFocus: () => void;
  canGoBack?: boolean;
  onBack?: () => void;
  onFocusNode?: (nodeId: string) => void;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  onClose: () => void;
  onViewModeChange: (mode: ViewMode) => void;
  onChangeReviewStatus: (nodeId: string, status: ReviewStatus) => void;
  onSelectNode: (nodeId: string) => void;
  onSelectEntryPoint?: (entryPointId: string) => void;
  onJumpToRef?: (ref: UnresolvedReference) => void;
  onHoverNode?: (nodeId: string | null) => void;
  onHoverFile?: (fileId: string | null) => void;
  onHoverBlastTarget?: (hover: BlastPathHover | null) => void;
}) {
  const fnMeta = selectedNode.kind === "function" ? dataset.functionMeta[selectedNode.id] : undefined;
  const resolvedFnSummary =
    selectedNode.kind === "function"
      ? resolveNodeSummary({
          node: selectedNode,
          entries: dataset.summaries?.entries ?? {},
          freshnessOverride: dataset.summaryFreshness?.[selectedNode.id],
          jsdoc: fnMeta?.jsdoc ?? selectedNode.jsdoc,
          fallback: fnMeta?.deterministicFallback ?? "Function node",
        })
      : null;
  const title =
    selectedNode.kind === "function"
      ? (fnMeta?.name ?? selectedNode.id.split("#")[1] ?? selectedNode.id)
      : selectedNode.id.replace(/^(module|file|entry):/, "");
  const blast = computeBlastRadius(dataset, selectedNode.id);
  const unresolvedHere = (dataset.graph.unresolved ?? []).filter((u) => u.from === selectedNode.id);
  const isCycleMember = dataset.issues.some((i) => i.kind === "cycle" && i.cyclePath.includes(selectedNode.id));

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <StickyHeader
        title={title}
        kindLabel={selectedNode.kind === "entry_point" ? "Entry" : "Function"}
        canGoBack={canGoBack}
        onBack={onBack}
        onFocus={onFocusNode ? () => onFocusNode(selectedNode.id) : undefined}
        isExpanded={isExpanded}
        onToggleExpand={onToggleExpand}
        onClose={onClose}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-2">
        {(Boolean(activeEntryPointId) ||
          selectedNode.kind === "function" ||
          selectedNode.kind === "entry_point") && (
          <div className="inline-flex rounded border border-white/[0.08] bg-white/[0.02] p-0.5">
            {(["plain", "code"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onViewModeChange(mode)}
                className={`rounded-sm px-2 py-0.5 text-xs font-medium transition-colors active:scale-[0.98] ${viewMode === mode ? "bg-white/[0.08] text-zinc-100" : "text-zinc-500 hover:text-zinc-300"}`}
              >
                {mode === "plain" ? "Plain" : "Code"}
              </button>
            ))}
          </div>
        )}
        <ReviewStatusControl
          value={reviewStatuses[selectedNode.id] ?? "unreviewed"}
          onChange={(status) => onChangeReviewStatus(selectedNode.id, status)}
        />
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="border-b border-white/[0.08] px-4 py-3 text-xs">
          {viewMode === "plain" ? (
            <div className="flex items-start justify-between gap-2">
              <p className="text-[0.8125rem] leading-relaxed text-zinc-300">
                {resolvedFnSummary
                  ? resolvedFnSummary.text
                  : selectedNode.kind === "entry_point"
                    ? `Entry point ${selectedNode.label ?? title}`
                    : "Function node"}
              </p>
              {resolvedFnSummary?.isStale && <StaleSummaryBadge testId="summary-stale-badge" />}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="space-y-1.5">
                {selectedNode.kind === "function" && (
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[0.6875rem] tabular-nums text-zinc-500">
                    {selectedNode.startLine && (
                      <span>
                        {selectedNode.parentId?.replace(/^file:/, "")}:{selectedNode.startLine}-{selectedNode.endLine}
                      </span>
                    )}
                    {selectedNode.parentId && dataset.allNodesById[selectedNode.parentId]?.kind === "file" && (
                      <span className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-[0.625rem] text-zinc-300">
                        {(dataset.allNodesById[selectedNode.parentId] as { role: string }).role}
                      </span>
                    )}
                  </div>
                )}
                <code className="tf-scroll-x-hover block pb-0.5 font-mono text-xs text-cyan-300">
                  {fnMeta?.signature ?? title}
                </code>
                {fnMeta?.jsdoc && (
                  <p className="whitespace-pre-wrap font-mono text-[0.6875rem] leading-relaxed text-zinc-400">
                    {fnMeta.jsdoc}
                  </p>
                )}
              </div>
              {selectedNode.kind === "function" && selectedNode.parentId && (
                <div className="-mx-4 -mb-3 flex max-h-[360px] flex-col border-t border-white/[0.08]">
                  <CodeTab
                    dataset={dataset}
                    sourceNodeId={selectedNode.id}
                    relPath={selectedNode.parentId.replace(/^file:/, "")}
                    startLine={selectedNode.startLine}
                    endLine={selectedNode.endLine}
                    highlightedLine={highlightedLine}
                    onSelectNode={onSelectNode}
                    onHoverNode={onHoverNode}
                    onHoverFile={onHoverFile}
                    onHoverBlastTarget={onHoverBlastTarget}
                  />
                </div>
              )}
            </div>
          )}
        </div>
        <SectionHeading title="Blast radius" meta={`${blast.upstream.length} up · ${blast.downstream.length} down`} />
        {(
          [
            { label: "Callers", direction: "upstream", ids: blast.upstream, Icon: ArrowUpRight },
            { label: "Dependencies", direction: "downstream", ids: blast.downstream, Icon: ArrowDownRight },
          ] as const
        ).map(
          ({ label, direction, ids, Icon }) =>
            ids.length > 0 && (
              <div key={label} className="border-b border-white/[0.06] px-4 py-2">
                <div className="mb-1.5 flex items-center gap-1 text-[0.6875rem] text-zinc-500">
                  <Icon className="h-3 w-3" /> {label}
                </div>
                <div className="flex flex-wrap gap-1">
                  {ids.map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        onHoverBlastTarget?.(null);
                        onSelectNode(id);
                      }}
                      onMouseEnter={() =>
                        onHoverBlastTarget?.({ fromId: selectedNode.id, toId: id, direction })
                      }
                      onMouseLeave={() => onHoverBlastTarget?.(null)}
                      className="rounded border border-white/[0.08] px-1.5 py-0.5 font-mono text-xs text-zinc-300 transition-colors hover:border-cyan-400/50 active:scale-[0.98]"
                    >
                      {id.includes("#") ? id.split("#")[1] : id.replace("entry:", "")}
                    </button>
                  ))}
                </div>
              </div>
            ),
        )}
        <UnresolvedSection
          items={unresolvedHere}
          dataset={dataset}
          onJumpToRef={onJumpToRef}
          onSelectEntryPoint={onSelectEntryPoint}
        />
        {isCycleMember && (
          <div className="flex items-start gap-2 border-b border-amber-500/20 bg-amber-500/5 px-4 py-2.5 text-xs text-amber-200">
            <GitFork className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <div>
              <div className="font-medium">Cycle Member</div>
              <div className="text-xs text-amber-300/80">
                Participates in a mutual recursion loop; back-edge routed in amber.
              </div>
            </div>
          </div>
        )}
      </div>
      <div className="border-t border-white/[0.08] p-3">
        <button
          type="button"
          onClick={onCopyFocus}
          className="flex h-8 w-full items-center justify-center gap-2 rounded border border-cyan-500/30 bg-cyan-500/10 px-3 text-[0.8125rem] font-medium text-cyan-200 transition-colors hover:bg-cyan-500/20 active:scale-[0.98]"
        >
          {copiedFocus ? (
            <>
              <Check className="h-3.5 w-3.5" /> Focus staged (copied)
            </>
          ) : (
            <>
              <Terminal className="h-3.5 w-3.5" /> Focus in Antigravity{" "}
              <Copy className="ml-auto h-3 w-3 opacity-60" />
            </>
          )}
        </button>
      </div>
    </div>
  );
}
