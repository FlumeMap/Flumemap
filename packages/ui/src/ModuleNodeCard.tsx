import type { FocusTone } from "@flumemap/core";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type WheelEvent } from "react";
import { Position, useUpdateNodeInternals, type NodeProps } from "@xyflow/react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Folder,
  FolderGit2,
  RefreshCw,
} from "lucide-react";
import { HiddenHandle } from "./CustomNodes.js";
import { FOCUS_TONE_STYLES } from "./focus-transport.js";
import type { ExpandedScrollWindow } from "./graph-highlight.js";
import { isRowDimmedByFocus } from "./node-focus.js";
import { matchesRailFilter, roleDotClass } from "./rail-taxonomy.js";
import { COVERAGE_CARD_STYLES } from "./SummaryCoverageFilter.js";
import type { SummaryCoverageFilter } from "./summary-resolution.js";
import type { ModuleSummary } from "./types.js";

const VISIBLE_ROWS = 10;
const ROLE_ORDER = ["api_endpoint", "service", "repository", "utility", "config"] as const;

interface ModuleNodeData {
  module: ModuleSummary;
  inCount: number;
  outCount: number;
  fileInOut: Record<string, { inCount: number; outCount: number }>;
  isSelected?: boolean;
  isHovered?: boolean;
  isExpanded: boolean;
  isDimmed?: boolean;
  dimmedByCoverage?: boolean;
  summaryCoverageFilter?: SummaryCoverageFilter;
  coverageMatchedFileIds?: ReadonlySet<string>;
  hasActiveFocus?: boolean;
  focusTone?: FocusTone | null;
  focusFileTones?: Record<string, FocusTone>;
  selectedNodeId?: string | null;
  hoveredFileId?: string | null;
  edgeHighlightFileIds?: string[];
  activeRoleFilter: string | null;
  onSelectFile?: (fileId: string) => void;
  onHoverFile?: (fileId: string | null) => void;
  onContextMenuFile?: (fileId: string, clientX: number, clientY: number) => void;
  onCollapse?: () => void;
  onScrollWindowChange?: (window: ExpandedScrollWindow) => void;
}

export const ModuleNodeCard = memo(function ModuleNodeCard({ data }: NodeProps) {
  const {
    module,
    inCount,
    outCount,
    fileInOut,
    isSelected,
    isHovered,
    isExpanded,
    isDimmed,
    dimmedByCoverage = false,
    summaryCoverageFilter = "all",
    coverageMatchedFileIds,
    hasActiveFocus = false,
    focusTone = null,
    focusFileTones,
    selectedNodeId,
    hoveredFileId,
    edgeHighlightFileIds = [],
    activeRoleFilter,
    onSelectFile,
    onHoverFile,
    onContextMenuFile,
    onCollapse,
    onScrollWindowChange,
  } = data as unknown as ModuleNodeData;

  const updateNodeInternals = useUpdateNodeInternals();
  const rafRef = useRef<number | null>(null);
  const [scrollOffset, setScrollOffset] = useState(0);

  const maxOffset = Math.max(0, module.files.length - VISIBLE_ROWS);
  const effectiveOffset = Math.min(scrollOffset, maxOffset);
  const aboveCount = isExpanded ? effectiveOffset : 0;
  const belowCount = isExpanded
    ? Math.max(0, module.files.length - effectiveOffset - VISIBLE_ROWS)
    : 0;

  const displayedFiles = useMemo(() => {
    if (!isExpanded) return module.files.slice(0, 6);
    if (module.files.length <= VISIBLE_ROWS) return module.files;
    return module.files.slice(effectiveOffset, effectiveOffset + VISIBLE_ROWS);
  }, [isExpanded, module.files, effectiveOffset]);

  const roleSegments = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of module.files) {
      counts.set(f.role, (counts.get(f.role) ?? 0) + 1);
    }
    const total = module.files.length || 1;
    return ROLE_ORDER.flatMap((role) => {
      const count = counts.get(role) ?? 0;
      return count > 0
        ? [{ role, pct: (count / total) * 100, color: roleDotClass(role) }]
        : [];
    });
  }, [module.files]);

  // Keep selected file visible inside the discrete scroll window when expanded.
  useEffect(() => {
    if (!isExpanded || !selectedNodeId) return;
    const idx = module.files.findIndex((f) => f.id === selectedNodeId);
    if (idx === -1) return;
    setScrollOffset((prev) => {
      const clampedPrev = Math.min(prev, maxOffset);
      if (idx < clampedPrev) return idx;
      if (idx >= clampedPrev + VISIBLE_ROWS) return idx - VISIBLE_ROWS + 1;
      return clampedPrev;
    });
  }, [isExpanded, selectedNodeId, module.files, maxOffset]);

  useEffect(() => {
    if (isExpanded) {
      const aboveFileIds = new Set(
        module.files.slice(0, effectiveOffset).map((f) => f.id),
      );
      const visibleFileIds = new Set(displayedFiles.map((f) => f.id));
      const belowFileIds = new Set(
        module.files.slice(effectiveOffset + VISIBLE_ROWS).map((f) => f.id),
      );
      onScrollWindowChange?.({
        moduleId: module.node.id,
        aboveFileIds,
        visibleFileIds,
        belowFileIds,
      });
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
    }
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      updateNodeInternals(module.node.id);
    });
  }, [
    isExpanded,
    effectiveOffset,
    displayedFiles,
    module.files,
    module.node.id,
    onScrollWindowChange,
    updateNodeInternals,
  ]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const handleWheel = useCallback(
    (e: WheelEvent<HTMLDivElement>) => {
      if (!isExpanded || module.files.length <= VISIBLE_ROWS) return;
      e.stopPropagation();
      if (e.deltaY === 0) return;
      const step = e.deltaY > 0 ? 1 : -1;
      setScrollOffset((prev) => Math.min(Math.max(0, prev + step), maxOffset));
    },
    [isExpanded, module.files.length, maxOffset],
  );

  const isDirectGroup = Boolean(module.isDirectFilesGroup);
  const matchingRoleCount =
    activeRoleFilter !== null
      ? module.files.filter((f) => matchesRailFilter(f, activeRoleFilter)).length
      : 0;
  const hasMatchingRole = !activeRoleFilter || matchingRoleCount > 0;
  const hasHiddenFiles = module.files.length > 6;
  const fileCountLabel = `${module.files.length} ${module.files.length === 1 ? "file" : "files"}`;
  const ioCounts = (
    <>
      <span className="inline-flex items-center gap-0.5 text-cyan-400" title="Inbound imports">
        <ArrowDownLeft className="h-3 w-3" />
        {inCount}
      </span>
      <span className="inline-flex items-center gap-0.5 text-amber-400" title="Outbound imports">
        <ArrowUpRight className="h-3 w-3" />
        {outCount}
      </span>
    </>
  );
  const matchedBadge =
    activeRoleFilter !== null && matchingRoleCount > 0 ? (
      <span
        title={`${matchingRoleCount} ${matchingRoleCount === 1 ? "file" : "files"} matching ${activeRoleFilter}`}
        className="inline-flex items-center rounded border border-cyan-400/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none tabular-nums text-cyan-300"
      >
        {matchingRoleCount} matched
      </span>
    ) : null;

  const moduleToneStyle = focusTone ? FOCUS_TONE_STYLES[focusTone] : null;
  const hasFocusFileTones = focusFileTones !== undefined && Object.keys(focusFileTones).length > 0;
  const hasHoveredFileInModule =
    hoveredFileId !== null && hoveredFileId !== undefined && module.files.some((f) => f.id === hoveredFileId);
  const isCoverageFiltered = summaryCoverageFilter !== "all";
  const coverageStyle =
    summaryCoverageFilter !== "all" ? COVERAGE_CARD_STYLES[summaryCoverageFilter] : null;
  const isHoveredCoverageSpotlight =
    isCoverageFiltered && hoveredFileId !== null && hoveredFileId !== undefined;
  const moduleMatchedByCoverage = isCoverageFiltered && !dimmedByCoverage;
  const hiddenCoverageMatchCount = useMemo(() => {
    if (isExpanded || !hasHiddenFiles || !isCoverageFiltered) return 0;
    let count = 0;
    for (let i = 6; i < module.files.length; i++) {
      const fileId = module.files[i]!.id;
      if (isHoveredCoverageSpotlight ? fileId === hoveredFileId : coverageMatchedFileIds?.has(fileId)) {
        count += 1;
      }
    }
    return count;
  }, [
    isExpanded,
    hasHiddenFiles,
    isCoverageFiltered,
    isHoveredCoverageSpotlight,
    hoveredFileId,
    coverageMatchedFileIds,
    module.files,
  ]);

  const borderClass = moduleToneStyle
    ? moduleToneStyle.border
    : isSelected || isExpanded
      ? "border-cyan-400/50 bg-accent-surface"
      : moduleMatchedByCoverage && coverageStyle
        ? coverageStyle.border
        : isHovered
          ? "border-white/[0.18]"
          : isDirectGroup
            ? "border-white/[0.08]"
            : "border-white/[0.08] hover:border-white/[0.16]";
  const dimClass = dimmedByCoverage
    ? "opacity-25 hover:opacity-100"
    : !hasMatchingRole || isDimmed
      ? "opacity-55 hover:opacity-100"
      : "";
  const shapeClass = isDirectGroup ? "rounded-t-[10px] rounded-b-none border-0 border-b" : "rounded-md border";
  const headerClass = isDirectGroup ? "bg-white/[0.025]" : "border-b border-white/[0.08] bg-white/[0.02] px-3 py-2";
  const headerRowClass = isDirectGroup ? "gap-3 px-3.5 pt-2.5 pb-2" : "gap-2";
  const barClass = isDirectGroup ? "" : "mt-1.5 rounded-full";
  const topBarClass = moduleToneStyle
    ? moduleToneStyle.bar
    : isSelected || isExpanded
      ? "bg-cyan-400"
      : coverageStyle?.bar;

  return (
    <div
      data-focus-tone={focusTone ?? undefined}
      className={`relative flex h-full w-full cursor-pointer flex-col overflow-hidden bg-[#0b0d11] transition-[opacity,border-color,background-color] duration-150 ease-out ${shapeClass} ${dimClass} ${borderClass}`}
    >
      {topBarClass && (moduleToneStyle || isSelected || isExpanded || moduleMatchedByCoverage) && (
        <span aria-hidden="true" className={`pointer-events-none absolute inset-x-0 top-0 h-0.5 ${topBarClass}`} />
      )}
      <HiddenHandle id={`${module.node.id}:target:left`} type="target" position={Position.Left} />
      <HiddenHandle id={`${module.node.id}:source:left`} type="source" position={Position.Left} />

      {/* Ledger header strip */}
      <div
        onClick={isExpanded ? (e) => { e.stopPropagation(); onCollapse?.(); } : undefined}
        title={isExpanded ? "Click to collapse folder" : undefined}
        className={`shrink-0 ${headerClass}`}
      >
        <div className={`flex items-center justify-between ${headerRowClass}`}>
          <div className="flex min-w-0 items-center gap-1.5">
            {isDirectGroup ? (
              <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            ) : (
              <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            )}
            <span className={`truncate font-mono text-zinc-100 ${isDirectGroup ? "text-[12.5px] font-semibold" : "text-xs font-medium"}`}>
              {isDirectGroup ? `${module.label}/` : module.label}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isDirectGroup && (
              <span className="tf-lod-detail inline-flex items-center gap-2 font-mono text-[11.5px] tabular-nums text-zinc-400">
                <span>{fileCountLabel}</span>
                {ioCounts}
              </span>
            )}
            {module.cycleCount > 0 && (
              <span
                title="Contains cycle"
                className="tf-lod-detail inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none tabular-nums text-amber-300"
              >
                <RefreshCw className="h-2.5 w-2.5" />
                {module.cycleCount}
              </span>
            )}
            {module.unresolvedCount > 0 && (
              <span
                title={`${module.unresolvedCount} Unresolvable Reference(s)`}
                className="tf-lod-detail inline-flex items-center gap-1 rounded border border-rose-500/35 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none tabular-nums text-rose-300"
              >
                <AlertTriangle className="h-2.5 w-2.5" />
                {module.unresolvedCount}
              </span>
            )}
            {isExpanded && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onCollapse?.(); }}
                className="rounded p-0.5 text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100 active:scale-[0.98]"
                title="Collapse folder"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className={`tf-lod-detail flex h-[2px] w-full overflow-hidden bg-white/[0.06] ${barClass}`}>
          {roleSegments.map((seg) => (
            <span key={seg.role} style={{ width: `${seg.pct}%` }} className={`h-full ${seg.color}`} />
          ))}
        </div>

        {!isDirectGroup ? (
          <div className="tf-lod-detail mt-1 flex items-center justify-between gap-2 font-mono text-[0.6875rem] tabular-nums text-zinc-400">
            <span>{module.files.length} files</span>
            <div className="flex items-center gap-2">
              {ioCounts}
              {matchedBadge}
            </div>
          </div>
        ) : (
          matchedBadge && (
            <div className="tf-lod-detail flex justify-end border-b border-white/[0.06] px-3.5 py-1">{matchedBadge}</div>
          )
        )}
      </div>

      {/* Ledger file rows */}
      <div
        onWheel={isExpanded ? handleWheel : undefined}
        className={isExpanded ? "nowheel min-h-0 flex-1 overflow-hidden" : "flex-1"}
      >
        {isExpanded && module.files.length > VISIBLE_ROWS && (
          <button
            type="button"
            disabled={aboveCount === 0}
            onClick={(e) => {
              e.stopPropagation();
              setScrollOffset((prev) => Math.max(0, prev - 1));
            }}
            className={`relative flex h-6 w-full items-center justify-center gap-1 border-b border-white/[0.06] font-mono text-[0.6875rem] tabular-nums transition-colors ${
              aboveCount === 0
                ? "cursor-default text-zinc-600"
                : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
            }`}
          >
            <HiddenHandle id={`${module.node.id}:above:target:left`} type="target" position={Position.Left} />
            <HiddenHandle id={`${module.node.id}:above:source:left`} type="source" position={Position.Left} />
            <ChevronUp className="tf-lod-detail h-3 w-3" />
            <span className="tf-lod-detail">
              {aboveCount} {aboveCount === 1 ? "file" : "files"} above
            </span>
            <HiddenHandle id={`${module.node.id}:above:target:right`} type="target" position={Position.Right} />
            <HiddenHandle id={`${module.node.id}:above:source:right`} type="source" position={Position.Right} />
          </button>
        )}

        {displayedFiles.map((file) => {
          const fileName = file.id.replace("file:", "").split("/").pop() ?? file.id;
          const dot = roleDotClass(file.role);
          const fileIo = fileInOut[file.id] ?? { inCount: 0, outCount: 0 };
          const dimmed = activeRoleFilter !== null && !matchesRailFilter(file, activeRoleFilter);
          const fileSelected = selectedNodeId === file.id;
          const fileFocusTone = focusFileTones?.[file.id] ?? null;
          const fileToneStyle = fileFocusTone ? FOCUS_TONE_STYLES[fileFocusTone] : null;
          const fileMatchesCoverage =
            isCoverageFiltered && (coverageMatchedFileIds?.has(file.id) ?? false);
          const fileDimmedByCoverage = isCoverageFiltered
            ? isHoveredCoverageSpotlight
              ? hoveredFileId !== file.id
              : !fileMatchesCoverage
            : false;
          const fileHighlightedByCoverage =
            isCoverageFiltered &&
            (isHoveredCoverageSpotlight
              ? hoveredFileId === file.id
              : fileMatchesCoverage);
          const dimmedByFocus = isRowDimmedByFocus({
            rowId: file.id,
            hasRowFocusTone: fileFocusTone !== null,
            containerHasFocusTone: focusTone !== null,
            hasContainerRowFocusTones: hasFocusFileTones,
            hasActiveFocus,
            hoveredRowId: hoveredFileId ?? null,
            hasHoveredRowInContainer: hasHoveredFileInModule,
          });
          const edgeLit = edgeHighlightFileIds.includes(file.id);
          const fileHovered = hoveredFileId === file.id || edgeLit;
          const showIo = fileSelected || fileHovered || fileFocusTone !== null;

          return (
            <button
              key={file.id}
              type="button"
              data-focus-tone={fileFocusTone ?? undefined}
              onClick={(e) => {
                e.stopPropagation();
                onSelectFile?.(file.id);
              }}
              onContextMenu={(e) => {
                if (!onContextMenuFile) return;
                e.preventDefault();
                e.stopPropagation();
                onContextMenuFile(file.id, e.clientX, e.clientY);
              }}
              onMouseEnter={() => onHoverFile?.(file.id)}
              onMouseLeave={() => onHoverFile?.(null)}
              className={`group relative flex w-full items-center justify-between gap-2 border-b border-white/[0.06] px-3 text-left font-mono text-xs transition-[opacity,color,background-color] duration-150 last:border-b-0 ${
                isExpanded ? "h-7 shrink-0" : "h-[1.625rem]"
              } ${
                fileToneStyle
                  ? fileToneStyle.row
                  : fileSelected
                    ? "bg-cyan-500/15 text-cyan-200"
                    : fileHighlightedByCoverage && coverageStyle
                      ? coverageStyle.row
                      : fileHovered
                        ? "bg-cyan-500/10 text-cyan-200"
                        : "hover:bg-white/[0.04]"
              } ${
                fileDimmedByCoverage
                  ? "opacity-25 hover:opacity-100"
                  : dimmed || dimmedByFocus
                    ? "opacity-55 hover:opacity-100"
                    : ""
              }`}
            >
              <HiddenHandle id={`${file.id}:target:left`} type="target" position={Position.Left} />
              <HiddenHandle id={`${file.id}:source:left`} type="source" position={Position.Left} />
              <span className="tf-lod-detail flex min-w-0 items-center gap-2">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    fileToneStyle
                      ? fileToneStyle.dot
                      : fileHighlightedByCoverage && coverageStyle
                        ? coverageStyle.dot
                        : dot
                  }`}
                />
                <span
                  className={`truncate ${
                    fileToneStyle
                      ? fileToneStyle.text
                      : fileSelected || fileHovered
                        ? "text-cyan-200"
                        : fileHighlightedByCoverage && coverageStyle
                          ? coverageStyle.text
                          : "text-zinc-200"
                  }`}
                >
                  {fileName}
                </span>
              </span>
              <span
                className={`tf-lod-detail flex shrink-0 items-center gap-2 font-mono text-[0.6875rem] tabular-nums transition-opacity duration-150 ${
                  showIo ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                }`}
              >
                <span className="text-cyan-400/90">{fileIo.inCount}</span>
                <span className="text-zinc-600">/</span>
                <span className="text-amber-400/90">{fileIo.outCount}</span>
              </span>
              <HiddenHandle id={`${file.id}:target:right`} type="target" position={Position.Right} />
              <HiddenHandle id={`${file.id}:source:right`} type="source" position={Position.Right} />
            </button>
          );
        })}

        {!isExpanded && hasHiddenFiles && (
          <div className="tf-lod-detail flex h-6 items-center justify-between bg-white/[0.015] px-3 font-mono text-[0.6875rem] tabular-nums text-zinc-500">
            <span>
              +{module.files.length - 6} more{hiddenCoverageMatchCount > 0 ? "" : " files"}
              {hiddenCoverageMatchCount > 0 && coverageStyle && (
                <span className={`ml-1.5 ${coverageStyle.hint}`}>
                  · {hiddenCoverageMatchCount} {hiddenCoverageMatchCount === 1 ? "match" : "matches"}
                </span>
              )}
            </span>
            <span className="text-zinc-600">expand</span>
          </div>
        )}

        {isExpanded && module.files.length > VISIBLE_ROWS && (
          <button
            type="button"
            disabled={belowCount === 0}
            onClick={(e) => {
              e.stopPropagation();
              setScrollOffset((prev) => Math.min(maxOffset, prev + 1));
            }}
            className={`relative flex h-6 w-full items-center justify-center gap-1 border-t border-white/[0.06] font-mono text-[0.6875rem] tabular-nums transition-colors ${
              belowCount === 0
                ? "cursor-default text-zinc-600"
                : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
            }`}
          >
            <HiddenHandle id={`${module.node.id}:below:target:left`} type="target" position={Position.Left} />
            <HiddenHandle id={`${module.node.id}:below:source:left`} type="source" position={Position.Left} />
            <ChevronDown className="tf-lod-detail h-3 w-3" />
            <span className="tf-lod-detail">
              {belowCount} {belowCount === 1 ? "file" : "files"} below
            </span>
            <HiddenHandle id={`${module.node.id}:below:target:right`} type="target" position={Position.Right} />
            <HiddenHandle id={`${module.node.id}:below:source:right`} type="source" position={Position.Right} />
          </button>
        )}
      </div>

      <HiddenHandle id={`${module.node.id}:target:right`} type="target" position={Position.Right} />
      <HiddenHandle id={`${module.node.id}:source:right`} type="source" position={Position.Right} />
    </div>
  );
});
