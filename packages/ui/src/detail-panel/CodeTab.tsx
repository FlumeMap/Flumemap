import { ChevronRight, ExternalLink, Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchSource,
  type ScopeBindings,
  type SourceResponse,
} from "../api-dataset.js";
import type { BlastPathHover } from "../graph-highlight.js";
import type { PrototypeDataset } from "../types.js";
import { tokenizeCode, type CodeTokenKind } from "./code-tokenizer.js";
import {
  buildOutgoingCallTargets,
  buildVscodeUri,
  resolveScopeImportFileId,
} from "./helpers.js";

const TOKEN_CLASSES: Record<CodeTokenKind, string> = {
  plain: "text-zinc-200",
  keyword: "text-violet-300",
  string: "text-sky-300",
  comment: "text-zinc-500 italic",
  number: "text-amber-300",
  call: "cursor-pointer rounded-sm text-cyan-300 underline decoration-cyan-500/40 underline-offset-2 transition-colors hover:bg-cyan-500/15 hover:text-cyan-200",
};

function ScopeBindingsHeader({
  scopeBindings,
  dataset,
  fromFileId,
  onSelectNode,
  onHoverFile,
}: {
  scopeBindings: ScopeBindings;
  dataset: PrototypeDataset;
  fromFileId: string;
  onSelectNode: (nodeId: string) => void;
  onHoverFile?: (fileId: string | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { imports, moduleVars, globals } = scopeBindings;
  const total = imports.length + moduleVars.length + globals.length;
  if (total === 0) return null;

  return (
    <div className="border-b border-white/[0.08] bg-white/[0.02]">
      <button
        type="button"
        aria-expanded={expanded}
        data-testid="scope-bindings-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex h-8 w-full items-center gap-1.5 px-3 text-left font-mono text-[0.6875rem] text-zinc-400 transition-colors hover:bg-white/[0.04] hover:text-zinc-200"
      >
        <ChevronRight
          className={`h-3 w-3 shrink-0 text-zinc-500 transition-transform duration-150 ${expanded ? "rotate-90" : ""}`}
        />
        <span className="truncate font-sans font-medium text-zinc-300">Used from scope</span>
        <span className="ml-auto shrink-0 tabular-nums text-zinc-500">
          {imports.length} imp · {moduleVars.length} var · {globals.length} glob
        </span>
      </button>
      {expanded && (
        <div className="space-y-2 border-t border-white/[0.06] px-3 py-2 font-mono text-[0.6875rem]">
          {imports.length > 0 && (
            <div>
              <div className="mb-1 text-zinc-500">Imports</div>
              <div className="flex flex-wrap gap-1">
                {imports.map((imp) => {
                  const targetFileId = resolveScopeImportFileId(
                    dataset,
                    fromFileId,
                    imp.specifier,
                  );
                  if (targetFileId) {
                    return (
                      <button
                        key={`${imp.name}:${imp.specifier}`}
                        type="button"
                        data-target-file-id={targetFileId}
                        title={`from "${imp.specifier}"`}
                        onMouseEnter={() => onHoverFile?.(targetFileId)}
                        onMouseLeave={() => onHoverFile?.(null)}
                        onClick={() => {
                          onHoverFile?.(null);
                          onSelectNode(targetFileId);
                        }}
                        className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-zinc-300 transition-colors hover:border-cyan-400/50 hover:bg-cyan-500/10 hover:text-cyan-200"
                      >
                        {imp.name}
                        <span className="ml-1 text-zinc-500">{imp.specifier}</span>
                      </button>
                    );
                  }
                  return (
                    <span
                      key={`${imp.name}:${imp.specifier}`}
                      title={`from "${imp.specifier}"`}
                      className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-zinc-300"
                    >
                      {imp.name}
                      <span className="ml-1 text-zinc-500">{imp.specifier}</span>
                    </span>
                  );
                })}
              </div>
            </div>
          )}
          {moduleVars.length > 0 && (
            <div>
              <div className="mb-1 text-zinc-500">Module vars</div>
              <div className="flex flex-wrap gap-1">
                {moduleVars.map((name) => (
                  <span
                    key={name}
                    className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-amber-200/90"
                  >
                    {name}
                  </span>
                ))}
              </div>
            </div>
          )}
          {globals.length > 0 && (
            <div>
              <div className="mb-1 text-zinc-500">Globals</div>
              <div className="flex flex-wrap gap-1">
                {globals.map((name) => (
                  <span
                    key={name}
                    className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-zinc-400"
                  >
                    {name}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export interface CodeTabProps {
  dataset: PrototypeDataset;
  sourceNodeId: string;
  relPath: string;
  startLine?: number;
  endLine?: number;
  highlightedLine?: number | null;
  onSelectNode: (nodeId: string) => void;
  onHoverNode?: (nodeId: string | null) => void;
  onHoverFile?: (fileId: string | null) => void;
  onHoverBlastTarget?: (hover: BlastPathHover | null) => void;
}

/**
 * Lazy-loaded source code viewer backed by `fetchSource()` with a collapsed
 * "Used from scope" header, safe span syntax highlighting, and call-token hover/jump.
 */
export function CodeTab({
  dataset,
  sourceNodeId,
  relPath,
  startLine,
  endLine,
  highlightedLine,
  onSelectNode,
  onHoverNode,
  onHoverFile,
  onHoverBlastTarget,
}: CodeTabProps) {
  const [source, setSource] = useState<SourceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const highlightRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetchSource(relPath, {
      ...(startLine !== undefined ? { start: startLine } : {}),
      ...(endLine !== undefined ? { end: endLine } : {}),
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          setSource(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setSource(null);
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });

    return () => controller.abort();
  }, [relPath, startLine, endLine]);

  useEffect(() => {
    if (!loading && highlightedLine && highlightRef.current) {
      highlightRef.current.scrollIntoView?.({ block: "center", behavior: "smooth" });
    }
  }, [loading, highlightedLine, source]);

  const callTargets = useMemo(
    () => buildOutgoingCallTargets(dataset, sourceNodeId),
    [dataset, sourceNodeId],
  );

  const tokenLines = useMemo(
    () => (source ? tokenizeCode(source.content, callTargets) : []),
    [source, callTargets],
  );

  const jumpLine = highlightedLine ?? source?.startLine ?? startLine ?? 1;
  const vscodeHref = buildVscodeUri(dataset.repoRoot, relPath, jumpLine);
  const rangeLabel = source
    ? startLine !== undefined
      ? `L${source.startLine}–${source.endLine} / ${source.lineCount}`
      : `${source.lineCount} lines`
    : startLine !== undefined && endLine !== undefined
      ? `L${startLine}–${endLine}`
      : "Full file";

  const clearHover = () => {
    onHoverNode?.(null);
    onHoverBlastTarget?.(null);
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden" data-testid="code-tab">
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-white/[0.02] px-3 font-mono text-[0.6875rem] text-zinc-400">
        <span className="truncate">{rangeLabel}</span>
        {vscodeHref && (
          <a
            href={vscodeHref}
            data-testid="vscode-jump-link"
            className="inline-flex shrink-0 items-center gap-1 rounded border border-white/[0.08] px-1.5 py-0.5 text-[0.625rem] text-zinc-300 transition-colors hover:border-cyan-400/40 hover:text-cyan-200"
          >
            <ExternalLink className="h-2.5 w-2.5" />
            VS Code
          </a>
        )}
      </div>

      {source?.scopeBindings && startLine !== undefined && (
        <ScopeBindingsHeader
          scopeBindings={source.scopeBindings}
          dataset={dataset}
          fromFileId={`file:${relPath}`}
          onSelectNode={onSelectNode}
          onHoverFile={onHoverFile}
        />
      )}

      {loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 p-6 text-xs text-zinc-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading source…
        </div>
      ) : error ? (
        <div className="p-4 text-xs text-rose-300">{error}</div>
      ) : (
        <div className="flex-1 overflow-auto bg-[#080a0e] py-2 font-mono text-[0.6875rem] leading-5">
          {tokenLines.map((tokens, idx) => {
            const lineNum = (source?.startLine ?? 1) + idx;
            const isHighlighted = highlightedLine === lineNum;
            return (
              <div
                key={lineNum}
                ref={isHighlighted ? highlightRef : undefined}
                data-line={lineNum}
                data-highlighted={isHighlighted ? "true" : undefined}
                className={`flex min-w-max px-3 ${
                  isHighlighted
                    ? "bg-amber-500/15 ring-1 ring-inset ring-amber-400/40"
                    : "hover:bg-white/[0.025]"
                }`}
              >
                <span className="mr-3 inline-block w-9 shrink-0 select-none text-right tabular-nums text-zinc-600">
                  {lineNum}
                </span>
                <span className="whitespace-pre">
                  {tokens.length === 0 ? " " : null}
                  {tokens.map((token, tIdx) =>
                    token.kind === "call" && token.targetId ? (
                      <span
                        key={tIdx}
                        data-target-id={token.targetId}
                        role="button"
                        tabIndex={0}
                        onMouseEnter={() => {
                          onHoverNode?.(token.targetId!);
                          onHoverBlastTarget?.({
                            fromId: sourceNodeId,
                            toId: token.targetId!,
                            direction: "downstream",
                          });
                        }}
                        onMouseLeave={clearHover}
                        onClick={() => {
                          clearHover();
                          onSelectNode(token.targetId!);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            clearHover();
                            onSelectNode(token.targetId!);
                          }
                        }}
                        className={TOKEN_CLASSES.call}
                      >
                        {token.text}
                      </span>
                    ) : (
                      <span key={tIdx} className={TOKEN_CLASSES[token.kind]}>
                        {token.text}
                      </span>
                    ),
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
