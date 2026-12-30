import type { FocusTone } from "@flumemap/core";
import { memo, type ComponentProps } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileCode2,
  GitFork,
} from "lucide-react";
import type { EntryPointNode, FileNode, FunctionNode } from "@flumemap/core/schema";
import { FOCUS_TONE_STYLES } from "./focus-transport.js";
import { isRowDimmedByFocus } from "./node-focus.js";
import { roleBadgeClass } from "./rail-taxonomy.js";
import { StaleSummaryBadge } from "./SummaryCoverageFilter.js";
import { extractFirstSentence, type ResolvedSummary } from "./summary-resolution.js";
import type { FunctionMeta, ViewMode } from "./types.js";

export { FolderFrameNodeCard } from "./FolderFrameNodeCard.js";
export { ModuleNodeCard } from "./ModuleNodeCard.js";

export function HiddenHandle({ className = "", ...props }: ComponentProps<typeof Handle>) {
  return (
    <Handle
      isConnectable={false}
      {...props}
      className={`!h-0 !w-0 !min-h-0 !min-w-0 !border-0 !bg-transparent opacity-0 pointer-events-none ${className}`.trim()}
    />
  );
}

export const EntryPointNodeCard = memo(function EntryPointNodeCard({ data }: NodeProps) {
  const { entryPoint, isSelected, isDimmed, focusTone = null } = data as {
    entryPoint: EntryPointNode;
    isSelected: boolean;
    isDimmed?: boolean;
    focusTone?: FocusTone | null;
  };
  const label = entryPoint.label ?? entryPoint.id;
  const [method, ...rest] = label.split(" ");
  const toneStyle = focusTone ? FOCUS_TONE_STYLES[focusTone] : null;

  return (
    <div
      data-focus-tone={focusTone ?? undefined}
      className={`flex h-full w-full flex-col justify-center rounded-md border bg-[#0b0d11] px-3.5 py-2.5 transition-[opacity,border-color,background-color] ${
        isDimmed ? "opacity-55 hover:opacity-100" : ""
      } ${
        toneStyle
          ? toneStyle.border
          : isSelected
            ? "border-cyan-400/50 bg-accent-surface"
            : "border-white/[0.08] hover:border-white/[0.16]"
      }`}
    >
      <div className="flex items-center gap-2">
        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[0.6875rem] font-medium text-emerald-300">
          {method}
        </span>
        <span className="text-[0.6875rem] text-zinc-500">
          Entry point
        </span>
      </div>
      <div className="mt-1 truncate font-mono text-xs font-medium text-zinc-100">
        {rest.join(" ") || label}
      </div>
      <HiddenHandle type="source" position={Position.Right} />
    </div>
  );
});

export interface FileFunctionItem {
  fn: FunctionNode;
  meta?: FunctionMeta;
  resolvedSummary?: ResolvedSummary;
  unresolvedCount: number;
  inDegree: number;
  outDegree: number;
  inCycle: boolean;
}

export const FileContainerNodeCard = memo(function FileContainerNodeCard({ data }: NodeProps) {
  const {
    file,
    functions = [],
    functionCount,
    viewMode = "plain",
    isCollapsed,
    isSelected,
    isDimmed,
    dimmedByCoverage = false,
    hasActiveFocus = false,
    focusTone = null,
    focusFunctionTones,
    selectedNodeId,
    highlightedNodeId,
    hoveredFunctionId = null,
    onToggleCollapse,
    onSelectFunction,
    onHoverFunction,
    onContextMenuFunction,
  } = data as {
    file: FileNode;
    functions?: FileFunctionItem[];
    functionCount: number;
    viewMode?: ViewMode;
    isCollapsed: boolean;
    isSelected: boolean;
    isDimmed?: boolean;
    dimmedByCoverage?: boolean;
    hasActiveFocus?: boolean;
    focusTone?: FocusTone | null;
    focusFunctionTones?: Record<string, FocusTone>;
    selectedNodeId?: string | null;
    highlightedNodeId?: string | null;
    hoveredFunctionId?: string | null;
    onToggleCollapse?: (fileId: string) => void;
    onSelectFunction?: (fnId: string) => void;
    onHoverFunction?: (fnId: string | null) => void;
    onContextMenuFunction?: (fnId: string, clientX: number, clientY: number) => void;
  };

  const relPath = file.id.replace("file:", "");
  const fileToneStyle = focusTone ? FOCUS_TONE_STYLES[focusTone] : null;
  const hasFocusFunctionTones =
    focusFunctionTones !== undefined && Object.keys(focusFunctionTones).length > 0;
  const hasHoveredFunctionInFile =
    hoveredFunctionId !== null && functions.some((item) => item.fn.id === hoveredFunctionId);

  return (
    <div
      data-focus-tone={focusTone ?? undefined}
      className={`h-full w-full overflow-hidden rounded-md border bg-[#0b0d11] transition-opacity duration-150 ${
        dimmedByCoverage
          ? "opacity-25 hover:opacity-100"
          : isDimmed && !isSelected
            ? "opacity-55 hover:opacity-100"
            : ""
      } ${
        fileToneStyle
          ? fileToneStyle.border
          : isSelected
            ? "border-cyan-400/50 bg-accent-surface"
            : "border-white/[0.08] hover:border-white/[0.16]"
      }`}
    >
      {isCollapsed && (
        <>
          <HiddenHandle type="target" position={Position.Left} />
          <HiddenHandle type="source" position={Position.Right} />
        </>
      )}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-white/[0.02] px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapse?.(file.id);
            }}
            className="rounded p-0.5 text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
            title={isCollapsed ? "Expand File container" : "Collapse File container"}
          >
            {isCollapsed ? (
              <ChevronRight className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <span className="truncate font-mono text-xs font-medium text-zinc-200">
            {relPath}
          </span>
        </div>
        <span
          className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[0.6875rem] ${roleBadgeClass(file.role)}`}
        >
          {file.role}
        </span>
      </div>
      {isCollapsed ? (
        <div className="px-3 py-1.5 font-mono text-[0.6875rem] tabular-nums text-zinc-400">
          {functionCount} collapsed {functionCount === 1 ? "function" : "functions"}
        </div>
      ) : (
        <div className="space-y-1.5 p-2">
          {functions.map((item) => {
            const { fn, meta, resolvedSummary, unresolvedCount, inDegree, outDegree, inCycle } = item;
            const fnName = meta?.name ?? fn.id.split("#")[1] ?? fn.id;
            const loc =
              fn.startLine && fn.endLine ? fn.endLine - fn.startLine + 1 : 12;
            const fnSelected = selectedNodeId === fn.id;
            const fnHighlighted = highlightedNodeId === fn.id;
            const fnHovered = hoveredFunctionId === fn.id;
            const fnFocusTone = focusFunctionTones?.[fn.id] ?? null;
            const fnToneStyle = fnFocusTone ? FOCUS_TONE_STYLES[fnFocusTone] : null;
            const fnDimmed = isRowDimmedByFocus({
              rowId: fn.id,
              hasRowFocusTone: fnFocusTone !== null,
              containerHasFocusTone: focusTone !== null,
              hasContainerRowFocusTones: hasFocusFunctionTones,
              hasActiveFocus,
              hoveredRowId: hoveredFunctionId,
              hasHoveredRowInContainer: hasHoveredFunctionInFile,
            });

            return (
              <div
                key={fn.id}
                role="button"
                tabIndex={0}
                data-focus-tone={fnFocusTone ?? undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectFunction?.(fn.id);
                }}
                onContextMenu={(e) => {
                  if (!onContextMenuFunction) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onContextMenuFunction(fn.id, e.clientX, e.clientY);
                }}
                onMouseEnter={() => onHoverFunction?.(fn.id)}
                onMouseLeave={() => onHoverFunction?.(null)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectFunction?.(fn.id);
                  }
                }}
                className={`relative flex h-[3.75rem] cursor-pointer flex-col justify-between rounded border px-2.5 py-1.5 transition-[opacity,border-color,background-color] ${
                  fnDimmed ? "opacity-55 hover:opacity-100" : ""
                } ${
                  fnToneStyle
                    ? fnToneStyle.border
                    : fnHighlighted
                      ? "border-rose-400/70 bg-[#1c1116]"
                      : fnHovered
                        ? "border-cyan-400/70 bg-cyan-500/10 ring-1 ring-cyan-400/30"
                        : fnSelected
                          ? "border-cyan-400/60 bg-cyan-500/10"
                          : inCycle
                            ? "border-amber-500/35 bg-amber-500/5 hover:border-amber-400/60"
                            : "border-white/[0.08] bg-white/[0.02] hover:border-white/[0.16]"
                }`}
              >
                <HiddenHandle
                  id={fn.id}
                  type="target"
                  position={Position.Left}
                  className="!-left-2.5"
                />

                <div className="flex items-center justify-between gap-1.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Cpu className="h-3 w-3 shrink-0 text-zinc-400" />
                    <span className="truncate font-mono text-xs font-medium text-zinc-100">
                      {fnName}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 font-mono text-[0.6875rem] tabular-nums text-zinc-500">
                    {inCycle && (
                      <span
                        title="Part of a cycle"
                        className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1 text-amber-300"
                      >
                        <GitFork className="h-2.5 w-2.5" />
                      </span>
                    )}
                    {unresolvedCount > 0 && (
                      <span
                        title={`${unresolvedCount} Unresolvable Reference(s)`}
                        className="inline-flex items-center gap-0.5 rounded bg-rose-500/15 px-1 text-rose-300"
                      >
                        <AlertTriangle className="h-2.5 w-2.5" />
                        {unresolvedCount}
                      </span>
                    )}
                    <span>
                      {loc}L · {inDegree}/{outDegree}
                    </span>
                  </span>
                </div>

                <p className="flex items-center gap-1.5 truncate font-mono text-[0.6875rem] text-zinc-400">
                  {viewMode === "plain" ? (
                    <>
                      <span className="truncate">
                        {resolvedSummary?.text ??
                          extractFirstSentence(meta?.jsdoc) ??
                          meta?.deterministicFallback ??
                          `${file.role} step`}
                      </span>
                      {resolvedSummary?.isStale && <StaleSummaryBadge compact />}
                    </>
                  ) : (
                    <span className="truncate">{meta?.signature ?? `${fnName}()`}</span>
                  )}
                </p>

                <HiddenHandle
                  id={fn.id}
                  type="source"
                  position={Position.Right}
                  className="!-right-2.5"
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

export const FunctionNodeCard = memo(function FunctionNodeCard({ data }: NodeProps) {
  const {
    fn,
    file,
    meta,
    resolvedSummary,
    viewMode,
    unresolvedCount,
    inDegree,
    outDegree,
    inCycle,
    isSelected,
    isHighlighted,
    isDimmed,
    focusTone = null,
  } = data as {
    fn: FunctionNode;
    file: FileNode;
    meta?: FunctionMeta;
    resolvedSummary?: ResolvedSummary;
    viewMode: ViewMode;
    unresolvedCount: number;
    inDegree: number;
    outDegree: number;
    inCycle: boolean;
    isSelected: boolean;
    isHighlighted: boolean;
    isDimmed?: boolean;
    focusTone?: FocusTone | null;
  };

  const fnName = meta?.name ?? fn.id.split("#")[1] ?? fn.id;
  const loc =
    fn.startLine && fn.endLine ? fn.endLine - fn.startLine + 1 : 12;
  const fnToneStyle = focusTone ? FOCUS_TONE_STYLES[focusTone] : null;

  return (
    <div
      data-focus-tone={focusTone ?? undefined}
      className={`flex h-full w-full flex-col justify-between overflow-hidden rounded-md border bg-[#0b0d11] transition-[opacity,border-color,background-color] ${
        isDimmed ? "opacity-55 hover:opacity-100" : ""
      } ${
        fnToneStyle
          ? fnToneStyle.border
          : isHighlighted
            ? "border-rose-400/70 bg-[#1c1116]"
            : isSelected
              ? "border-cyan-400/50 bg-accent-surface"
              : inCycle
                ? "border-amber-500/40 bg-amber-500/5 hover:border-amber-400/60"
                : "border-white/[0.08] hover:border-white/[0.16]"
      }`}
    >
      <HiddenHandle type="target" position={Position.Left} />

      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-white/[0.02] px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Cpu className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <span className="truncate font-mono text-xs font-medium text-zinc-100">
            {fnName}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {inCycle && (
            <span
              title="Part of a cycle"
              className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1 py-0.5 font-mono text-[0.6875rem] leading-none text-amber-300"
            >
              <GitFork className="h-2.5 w-2.5" />
            </span>
          )}
          {unresolvedCount > 0 && (
            <span
              title={`${unresolvedCount} Unresolvable Reference(s)`}
              className="inline-flex items-center gap-0.5 rounded border border-rose-500/35 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[0.6875rem] font-medium leading-none tabular-nums text-rose-300"
            >
              <AlertTriangle className="h-2.5 w-2.5" />
              {unresolvedCount}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-1 flex-col justify-between p-2.5">
        {viewMode === "plain" ? (
          <div className="flex items-start gap-1.5">
            <p className="line-clamp-2 flex-1 text-[0.6875rem] leading-snug text-zinc-300">
              {resolvedSummary?.text ??
                extractFirstSentence(meta?.jsdoc) ??
                meta?.deterministicFallback ??
                `${file.role} step`}
            </p>
            {resolvedSummary?.isStale && <StaleSummaryBadge compact />}
          </div>
        ) : (
          <div className="truncate rounded bg-black/40 px-1.5 py-0.5 font-mono text-[0.6875rem] text-zinc-200">
            {meta?.signature ?? `${fnName}()`}
          </div>
        )}

        {/* Compact telemetry strip */}
        <div className="mt-1.5 grid grid-cols-3 divide-x divide-white/[0.08] rounded border border-white/[0.06] bg-white/[0.02] py-0.5 text-center font-mono text-[0.625rem] tabular-nums">
          <div>
            <span className="text-zinc-200">{loc}</span>{" "}
            <span className="text-zinc-500">LOC</span>
          </div>
          <div>
            <span className="text-zinc-200">{inDegree}</span>{" "}
            <span className="text-zinc-500">In</span>
          </div>
          <div>
            <span className="text-zinc-200">{outDegree}</span>{" "}
            <span className="text-zinc-500">Out</span>
          </div>
        </div>
      </div>

      <HiddenHandle type="source" position={Position.Right} />
    </div>
  );
});
