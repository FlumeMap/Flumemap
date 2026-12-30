import type { MouseEvent } from "react";
import { FolderGit2 } from "lucide-react";
import { roleDotClass } from "../rail-taxonomy.js";
import { getModuleImportStats, getShortContentHash } from "../graph-walk.js";
import type { ModuleSummary, PrototypeDataset } from "../types.js";
import {
  formatFrameworkLabel,
  type RepoOverviewMetrics,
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

export const MODULE_FILES_PAGE_SIZE = 50;

export function RepoOverview({
  dataset,
  repoMetrics,
  reviewStatuses,
  hoveredFileId,
  onSelectFileOverview,
  onHoverFile,
}: {
  dataset: PrototypeDataset;
  repoMetrics: RepoOverviewMetrics;
  reviewStatuses: Record<string, ReviewStatus>;
  hoveredFileId?: string | null;
  onSelectFileOverview: (fileId: string) => void;
  onHoverFile?: (fileId: string | null) => void;
}) {
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="border-b border-white/[0.08] px-4 py-3">
        <div className="text-[0.8125rem] font-medium text-zinc-100">{dataset.repoName}</div>
        <div className="mt-0.5 text-[0.6875rem] text-zinc-500">
          {formatFrameworkLabel(dataset.graph.metadata.frameworks)}
        </div>
      </div>
      <SectionHeading title="Repository metrics" />
      <SpecRow label="Files" value={repoMetrics.fileCount} />
      <SpecRow
        label="Imports (internal / total)"
        value={`${repoMetrics.internalImports} / ${repoMetrics.totalImports}`}
      />
      <SpecRow label="Routes" value={repoMetrics.routeCount} />
      <SpecRow label="Reviewed" value={repoMetrics.reviewedCount} />
      <SpecRow label="Flagged" value={repoMetrics.flaggedCount} />
      <SpecRow label="Unclassified" value={repoMetrics.unclassifiedCount} />
      <SectionHeading title="Most depended on" meta={repoMetrics.mostDependedOn.length} />
      {repoMetrics.mostDependedOn.map((item) => (
        <LedgerFileRow
          key={item.file.id}
          label={item.file.id.replace(/^file:/, "")}
          role={item.file.role}
          reviewStatus={reviewStatuses[item.file.id] ?? "unreviewed"}
          count={item.inCount}
          isHovered={hoveredFileId === item.file.id}
          onClick={() => onSelectFileOverview(item.file.id)}
          onMouseEnter={() => onHoverFile?.(item.file.id)}
          onMouseLeave={() => onHoverFile?.(null)}
        />
      ))}
      <SectionHeading title="Reading starts" meta={repoMetrics.readingStarts.length} />
      {repoMetrics.readingStarts.slice(0, 8).map((file) => (
        <LedgerFileRow
          key={file.id}
          label={file.id.replace(/^file:/, "")}
          role={file.role}
          reviewStatus={reviewStatuses[file.id] ?? "unreviewed"}
          badge={file.role}
          isHovered={hoveredFileId === file.id}
          onClick={() => onSelectFileOverview(file.id)}
          onMouseEnter={() => onHoverFile?.(file.id)}
          onMouseLeave={() => onHoverFile?.(null)}
        />
      ))}
    </div>
  );
}

export function ModuleInspector({
  dataset,
  moduleSummary,
  reviewStatuses,
  subTab,
  onSubTabChange,
  moduleFileLimit,
  onShowMoreFiles,
  canGoBack,
  onBack,
  onFocusNode,
  isExpanded,
  onToggleExpand,
  onClose,
  onChangeReviewStatus,
  onSelectEntryPoint,
  onSelectNode,
  getFileRowProps,
  cachedExplanation,
  isExplaining,
  onTriggerExplain,
}: {
  dataset: PrototypeDataset;
  moduleSummary: ModuleSummary;
  reviewStatuses: Record<string, ReviewStatus>;
  subTab: "structure" | "explanation" | "code";
  onSubTabChange: (tab: "structure" | "explanation" | "code") => void;
  moduleFileLimit: number;
  onShowMoreFiles: () => void;
  canGoBack?: boolean;
  onBack?: () => void;
  onFocusNode?: (nodeId: string) => void;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  onClose: () => void;
  onChangeReviewStatus: (nodeId: string, status: ReviewStatus) => void;
  onSelectEntryPoint: (entryPointId: string) => void;
  onSelectNode: (nodeId: string) => void;
  getFileRowProps: (fileId: string) => {
    isHovered: boolean;
    onClick: () => void;
    onMouseEnter: (e: MouseEvent<HTMLElement>) => void;
    onMouseLeave: () => void;
  };
  cachedExplanation: (cacheKey: string) => CachedExplanation | undefined;
  isExplaining: boolean;
  onTriggerExplain: (cacheKey: string, summary: string) => void;
}) {
  const modId = moduleSummary.node.id;
  const folderPath = modId.replace(/^module:/, "");
  const { externalInboundCount, internalImportCount } = getModuleImportStats(dataset, modId);
  const contentHash = getShortContentHash(`${modId}:${moduleSummary.files.map((f) => f.id).join(",")}`);
  const cacheKey = `${modId}@${contentHash}`;
  const roleEntries = Object.entries(moduleSummary.roleCounts).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const summaryText = `${folderPath} groups ${moduleSummary.files.length} files with ${externalInboundCount} external inbound imports and ${internalImportCount} internal imports. ${moduleSummary.entryPoints.length} entry points exposed.`;

  return (
    <div className="flex flex-1 flex-col overflow-y-auto">
      <StickyHeader
        title={folderPath}
        kindLabel="Module"
        canGoBack={canGoBack}
        onBack={onBack}
        onFocus={onFocusNode ? () => onFocusNode(moduleSummary.node.id) : undefined}
        isExpanded={isExpanded}
        onToggleExpand={onToggleExpand}
        onClose={onClose}
      />
      <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-2">
        <span className="flex items-center gap-1.5 text-xs text-zinc-400">
          <FolderGit2 className="h-3.5 w-3.5 text-cyan-400" /> Review
        </span>
        <ReviewStatusControl
          value={reviewStatuses[modId] ?? "unreviewed"}
          onChange={(status) => onChangeReviewStatus(modId, status)}
        />
      </div>
      <UnderlineTabs
        tabs={[
          { id: "structure", label: "Structure" },
          { id: "explanation", label: "Explanation" },
        ]}
        value={subTab === "code" ? "structure" : subTab}
        onChange={onSubTabChange}
      />
      {subTab === "structure" ? (
        <div>
          <SectionHeading title="Module metrics" />
          <SpecRow label="Files" value={moduleSummary.files.length} />
          <SpecRow label="External inbound" value={externalInboundCount} />
          <SpecRow label="Internal imports" value={internalImportCount} />
          <SpecRow label="Entry points" value={moduleSummary.entryPoints.length} />
          <SectionHeading title="Role distribution" meta={roleEntries.length} />
          {roleEntries.map(([role, count]) => (
            <div key={role} className="flex h-8 items-center justify-between border-b border-white/[0.06] px-4 text-xs">
              <span className="flex items-center gap-2 text-zinc-300">
                <span className={`h-1.5 w-1.5 rounded-full ${roleDotClass(role)}`} />
                {role}
              </span>
              <span className="font-mono text-xs tabular-nums text-zinc-400">{count}</span>
            </div>
          ))}
          <SectionHeading title="Files" meta={moduleSummary.files.length} />
          {moduleSummary.files.slice(0, moduleFileLimit).map((file) => (
            <LedgerFileRow
              key={file.id}
              label={file.id.replace(/^file:/, "")}
              role={file.role}
              reviewStatus={reviewStatuses[file.id] ?? "unreviewed"}
              badge={file.role}
              {...getFileRowProps(file.id)}
            />
          ))}
          {moduleSummary.files.length > moduleFileLimit && (
            <button
              type="button"
              onClick={onShowMoreFiles}
              className="w-full border-b border-white/[0.06] px-4 py-2 text-center font-mono text-xs text-zinc-400 transition-colors hover:bg-white/[0.04] hover:text-zinc-200"
            >
              Show {Math.min(MODULE_FILES_PAGE_SIZE, moduleSummary.files.length - moduleFileLimit)} more (
              {moduleSummary.files.length - moduleFileLimit} remaining)
            </button>
          )}
          {moduleSummary.entryPoints.length > 0 && (
            <>
              <SectionHeading title="Entry points" meta={moduleSummary.entryPoints.length} />
              {moduleSummary.entryPoints.map((ep) => (
                <button
                  key={ep.id}
                  type="button"
                  onClick={() => onSelectEntryPoint(ep.id)}
                  className="group flex h-8 w-full items-center justify-between gap-2 border-b border-white/[0.06] px-4 text-left transition-colors hover:bg-white/[0.04] active:scale-[0.98]"
                >
                  <span className="tf-scroll-x-hover min-w-0 font-mono text-xs text-zinc-200">{ep.label ?? ep.id}</span>
                  <span className="shrink-0 font-mono text-xs text-cyan-400">Open Flow</span>
                </button>
              ))}
            </>
          )}
        </div>
      ) : (
        <ExplanationBlock
          contentHash={contentHash}
          cached={cachedExplanation(cacheKey)}
          isExplaining={isExplaining}
          emptyHint="Generate a structural summary for this module."
          dataset={dataset}
          onExplain={() => onTriggerExplain(cacheKey, summaryText)}
          onSelectNode={onSelectNode}
        />
      )}
    </div>
  );
}
