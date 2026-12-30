import type { MouseEvent as ReactMouseEvent } from "react";
import {
  extractSymbolFromNodeId,
  type FileNode,
  type FunctionNode,
  type UnresolvedReference,
} from "@flumemap/core/schema";
import type { BlastPathHover } from "../graph-highlight.js";
import { projectFileEdges } from "../graph-queries.js";
import {
  getFileExtensionLabel,
  getFileLocEstimate,
  getShortContentHash,
  walkFileGraph,
  type WalkDirection,
} from "../graph-walk.js";
import { StaleSummaryBadge } from "../SummaryCoverageFilter.js";
import { buildFileFallback, resolveNodeSummary } from "../summary-resolution.js";
import type { PrototypeDataset, ViewMode } from "../types.js";
import { CodeTab } from "./CodeTab.js";
import {
  countIssuesByFunction,
  EDITABLE_FILE_ROLES,
  type ReviewStatus,
} from "./helpers.js";
import {
  ExplanationBlock,
  LedgerFileRow,
  ReviewStatusControl,
  SectionHeading,
  SpecRow,
  StickyHeader,
  UnderlineTabs,
  type CachedExplanation,
} from "./primitives.js";
import { UnresolvedSection } from "./UnresolvedSection.js";

export function FileInspector({
  dataset,
  fileNode,
  viewMode = "plain",
  reviewStatuses,
  subTab,
  onSubTabChange,
  walkDirection,
  onWalkDirectionChange,
  highlightedLine,
  canGoBack,
  onBack,
  onFocusNode,
  isExpanded,
  onToggleExpand,
  onClose,
  onChangeFileRole,
  onChangeReviewStatus,
  onSelectNode,
  onSelectEntryPoint,
  onJumpToRef,
  onHoverNode,
  onHoverFile,
  onHoverBlastTarget,
  onHoverPopover,
  onHidePopover,
  getFileRowProps,
  cachedExplanation,
  isExplaining,
  onTriggerExplain,
}: {
  dataset: PrototypeDataset;
  fileNode: FileNode;
  viewMode?: ViewMode;
  reviewStatuses: Record<string, ReviewStatus>;
  subTab: "structure" | "explanation" | "code";
  onSubTabChange: (tab: "structure" | "explanation" | "code") => void;
  walkDirection: WalkDirection;
  onWalkDirectionChange: (direction: WalkDirection) => void;
  highlightedLine?: number | null;
  canGoBack?: boolean;
  onBack?: () => void;
  onFocusNode?: (nodeId: string) => void;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  onClose: () => void;
  onChangeFileRole: (fileId: string, role: string) => void;
  onChangeReviewStatus: (nodeId: string, status: ReviewStatus) => void;
  onSelectNode: (nodeId: string) => void;
  onSelectEntryPoint?: (entryPointId: string) => void;
  onJumpToRef?: (ref: UnresolvedReference) => void;
  onHoverNode?: (nodeId: string | null) => void;
  onHoverFile?: (fileId: string | null) => void;
  onHoverBlastTarget?: (hover: BlastPathHover | null) => void;
  onHoverPopover?: (nodeId: string, event: ReactMouseEvent<HTMLElement>) => void;
  onHidePopover?: () => void;
  getFileRowProps: (fileId: string) => {
    isHovered: boolean;
    onClick: () => void;
    onMouseEnter: (event: ReactMouseEvent<HTMLElement>) => void;
    onMouseLeave: () => void;
  };
  cachedExplanation: (cacheKey: string) => CachedExplanation | undefined;
  isExplaining: boolean;
  onTriggerExplain: (cacheKey: string, summary: string) => void;
}) {
  const relPath = fileNode.id.replace(/^file:/, "");
  const folderPath = fileNode.parentId?.replace(/^module:/, "") ?? "root";
  const { loc, isEstimated } = getFileLocEstimate(dataset, fileNode.id);
  const contentHash = getShortContentHash(fileNode.id, fileNode.hash);
  const cacheKey = `${fileNode.id}@${contentHash}`;
  const inboundWalk = walkFileGraph({ dataset, startFileId: fileNode.id, direction: "inbound", maxDepth: 2 });
  const outboundWalk = walkFileGraph({ dataset, startFileId: fileNode.id, direction: "outbound", maxDepth: 2 });
  const activeWalk = walkDirection === "inbound" ? inboundWalk : outboundWalk;
  const unresolvedHere = (dataset.graph.unresolved ?? []).filter(
    (u) => u.from === fileNode.id || u.from.includes(relPath),
  );
  const neighbors = Array.from(
    new Map([...inboundWalk.step1, ...outboundWalk.step1].map((item) => [item.fileId, item])).values(),
  );
  const routeCount = dataset.entryPoints.filter((ep) => ep.parentId === fileNode.id).length;
  const functionsInFile = dataset.graph.nodes
    .filter((n): n is FunctionNode => n.kind === "function" && n.parentId === fileNode.id)
    .sort((a, b) => (a.startLine ?? 0) - (b.startLine ?? 0));
  const fnIssueCounts = countIssuesByFunction(dataset, fileNode.id);
  const calledSymbolsByPair = new Map<string, string[]>();
  for (const { edge, fromFileId: fromFile, toFileId: toFile } of projectFileEdges(
    dataset.allNodesById,
    dataset.graph.edges,
    { kind: "calls" },
  )) {
    if (fromFile !== fileNode.id && toFile !== fileNode.id) continue;
    const sym = dataset.functionMeta[edge.to]?.name ?? extractSymbolFromNodeId(edge.to);
    if (!sym) continue;
    const key = `${fromFile}->${toFile}`;
    const list = calledSymbolsByPair.get(key) ?? [];
    if (!list.includes(sym)) list.push(sym);
    calledSymbolsByPair.set(key, list);
  }
  const formatCalledHint = (neighborId: string, depth: number): string | undefined => {
    if (depth !== 1) return undefined;
    const key = walkDirection === "outbound" ? `${fileNode.id}->${neighborId}` : `${neighborId}->${fileNode.id}`;
    const syms = calledSymbolsByPair.get(key);
    if (!syms || syms.length === 0) return undefined;
    return syms.length > 2 ? `${syms.slice(0, 2).join(", ")} +${syms.length - 2}` : syms.join(", ");
  };
  const summaryText = `${relPath} is a ${fileNode.role} file in ${folderPath}. It imports ${outboundWalk.step1.length} local files and is imported by ${inboundWalk.step1.length} direct callers.${routeCount > 0 ? ` Handles ${routeCount} route entry points.` : ""}`;
  const resolvedFileSummary = resolveNodeSummary({
    node: fileNode,
    entries: dataset.summaries?.entries ?? {},
    freshnessOverride: dataset.summaryFreshness?.[fileNode.id],
    fallback: buildFileFallback(fileNode),
  });

  return (
    <div className="flex flex-1 flex-col overflow-y-auto">
      <StickyHeader
        title={relPath}
        kindLabel="File"
        canGoBack={canGoBack}
        onBack={onBack}
        onFocus={onFocusNode ? () => onFocusNode(fileNode.id) : undefined}
        isExpanded={isExpanded}
        onToggleExpand={onToggleExpand}
        onClose={onClose}
      />
      {viewMode === "plain" && (
        <div className="border-b border-white/[0.08] px-4 py-2.5">
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs leading-relaxed text-zinc-300">
              {resolvedFileSummary.text}
            </p>
            {resolvedFileSummary.isStale && <StaleSummaryBadge testId="summary-stale-badge" />}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-2">
        <label className="flex items-center gap-1.5 text-xs text-zinc-400">
          Role
          <select
            value={fileNode.role}
            onChange={(e) => onChangeFileRole(fileNode.id, e.target.value)}
            className="h-6 rounded border border-white/[0.08] bg-[#12151c] px-1.5 font-mono text-xs text-zinc-200 focus:border-cyan-400/50 focus:outline-none"
          >
            {EDITABLE_FILE_ROLES.map((role) => (
              <option key={role} value={role} className="bg-[#12151c] text-zinc-200">
                {role}
              </option>
            ))}
          </select>
        </label>
        <ReviewStatusControl
          value={reviewStatuses[fileNode.id] ?? "unreviewed"}
          onChange={(status) => onChangeReviewStatus(fileNode.id, status)}
        />
      </div>
      <UnderlineTabs
        tabs={[
          { id: "structure", label: "Structure" },
          { id: "explanation", label: "Explanation" },
          { id: "code", label: "Code" },
        ]}
        value={subTab}
        onChange={onSubTabChange}
      />
      {subTab === "code" ? (
        <CodeTab
          dataset={dataset}
          sourceNodeId={fileNode.id}
          relPath={relPath}
          highlightedLine={highlightedLine}
          onSelectNode={onSelectNode}
          onHoverNode={onHoverNode}
          onHoverFile={onHoverFile}
          onHoverBlastTarget={onHoverBlastTarget}
        />
      ) : subTab === "structure" ? (
        <div>
          <SectionHeading title="File specifications" />
          <SpecRow label="Folder" value={folderPath} />
          <SpecRow label="Type" value={getFileExtensionLabel(relPath)} />
          <SpecRow label="Lines" value={`${isEstimated ? "~" : ""}${loc}`} />
          <SpecRow label="Imports" value={outboundWalk.step1.length} />
          <SpecRow label="Imported by" value={inboundWalk.step1.length} />
          <SpecRow label="Hash" value={contentHash} />
          <SectionHeading title="Functions in file" meta={functionsInFile.length} />
          {functionsInFile.length === 0 ? (
            <div className="border-b border-white/[0.06] px-4 py-2.5 text-xs text-zinc-500">
              No functions indexed.
            </div>
          ) : (
            functionsInFile.map((fn) => {
              const fnName = dataset.functionMeta[fn.id]?.name ?? fn.id.split("#")[1] ?? fn.id;
              const issueCount = fnIssueCounts.get(fn.id) ?? 0;
              const lineRange =
                fn.startLine !== undefined
                  ? fn.endLine
                    ? `${fn.startLine}-${fn.endLine}`
                    : `${fn.startLine}`
                  : undefined;
              return (
                <button
                  key={fn.id}
                  type="button"
                  onClick={() => onSelectNode(fn.id)}
                  onMouseEnter={(e) => onHoverPopover?.(fn.id, e)}
                  onMouseLeave={() => onHidePopover?.()}
                  className="group flex h-8 w-full items-center justify-between gap-2 border-b border-white/[0.06] px-4 text-left transition-colors hover:bg-white/[0.04] active:scale-[0.98]"
                >
                  <span className="tf-scroll-x-hover min-w-0 font-mono text-xs text-zinc-200">{fnName}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {issueCount > 0 && (
                      <span
                        data-testid="fn-issue-count"
                        title={`${issueCount} issue${issueCount === 1 ? "" : "s"}`}
                        className="rounded border border-amber-500/30 bg-amber-500/10 px-1 py-0.5 font-mono text-[0.625rem] tabular-nums leading-none text-amber-300"
                      >
                        {issueCount}
                      </span>
                    )}
                    {lineRange && (
                      <span className="font-mono text-[0.6875rem] tabular-nums text-zinc-500">
                        {lineRange}
                      </span>
                    )}
                  </span>
                </button>
              );
            })
          )}
          <div className="flex h-9 items-center gap-2 border-b border-white/[0.08] bg-white/[0.02] px-4">
            <button
              type="button"
              onClick={() => onWalkDirectionChange("inbound")}
              className={`text-xs font-medium transition-colors ${walkDirection === "inbound" ? "text-cyan-300" : "text-zinc-500 hover:text-zinc-300"}`}
            >
              Blast Radius ({inboundWalk.step1.length + inboundWalk.step2.length})
            </button>
            <span className="text-zinc-700">/</span>
            <button
              type="button"
              onClick={() => onWalkDirectionChange("outbound")}
              className={`text-xs font-medium transition-colors ${walkDirection === "outbound" ? "text-cyan-300" : "text-zinc-500 hover:text-zinc-300"}`}
            >
              Dependency Chain ({outboundWalk.step1.length + outboundWalk.step2.length})
            </button>
          </div>
          {activeWalk.step1.length === 0 && activeWalk.step2.length === 0 ? (
            <div className="border-b border-white/[0.06] px-4 py-3 text-xs text-zinc-500">
              No {walkDirection === "inbound" ? "inbound callers" : "outbound imports"} recorded.
            </div>
          ) : (
            <>
              {[...activeWalk.step1, ...activeWalk.step2].map((entry) => (
                <LedgerFileRow
                  key={`d${entry.depth}-${entry.fileId}`}
                  label={entry.relPath}
                  role={entry.role}
                  badge={entry.depth === 1 ? (entry.badges[0] ?? "1-hop") : "2-hop"}
                  hint={formatCalledHint(entry.fileId, entry.depth)}
                  count={entry.edgeCount}
                  {...getFileRowProps(entry.fileId)}
                />
              ))}
              {activeWalk.furtherOutCount > 0 && (
                <div className="border-b border-white/[0.06] px-4 py-1.5 font-mono text-[0.6875rem] tabular-nums text-zinc-500">
                  +{activeWalk.furtherOutCount} further out beyond 2 hops
                </div>
              )}
            </>
          )}
          <UnresolvedSection
            items={unresolvedHere}
            dataset={dataset}
            onJumpToRef={onJumpToRef}
            onSelectEntryPoint={onSelectEntryPoint}
          />
        </div>
      ) : (
        <div>
          <ExplanationBlock
            contentHash={contentHash}
            cached={cachedExplanation(cacheKey)}
            isExplaining={isExplaining}
            emptyHint={`Generate a structural explanation for ${relPath}.`}
            dataset={dataset}
            onExplain={() => onTriggerExplain(cacheKey, summaryText)}
            onSelectNode={onSelectNode}
          />
          <SectionHeading title="Neighbor files" meta={neighbors.length} />
          {neighbors.map((entry) => (
            <LedgerFileRow
              key={entry.fileId}
              label={entry.relPath}
              role={entry.role}
              reviewStatus={reviewStatuses[entry.fileId] ?? "unreviewed"}
              count={entry.edgeCount}
              {...getFileRowProps(entry.fileId)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export { NodeInspector } from "./NodeInspector.js";
