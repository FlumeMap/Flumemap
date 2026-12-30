import { AlertTriangle, Check, Copy, Search, X } from "lucide-react";
import type { IssueItem, PrototypeDataset } from "./types.js";

export interface InstallWarningToastProps {
  command: string;
  copied: boolean;
  onDismiss: () => void;
  onCopy: () => void;
}

/** Fixed bottom-right notice shown when `node_modules` is missing in the target repo. */
export function InstallWarningToast({
  command,
  copied,
  onDismiss,
  onCopy,
}: InstallWarningToastProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-30 w-80 rounded-lg border border-amber-500/35 bg-[#0e1219]/95 p-3.5 text-zinc-100 shadow-lg shadow-black/50 backdrop-blur-sm"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="font-sans text-xs font-medium text-amber-200">
              Dependencies not installed
            </p>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss install notice"
              className="-mr-1 -mt-1 rounded p-1 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-1 font-sans text-[0.6875rem] leading-snug text-zinc-400">
            <code>node_modules</code> was not found, so some imports may stay unresolved. Run:
          </p>
          <div className="mt-2 flex items-center gap-1.5">
            <code className="min-w-0 flex-1 truncate rounded border border-white/[0.08] bg-black/40 px-2 py-1 font-mono text-[0.6875rem] text-zinc-100">
              {command}
            </code>
            <button
              type="button"
              onClick={onCopy}
              aria-label={`Copy ${command}`}
              className="inline-flex h-[26px] shrink-0 items-center gap-1 rounded border border-white/[0.1] bg-white/[0.04] px-2 font-mono text-[0.6875rem] text-zinc-200 transition-colors hover:border-white/[0.2] hover:bg-white/[0.08] active:scale-[0.98]"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3 text-zinc-400" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface CommandPaletteModalProps {
  query: string;
  entries: ReadonlyArray<PrototypeDataset["entryPoints"][number]>;
  issues: ReadonlyArray<IssueItem>;
  totalIssueCount: number;
  remainingIssueCount: number;
  pageSize: number;
  onQueryChange: (query: string) => void;
  onClose: () => void;
  onSelectEntryPoint: (entryPointId: string) => void;
  onSelectIssue: (issue: IssueItem) => void;
  onShowMoreIssues: () => void;
}

/** Command palette overlay for jumping to Entry Points or Issues. */
export function CommandPaletteModal({
  query,
  entries,
  issues,
  totalIssueCount,
  remainingIssueCount,
  pageSize,
  onQueryChange,
  onClose,
  onSelectEntryPoint,
  onSelectIssue,
  onShowMoreIssues,
}: CommandPaletteModalProps) {
  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center bg-black/60 pt-24 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-white/10 bg-[#0e1219] shadow-lg shadow-black/40"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-white/10 px-4 py-3">
          <Search className="h-4 w-4 text-zinc-400" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Jump to Entry Point or Issue"
            className="flex-1 bg-transparent font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 transition-colors hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-72 space-y-3 overflow-y-auto p-3 text-xs">
          <div>
            <div className="mb-1 px-2 font-mono text-[11px] text-zinc-400">
              Entry points
            </div>
            {entries.map((ep) => (
              <button
                key={ep.id}
                type="button"
                onClick={() => {
                  onSelectEntryPoint(ep.id);
                  onClose();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-white/5"
              >
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                  {ep.method}
                </span>
                <span className="font-mono text-zinc-200">{ep.path}</span>
              </button>
            ))}
          </div>
          <div>
            <div className="mb-1 px-2 font-mono text-[11px] text-zinc-400">
              Issues ({totalIssueCount})
            </div>
            {issues.map((issue) => (
              <button
                key={issue.id}
                type="button"
                onClick={() => {
                  onSelectIssue(issue);
                  onClose();
                }}
                className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left transition-colors hover:bg-white/5"
              >
                <span className="text-zinc-200">{issue.title}</span>
                <span className="font-mono text-[10px] text-zinc-400">
                  {issue.kind}
                </span>
              </button>
            ))}
            {remainingIssueCount > 0 && (
              <button
                type="button"
                onClick={onShowMoreIssues}
                className="mt-1 w-full rounded-lg border border-white/10 px-3 py-2 text-center font-mono text-[11px] text-zinc-300 transition-colors hover:bg-white/5"
              >
                Show {Math.min(pageSize, remainingIssueCount)} more ({remainingIssueCount} remaining)
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
