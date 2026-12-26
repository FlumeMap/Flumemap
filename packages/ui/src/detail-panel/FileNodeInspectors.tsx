import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Copy,
  GitFork,
  Terminal,
} from "lucide-react";
import { extractSymbolFromNodeId, type FileNode, type FunctionNode, type Node as GraphNode } from "@flumemap/core/schema";
import type { BlastPathHover } from "../graph-highlight.js";
import { computeBlastRadius, projectFileEdges } from "../graph-queries.js";
import {
  getFileExtensionLabel,
  getFileLocEstimate,
  getShortContentHash,
  walkFileGraph,
  type WalkDirection,
} from "../graph-walk.js";
import { buildFileFallback, resolveNodeSummary } from "../summary-resolution.js";
import type { PrototypeDataset, ViewMode } from "../types.js";
import { EDITABLE_FILE_ROLES, type ReviewStatus } from "./helpers.js";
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
  canGoBack,
  onBack,
  onClose,
  onChangeFileRole,
  onChangeReviewStatus,
  onSelectNode,
  getFileRowProps,
  cachedExplanation,
  isExplaining,
  onTriggerExplain,
}: {
  dataset: PrototypeDataset;
  fileNode: FileNode;
  viewMode?: ViewMode;
  reviewStatuses: Record<string, ReviewStatus>;
  subTab: "structure" | "explanation";
  onSubTabChange: (tab: "structure" | "explanation") => void;
  walkDirection: WalkDirection;
  onWalkDirectionChange: (direction: WalkDirection) => void;
  canGoBack?: boolean;
  onBack?: () => void;
  onClose: () => void;
  onChangeFileRole: (fileId: string, role: string) => void;
  onChangeReviewStatus: (nodeId: string, status: ReviewStatus) => void;
  onSelectNode: (nodeId: string) => void;
  getFileRowProps: (fileId: string) => {
    isHovered: boolean;
    onClick: () => void;
    onMouseEnter: () => void;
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
      <StickyHeader title={relPath} kindLabel="File" canGoBack={canGoBack} onBack={onBack} onClose={onClose} />
      {viewMode === "plain" && (
        <div className="border-b border-white/[0.08] px-4 py-2.5">
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs leading-relaxed text-zinc-300">
              {resolvedFileSummary.text}
            </p>
            {resolvedFileSummary.isStale && (
              <span
                data-testid="summary-stale-badge"
                title="Cached summary does not match current source hash"
                className="shrink-0 rounded border border-white/[0.12] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[0.625rem] text-zinc-400"
              >
                stale
              </span>
            )}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-2">
        <label className="flex items-center gap-1.5 text-xs text-zinc-400">
          Role
          <select
            value={fileNode.role}
            onChange={(e) => onChangeFileRole(fileNode.id, e.target.value)}
            className="h-6 rounded border border-white/[0.08] bg-[#12151c] px-1.5 font-mono text-xs text-zinc-200 focus:border-emerald-400/50 focus:outline-none"
          >
            {EDITABLE_FILE_ROLES.map((role) => (
              <option key={role} value={role}>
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
        ]}
        value={subTab}
        onChange={onSubTabChange}
      />
      {subTab === "structure" ? (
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
                  className="group flex h-8 w-full items-center justify-between gap-2 border-b border-white/[0.06] px-4 text-left transition-colors hover:bg-white/[0.04] active:scale-[0.98]"
                >
                  <span className="tf-scroll-x-hover min-w-0 font-mono text-xs text-zinc-200">{fnName}</span>
                  {lineRange && (
                    <span className="shrink-0 font-mono text-[0.6875rem] tabular-nums text-zinc-500">
                      {lineRange}
                    </span>
                  )}
                </button>
              );
            })
          )}
          <div className="flex h-9 items-center gap-2 border-b border-white/[0.08] bg-white/[0.02] px-4">
            <button
              type="button"
              onClick={() => onWalkDirectionChange("inbound")}
              className={`text-xs font-medium transition-colors ${walkDirection === "inbound" ? "text-emerald-300" : "text-zinc-500 hover:text-zinc-300"}`}
            >
              Blast Radius ({inboundWalk.step1.length + inboundWalk.step2.length})
            </button>
            <span className="text-zinc-700">/</span>
            <button
              type="button"
              onClick={() => onWalkDirectionChange("outbound")}
              className={`text-xs font-medium transition-colors ${walkDirection === "outbound" ? "text-emerald-300" : "text-zinc-500 hover:text-zinc-300"}`}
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
          <UnresolvedSection items={unresolvedHere} />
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

export function NodeInspector({
  dataset,
  selectedNode,
  activeEntryPointId,
  viewMode,
  reviewStatuses,
  copiedFocus,
  onCopyFocus,
  canGoBack,
  onBack,
  onClose,
  onViewModeChange,
  onChangeReviewStatus,
  onSelectNode,
  onHoverBlastTarget,
}: {
  dataset: PrototypeDataset;
  selectedNode: GraphNode;
  activeEntryPointId?: string | null;
  viewMode: ViewMode;
  reviewStatuses: Record<string, ReviewStatus>;
  copiedFocus: boolean;
  onCopyFocus: () => void;
  canGoBack?: boolean;
  onBack?: () => void;
  onClose: () => void;
  onViewModeChange: (mode: ViewMode) => void;
  onChangeReviewStatus: (nodeId: string, status: ReviewStatus) => void;
  onSelectNode: (nodeId: string) => void;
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
              {resolvedFnSummary?.isStale && (
                <span
                  data-testid="summary-stale-badge"
                  title="Cached summary does not match current source hash"
                  className="shrink-0 rounded border border-white/[0.12] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[0.625rem] text-zinc-400"
                >
                  stale
                </span>
              )}
            </div>
          ) : (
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
              <code className="tf-scroll-x-hover block pb-0.5 font-mono text-xs text-emerald-300">
                {fnMeta?.signature ?? title}
              </code>
              {fnMeta?.jsdoc && (
                <p className="whitespace-pre-wrap font-mono text-[0.6875rem] leading-relaxed text-zinc-400">
                  {fnMeta.jsdoc}
                </p>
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
                      className="rounded border border-white/[0.08] px-1.5 py-0.5 font-mono text-xs text-zinc-300 transition-colors hover:border-emerald-400/50 active:scale-[0.98]"
                    >
                      {id.includes("#") ? id.split("#")[1] : id.replace("entry:", "")}
                    </button>
                  ))}
                </div>
              </div>
            ),
        )}
        <UnresolvedSection items={unresolvedHere} />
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
          className="flex h-8 w-full items-center justify-center gap-2 rounded border border-emerald-500/30 bg-emerald-500/10 px-3 text-[0.8125rem] font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20 active:scale-[0.98]"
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
