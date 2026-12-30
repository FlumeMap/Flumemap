import { AlertTriangle, Info, Workflow } from "lucide-react";
import type { UnresolvedReference } from "@flumemap/core/schema";
import type { PrototypeDataset } from "../types.js";
import { findEntryPointForNode } from "./helpers.js";

const TIERS = [
  ["unresolvable", "Unresolvable references"],
  ["dynamic", "Dynamic calls"],
  ["external", "External boundaries"],
] as const;

/**
 * Renders unresolved references grouped into three visual tiers:
 * unresolvable (red warning), dynamic (amber info), and external boundaries (neutral pill).
 * When `onJumpToRef` is provided, each row jumps to the owning function/file and highlights its line.
 */
export function UnresolvedSection({
  items,
  dataset,
  onJumpToRef,
  onSelectEntryPoint,
}: {
  items: UnresolvedReference[];
  dataset?: PrototypeDataset;
  onJumpToRef?: (ref: UnresolvedReference) => void;
  onSelectEntryPoint?: (entryPointId: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <>
      {TIERS.map(([reason, title]) => {
        const group = items.filter((r) => r.reason === reason);
        if (group.length === 0) return null;
        return (
          <div key={reason}>
            <div className="flex h-8 items-center justify-between border-b border-white/[0.08] bg-white/[0.02] px-4 text-[0.6875rem] font-medium text-zinc-400">
              <span>{title}</span>
              <span className="font-mono text-[0.6875rem] tabular-nums text-zinc-500">{group.length}</span>
            </div>
            {group.map((ref, idx) => {
              const entryPointId =
                dataset && onSelectEntryPoint
                  ? findEntryPointForNode(dataset, ref.from)
                  : null;
              const rowClass =
                "group border-b border-white/[0.06] px-4 py-2 text-xs" +
                (onJumpToRef ? " cursor-pointer transition-colors hover:bg-white/[0.04]" : "");

              return (
                <div
                  key={`${ref.from}:${ref.line ?? idx}:${idx}`}
                  data-testid="unresolved-ref-row"
                  role={onJumpToRef ? "button" : undefined}
                  tabIndex={onJumpToRef ? 0 : undefined}
                  onClick={onJumpToRef ? () => onJumpToRef(ref) : undefined}
                  onKeyDown={
                    onJumpToRef
                      ? (e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onJumpToRef(ref);
                          }
                        }
                      : undefined
                  }
                  className={rowClass}
                >
                  <div className="flex items-center justify-between gap-2 font-mono text-[0.6875rem]">
                    {reason === "external" ? (
                      <span className="inline-flex items-center rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-zinc-300">
                        {ref.kind} · external
                      </span>
                    ) : (
                      <span className={`flex items-center gap-1 ${reason === "unresolvable" ? "text-rose-300" : "text-amber-300/90"}`}>
                        {reason === "unresolvable" ? (
                          <AlertTriangle className="h-3 w-3 text-rose-400" />
                        ) : (
                          <Info className="h-3 w-3 text-amber-400" />
                        )}
                        {ref.kind} · {ref.reason}
                      </span>
                    )}
                    <div className="flex shrink-0 items-center gap-2">
                      {entryPointId && onSelectEntryPoint && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectEntryPoint(entryPointId);
                          }}
                          className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-sans text-[0.625rem] text-cyan-300 transition-colors hover:border-cyan-400/50 hover:bg-cyan-500/10"
                        >
                          <Workflow className="h-2.5 w-2.5" />
                          Show in Flow
                        </button>
                      )}
                      {ref.line && (
                        <span className={`tabular-nums ${reason === "unresolvable" ? "text-rose-300" : "text-zinc-500"}`}>
                          line {ref.line}
                        </span>
                      )}
                    </div>
                  </div>
                  <code className="tf-scroll-x-hover mt-1 block pb-0.5 font-mono text-xs text-zinc-400">
                    {ref.codeSnippet}
                  </code>
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
