import { compareAscii, extractSymbolFromNodeId, type FunctionNode } from "@flumemap/core/schema";
import { getFileLocEstimate } from "../graph-walk.js";
import { buildFileFallback, resolveNodeSummary } from "../summary-resolution.js";
import type { PrototypeDataset } from "../types.js";

export interface HoverPopoverState {
  nodeId: string;
  x: number;
  y: number;
}

/**
 * Compact fixed-position hover popover for files (role, 1-line summary,
 * lineCount, exports) and functions (1-line summary, signature, line range).
 */
export function NodeHoverPopover({
  dataset,
  popover,
}: {
  dataset: PrototypeDataset;
  popover: HoverPopoverState | null;
}) {
  if (!popover) return null;
  const node = dataset.allNodesById[popover.nodeId];
  if (!node || (node.kind !== "file" && node.kind !== "function")) return null;

  const left = Math.max(12, Math.min(popover.x - 280, window.innerWidth - 292));
  const top = Math.max(12, Math.min(popover.y, window.innerHeight - 160));

  let body: React.ReactNode;
  if (node.kind === "file") {
    const relPath = node.id.replace(/^file:/, "");
    const { loc, isEstimated } = getFileLocEstimate(dataset, node.id);
    const exportsList = dataset.graph.nodes
      .filter((n): n is FunctionNode => n.kind === "function" && n.parentId === node.id && n.exported === true)
      .map((fn) => dataset.functionMeta[fn.id]?.name ?? extractSymbolFromNodeId(fn.id) ?? fn.id)
      .sort(compareAscii);
    const summary = resolveNodeSummary({
      node,
      entries: dataset.summaries?.entries ?? {},
      freshnessOverride: dataset.summaryFreshness?.[node.id],
      fallback: buildFileFallback(node),
    });

    body = (
      <>
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-mono text-[0.6875rem] font-medium text-zinc-100">
            {relPath}
          </span>
          <span className="shrink-0 rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[0.625rem] text-zinc-300">
            {node.role}
          </span>
        </div>
        <p className="mt-1 line-clamp-2 text-[0.6875rem] leading-relaxed text-zinc-400">
          {summary.text}
        </p>
        <div className="mt-1.5 flex items-center justify-between font-mono text-[0.625rem] text-zinc-500">
          <span>
            {isEstimated ? "~" : ""}
            {loc} lines
          </span>
          <span className="truncate pl-2">
            {exportsList.length > 0
              ? `exports: ${exportsList.slice(0, 3).join(", ")}${exportsList.length > 3 ? ` +${exportsList.length - 3}` : ""}`
              : "no exports"}
          </span>
        </div>
      </>
    );
  } else {
    const fnMeta = dataset.functionMeta[node.id];
    const fnName = fnMeta?.name ?? extractSymbolFromNodeId(node.id) ?? node.id;
    const lineRange =
      node.startLine !== undefined
        ? node.endLine
          ? `L${node.startLine}–${node.endLine}`
          : `L${node.startLine}`
        : "—";
    const summary = resolveNodeSummary({
      node,
      entries: dataset.summaries?.entries ?? {},
      freshnessOverride: dataset.summaryFreshness?.[node.id],
      jsdoc: fnMeta?.jsdoc ?? node.jsdoc,
      fallback: fnMeta?.deterministicFallback ?? "Function node",
    });

    body = (
      <>
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-mono text-[0.6875rem] font-medium text-zinc-100">
            {fnName}
          </span>
          <span className="shrink-0 font-mono text-[0.625rem] tabular-nums text-zinc-500">
            {lineRange}
          </span>
        </div>
        <p className="mt-1 line-clamp-2 text-[0.6875rem] leading-relaxed text-zinc-400">
          {summary.text}
        </p>
        {fnMeta?.signature && (
          <code className="mt-1.5 block truncate font-mono text-[0.625rem] text-zinc-200">
            {fnMeta.signature}
          </code>
        )}
      </>
    );
  }

  return (
    <div
      role="tooltip"
      data-testid="node-hover-popover"
      style={{ left, top }}
      className="pointer-events-none fixed z-50 w-[268px] rounded-md border border-white/[0.12] bg-[#0f131a]/95 p-2.5 text-xs shadow-xl backdrop-blur-sm"
    >
      {body}
    </div>
  );
}
