import { AlertTriangle, Info } from "lucide-react";
import type { UnresolvedReference } from "@flumemap/core/schema";

const TIERS = [
  ["unresolvable", "Unresolvable references"],
  ["dynamic", "Dynamic calls"],
  ["external", "External boundaries"],
] as const;

/**
 * Renders unresolved references grouped into three visual tiers:
 * unresolvable (red warning), dynamic (amber info), and external boundaries (neutral pill).
 */
export function UnresolvedSection({ items }: { items: UnresolvedReference[] }) {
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
            {group.map((ref, idx) => (
              <div key={idx} className="group border-b border-white/[0.06] px-4 py-2 text-xs">
                <div className="flex items-center justify-between font-mono text-[0.6875rem]">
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
                  {ref.line && (
                    <span className={`tabular-nums ${reason === "unresolvable" ? "text-rose-300" : "text-zinc-500"}`}>
                      line {ref.line}
                    </span>
                  )}
                </div>
                <code className="tf-scroll-x-hover mt-1 block pb-0.5 font-mono text-xs text-zinc-400">
                  {ref.codeSnippet}
                </code>
              </div>
            ))}
          </div>
        );
      })}
    </>
  );
}
