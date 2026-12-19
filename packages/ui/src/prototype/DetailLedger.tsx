import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, ArrowDownRight, ArrowLeft, ArrowUpRight, Check, Copy, FileCode2, FolderGit2, GitFork, Loader2, Send, Sparkles, Terminal, X } from "lucide-react";
import type { FileNode, FunctionNode, UnresolvedReference } from "@traceflow/core/schema";
import { getFileIdForNode } from "./arch-layout-helpers.js";
import { answerFromDataset } from "./ask-helpers.js";
import { ROLE_DOT_COLORS } from "./CustomNodes.js";
import { computeBlastRadius } from "./flow-layout.js";
import { getFileExtensionLabel, getFileLocEstimate, getModuleImportStats, getShortContentHash, walkFileGraph, type WalkDirection } from "./graph-walk.js";
import { RichProse } from "./RichProse.js";
import type { PrototypeDataset } from "./types.js";
import { EDITABLE_FILE_ROLES, computeRepoOverviewMetrics, formatFrameworkLabel } from "./detail-panel-helpers.js";
import { REVIEW_STATUSES, type DetailLedgerProps, type ReviewStatus } from "./detail-panel-types.js";

interface CachedExplanation { summary: string; model: string }
interface AskMessage { id: string; role: "user" | "assistant"; text: string; fileIds?: string[] }

const explanationCache = new Map<string, CachedExplanation>();
const MODULE_FILES_PAGE_SIZE = 50;
const REVIEW_LABELS: Record<ReviewStatus, string> = { unreviewed: "Unreviewed", reviewed: "Reviewed", flagged: "Flagged" };
const REVIEW_DOT: Record<ReviewStatus, string> = { unreviewed: "bg-zinc-600", reviewed: "bg-emerald-400", flagged: "bg-amber-400" };

function UnderlineTabs<T extends string>({ tabs, value, onChange }: { tabs: readonly { id: T; label: string }[]; value: T; onChange: (next: T) => void }) {
  return (
    <div className="flex border-b border-white/[0.08] px-4">
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button key={tab.id} type="button" onClick={() => onChange(tab.id)} className={`relative mr-4 py-2 text-[0.8125rem] font-medium transition-colors active:scale-[0.98] ${active ? "text-zinc-100" : "text-zinc-500 hover:text-zinc-300"}`}>
            {tab.label}
            {active && <span className="absolute inset-x-0 -bottom-px h-0.5 bg-emerald-400" />}
          </button>
        );
      })}
    </div>
  );
}

function ReviewStatusControl({ value, onChange }: { value: ReviewStatus; onChange: (next: ReviewStatus) => void }) {
  return (
    <div className="inline-flex items-center rounded border border-white/[0.08] bg-white/[0.02] p-0.5">
      {REVIEW_STATUSES.map((status) => {
        const active = value === status;
        const style = status === "reviewed" ? "bg-emerald-500/15 text-emerald-300" : status === "flagged" ? "bg-amber-500/15 text-amber-300" : "bg-white/[0.08] text-zinc-100";
        return (
          <button key={status} type="button" onClick={() => onChange(status)} className={`rounded-sm px-2 py-0.5 text-xs font-medium transition-colors active:scale-[0.98] ${active ? style : "text-zinc-500 hover:text-zinc-300"}`}>
            {REVIEW_LABELS[status]}
          </button>
        );
      })}
    </div>
  );
}

function SpecRow({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex h-8 items-center justify-between border-b border-white/[0.06] px-4 text-xs">
      <span className="text-zinc-500">{label}</span>
      <span className="truncate font-mono text-xs tabular-nums text-zinc-200">{value}</span>
    </div>
  );
}

function SectionHeading({ title, meta }: { title: string; meta?: string | number }) {
  return (
    <div className="flex h-8 items-center justify-between border-b border-white/[0.08] bg-white/[0.02] px-4 text-[0.6875rem] font-medium text-zinc-400">
      <span>{title}</span>
      {meta !== undefined && <span className="font-mono text-[0.6875rem] tabular-nums text-zinc-500">{meta}</span>}
    </div>
  );
}

function LedgerFileRow({ label, role, reviewStatus, count, badge, hint, isHovered, isSelected, onClick, onMouseEnter, onMouseLeave }: {
  label: string; role?: string; reviewStatus?: ReviewStatus; count?: number | string; badge?: string; hint?: string; isHovered?: boolean; isSelected?: boolean;
  onClick: () => void; onMouseEnter?: () => void; onMouseLeave?: () => void;
}) {
  const rowHighlight = isSelected ? "bg-emerald-500/15 ring-1 ring-inset ring-emerald-400/40" : isHovered ? "bg-emerald-500/10" : "hover:bg-white/[0.04]";
  return (
    <button type="button" onClick={onClick} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}
      className={`w-full border-b border-white/[0.06] px-4 text-left transition-colors active:scale-[0.98] ${hint ? "py-1.5" : "h-8"} ${rowHighlight}`}>
      <span className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          {role && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${ROLE_DOT_COLORS[role] ?? "bg-zinc-500"}`} />}
          <span className="truncate font-mono text-xs text-zinc-200">{label}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {badge && <span className="font-mono text-[0.6875rem] text-zinc-500">{badge}</span>}
          {reviewStatus && <span className={`h-1.5 w-1.5 rounded-full ${REVIEW_DOT[reviewStatus]}`} title={REVIEW_LABELS[reviewStatus]} />}
          {count !== undefined && <span className="font-mono text-xs tabular-nums text-zinc-400">{count}</span>}
        </span>
      </span>
      {hint && <span className="mt-0.5 block truncate pl-3.5 font-mono text-[0.6875rem] text-emerald-400/80" title={hint}>calls {hint}</span>}
    </button>
  );
}

function StickyHeader({ title, kindLabel, canGoBack, onBack, onClose }: { title: string; kindLabel: string; canGoBack?: boolean; onBack?: () => void; onClose: () => void }) {
  return (
    <div className="sticky top-0 z-10 flex h-10 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0b0d11]/95 px-4 backdrop-blur-sm">
      <div className="flex min-w-0 items-center gap-2">
        {canGoBack && onBack && (
          <button type="button" onClick={onBack} className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-white/[0.08] px-1.5 text-xs text-zinc-300 transition-colors hover:border-white/20 hover:text-zinc-100 active:scale-[0.98]">
            <ArrowLeft className="h-3 w-3" /> Back
          </button>
        )}
        <span className="shrink-0 font-mono text-[0.6875rem] text-zinc-500">{kindLabel}</span>
        <span className="truncate font-mono text-[0.8125rem] font-medium text-zinc-100" title={title}>{title}</span>
      </div>
      <button type="button" onClick={onClose} aria-label="Close inspector" className="rounded p-1 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 active:scale-[0.98]">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function ExplanationBlock({ contentHash, cached, isExplaining, emptyHint, dataset, onExplain, onSelectNode }: {
  contentHash: string; cached?: CachedExplanation; isExplaining: boolean; emptyHint: string; dataset: PrototypeDataset; onExplain: () => void; onSelectNode: (id: string) => void;
}) {
  return (
    <div className="space-y-3 border-b border-white/[0.08] p-4">
      <div className="flex items-center justify-between">
        <span className="font-mono text-[0.6875rem] text-zinc-500">Hash {contentHash}{cached ? ` · ${cached.model}` : ""}</span>
        <button type="button" onClick={onExplain} disabled={isExplaining} className="inline-flex h-7 items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-2.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20 disabled:opacity-50 active:scale-[0.98]">
          {isExplaining ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
          {cached ? "Regenerate" : "Explain"}
        </button>
      </div>
      {cached ? <RichProse text={cached.summary} dataset={dataset} onSelectNode={onSelectNode} /> : <p className="text-xs text-zinc-500">{emptyHint}</p>}
    </div>
  );
}

function UnresolvedSection({ items }: { items: UnresolvedReference[] }) {
  if (items.length === 0) return null;
  return (
    <>
      <SectionHeading title="Unresolved references" meta={items.length} />
      {items.map((ref, idx) => (
        <div key={idx} className="border-b border-white/[0.06] px-4 py-2 text-xs">
          <div className="flex items-center justify-between font-mono text-[0.6875rem] text-rose-300">
            <span className="flex items-center gap-1"><AlertTriangle className="h-3 w-3" /> {ref.kind} · {ref.reason}</span>
            {ref.line && <span className="tabular-nums">line {ref.line}</span>}
          </div>
          <code className="mt-1 block truncate font-mono text-xs text-zinc-400">{ref.codeSnippet}</code>
        </div>
      ))}
    </>
  );
}

export function DetailLedger({
  dataset, selectedNodeId, activeEntryPointId, hoveredFileId, viewMode, canGoBack, reviewStatuses,
  onChangeReviewStatus, onChangeFileRole, onBack, onClose, onSelectNode, onSelectFile, onHoverFile,
  onSelectEntryPoint, onViewModeChange,
}: DetailLedgerProps) {
  const [topTab, setTopTab] = useState<"overview" | "ask">("overview");
  const [subTab, setSubTab] = useState<"structure" | "explanation">("structure");
  const [walkDirection, setWalkDirection] = useState<WalkDirection>("inbound");
  const [isExplaining, setIsExplaining] = useState(false);
  const [copiedFocus, setCopiedFocus] = useState(false);
  const [askInput, setAskInput] = useState("");
  const [messages, setMessages] = useState<AskMessage[]>([]);
  const [moduleFileLimit, setModuleFileLimit] = useState(MODULE_FILES_PAGE_SIZE);
  const [, setCacheTick] = useState(0);

  const selectedNode = selectedNodeId ? dataset.allNodesById[selectedNodeId] : undefined;
  const moduleSummary = selectedNode?.kind === "module" ? dataset.modules.find((m) => m.node.id === selectedNode.id) : undefined;

  useEffect(() => { setIsExplaining(false); setModuleFileLimit(MODULE_FILES_PAGE_SIZE); }, [selectedNodeId]);

  const repoMetrics = useMemo(() => computeRepoOverviewMetrics(dataset, reviewStatuses), [dataset, reviewStatuses]);
  const starterQuestions = useMemo(() => {
    const base = ["Where does execution start?", "Which files have the highest blast radius?", "Are there any cycles or unresolved imports?"];
    return selectedNode?.kind === "file" ? [`Explain ${selectedNode.id.replace(/^file:/, "")}`, ...base.slice(0, 2)] : base;
  }, [selectedNode]);

  const handleSelectFileOverview = (fileId: string) => { onSelectFile(fileId); setTopTab("overview"); };

  const fileRowProps = (fileId: string) => ({
    isHovered: hoveredFileId === fileId,
    onClick: () => handleSelectFileOverview(fileId),
    onMouseEnter: () => onHoverFile?.(fileId),
    onMouseLeave: () => onHoverFile?.(null),
  });

  const triggerExplain = (cacheKey: string, summary: string) => {
    if (isExplaining) return;
    setIsExplaining(true);
    window.setTimeout(() => {
      explanationCache.set(cacheKey, { summary, model: "gemini-2.5-flash" });
      setIsExplaining(false);
      setCacheTick((t) => t + 1);
    }, 320);
  };

  const submitAsk = (question: string) => {
    const trimmed = question.trim();
    if (!trimmed) return;
    const answer = answerFromDataset(trimmed, dataset, selectedNodeId);
    const ts = Date.now();
    setMessages((prev) => [...prev, { id: `u-${ts}`, role: "user", text: trimmed }, { id: `a-${ts}`, role: "assistant", text: answer.text, fileIds: answer.fileIds }]);
    setAskInput("");
  };

  const renderOverviewRepo = () => (
    <div className="flex-1 overflow-y-auto">
      <div className="border-b border-white/[0.08] px-4 py-3">
        <div className="text-[0.8125rem] font-medium text-zinc-100">{dataset.repoName}</div>
        <div className="mt-0.5 text-[0.6875rem] text-zinc-500">{formatFrameworkLabel(dataset.graph.metadata.framework)}</div>
      </div>
      <SectionHeading title="Repository metrics" />
      <SpecRow label="Files" value={repoMetrics.fileCount} />
      <SpecRow label="Imports (internal / total)" value={`${repoMetrics.internalImports} / ${repoMetrics.totalImports}`} />
      <SpecRow label="Routes" value={repoMetrics.routeCount} />
      <SpecRow label="Reviewed" value={repoMetrics.reviewedCount} />
      <SpecRow label="Flagged" value={repoMetrics.flaggedCount} />
      <SpecRow label="Unclassified" value={repoMetrics.unclassifiedCount} />
      <SectionHeading title="Most depended on" meta={repoMetrics.mostDependedOn.length} />
      {repoMetrics.mostDependedOn.map((item) => (
        <LedgerFileRow key={item.file.id} label={item.file.id.replace(/^file:/, "")} role={item.file.role} reviewStatus={reviewStatuses[item.file.id] ?? "unreviewed"} count={item.inCount} isHovered={hoveredFileId === item.file.id} onClick={() => handleSelectFileOverview(item.file.id)} onMouseEnter={() => onHoverFile?.(item.file.id)} onMouseLeave={() => onHoverFile?.(null)} />
      ))}
      <SectionHeading title="Reading starts" meta={repoMetrics.readingStarts.length} />
      {repoMetrics.readingStarts.slice(0, 8).map((file) => (
        <LedgerFileRow key={file.id} label={file.id.replace(/^file:/, "")} role={file.role} reviewStatus={reviewStatuses[file.id] ?? "unreviewed"} badge={file.role} isHovered={hoveredFileId === file.id} onClick={() => handleSelectFileOverview(file.id)} onMouseEnter={() => onHoverFile?.(file.id)} onMouseLeave={() => onHoverFile?.(null)} />
      ))}
    </div>
  );

  const renderModuleInspector = () => {
    if (!moduleSummary) return null;
    const modId = moduleSummary.node.id;
    const folderPath = modId.replace(/^module:/, "");
    const { externalInboundCount, internalImportCount } = getModuleImportStats(dataset, modId);
    const contentHash = getShortContentHash(`${modId}:${moduleSummary.files.map((f) => f.id).join(",")}`);
    const cacheKey = `${modId}@${contentHash}`;
    const roleEntries = Object.entries(moduleSummary.roleCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const summaryText = `${folderPath} groups ${moduleSummary.files.length} files with ${externalInboundCount} external inbound imports and ${internalImportCount} internal imports. ${moduleSummary.entryPoints.length} entry points exposed.`;

    return (
      <div className="flex flex-1 flex-col overflow-y-auto">
        <StickyHeader title={folderPath} kindLabel="Module" canGoBack={canGoBack} onBack={onBack} onClose={onClose} />
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-2">
          <span className="flex items-center gap-1.5 text-xs text-zinc-400"><FolderGit2 className="h-3.5 w-3.5 text-emerald-400" /> Review</span>
          <ReviewStatusControl value={reviewStatuses[modId] ?? "unreviewed"} onChange={(status) => onChangeReviewStatus(modId, status)} />
        </div>
        <UnderlineTabs tabs={[{ id: "structure", label: "Structure" }, { id: "explanation", label: "Explanation" }]} value={subTab} onChange={setSubTab} />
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
                <span className="flex items-center gap-2 text-zinc-300"><span className={`h-1.5 w-1.5 rounded-full ${ROLE_DOT_COLORS[role] ?? "bg-zinc-500"}`} />{role}</span>
                <span className="font-mono text-xs tabular-nums text-zinc-400">{count}</span>
              </div>
            ))}
            <SectionHeading title="Files" meta={moduleSummary.files.length} />
            {moduleSummary.files.slice(0, moduleFileLimit).map((file) => (
              <LedgerFileRow key={file.id} label={file.id.replace(/^file:/, "")} role={file.role} reviewStatus={reviewStatuses[file.id] ?? "unreviewed"} badge={file.role} {...fileRowProps(file.id)} />
            ))}
            {moduleSummary.files.length > moduleFileLimit && (
              <button type="button" onClick={() => setModuleFileLimit((prev) => prev + MODULE_FILES_PAGE_SIZE)} className="w-full border-b border-white/[0.06] px-4 py-2 text-center font-mono text-xs text-zinc-400 transition-colors hover:bg-white/[0.04] hover:text-zinc-200">
                Show {Math.min(MODULE_FILES_PAGE_SIZE, moduleSummary.files.length - moduleFileLimit)} more ({moduleSummary.files.length - moduleFileLimit} remaining)
              </button>
            )}
            {moduleSummary.entryPoints.length > 0 && (
              <>
                <SectionHeading title="Entry points" meta={moduleSummary.entryPoints.length} />
                {moduleSummary.entryPoints.map((ep) => (
                  <button key={ep.id} type="button" onClick={() => onSelectEntryPoint(ep.id)} className="flex h-8 w-full items-center justify-between border-b border-white/[0.06] px-4 text-left transition-colors hover:bg-white/[0.04] active:scale-[0.98]">
                    <span className="truncate font-mono text-xs text-zinc-200">{ep.label ?? ep.id}</span>
                    <span className="font-mono text-xs text-emerald-400">Open Flow</span>
                  </button>
                ))}
              </>
            )}
          </div>
        ) : (
          <ExplanationBlock contentHash={contentHash} cached={explanationCache.get(cacheKey)} isExplaining={isExplaining} emptyHint="Generate a structural summary for this module." dataset={dataset} onExplain={() => triggerExplain(cacheKey, summaryText)} onSelectNode={onSelectNode} />
        )}
      </div>
    );
  };

  const renderFileInspector = (fileNode: FileNode) => {
    const relPath = fileNode.id.replace(/^file:/, "");
    const folderPath = fileNode.parentId?.replace(/^module:/, "") ?? "root";
    const { loc, isEstimated } = getFileLocEstimate(dataset, fileNode.id);
    const contentHash = getShortContentHash(fileNode.id, fileNode.hash);
    const cacheKey = `${fileNode.id}@${contentHash}`;
    const inboundWalk = walkFileGraph({ dataset, startFileId: fileNode.id, direction: "inbound", maxDepth: 2 });
    const outboundWalk = walkFileGraph({ dataset, startFileId: fileNode.id, direction: "outbound", maxDepth: 2 });
    const activeWalk = walkDirection === "inbound" ? inboundWalk : outboundWalk;
    const unresolvedHere = (dataset.graph.unresolved ?? []).filter((u) => u.from === fileNode.id || u.from.includes(relPath));
    const neighbors = Array.from(new Map([...inboundWalk.step1, ...outboundWalk.step1].map((item) => [item.fileId, item])).values());
    const routeCount = dataset.entryPoints.filter((ep) => ep.parentId === fileNode.id).length;
    const functionsInFile = dataset.graph.nodes
      .filter((n): n is FunctionNode => n.kind === "function" && n.parentId === fileNode.id)
      .sort((a, b) => (a.startLine ?? 0) - (b.startLine ?? 0));
    const calledSymbolsByPair = new Map<string, string[]>();
    for (const edge of dataset.graph.edges) {
      if (edge.kind !== "calls") continue;
      const fromFile = getFileIdForNode(dataset.allNodesById, edge.from);
      const toFile = getFileIdForNode(dataset.allNodesById, edge.to);
      if (!fromFile || !toFile || fromFile === toFile) continue;
      if (fromFile !== fileNode.id && toFile !== fileNode.id) continue;
      const sym = dataset.functionMeta[edge.to]?.name ?? edge.to.split("#")[1];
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

    return (
      <div className="flex flex-1 flex-col overflow-y-auto">
        <StickyHeader title={relPath} kindLabel="File" canGoBack={canGoBack} onBack={onBack} onClose={onClose} />
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-2">
          <label className="flex items-center gap-1.5 text-xs text-zinc-400">
            Role
            <select value={fileNode.role} onChange={(e) => onChangeFileRole(fileNode.id, e.target.value)} className="h-6 rounded border border-white/[0.08] bg-[#12151c] px-1.5 font-mono text-xs text-zinc-200 focus:border-emerald-400/50 focus:outline-none">
              {EDITABLE_FILE_ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
            </select>
          </label>
          <ReviewStatusControl value={reviewStatuses[fileNode.id] ?? "unreviewed"} onChange={(status) => onChangeReviewStatus(fileNode.id, status)} />
        </div>
        <UnderlineTabs tabs={[{ id: "structure", label: "Structure" }, { id: "explanation", label: "Explanation" }]} value={subTab} onChange={setSubTab} />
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
              <div className="border-b border-white/[0.06] px-4 py-2.5 text-xs text-zinc-500">No functions indexed.</div>
            ) : (
              functionsInFile.map((fn) => {
                const fnName = dataset.functionMeta[fn.id]?.name ?? fn.id.split("#")[1] ?? fn.id;
                const lineRange = fn.startLine !== undefined ? (fn.endLine ? `${fn.startLine}-${fn.endLine}` : `${fn.startLine}`) : undefined;
                return (
                  <button key={fn.id} type="button" onClick={() => onSelectNode(fn.id)} className="flex h-8 w-full items-center justify-between gap-2 border-b border-white/[0.06] px-4 text-left transition-colors hover:bg-white/[0.04] active:scale-[0.98]">
                    <span className="truncate font-mono text-xs text-zinc-200">{fnName}</span>
                    {lineRange && <span className="shrink-0 font-mono text-[0.6875rem] tabular-nums text-zinc-500">{lineRange}</span>}
                  </button>
                );
              })
            )}
            <div className="flex h-9 items-center gap-2 border-b border-white/[0.08] bg-white/[0.02] px-4">
              <button type="button" onClick={() => setWalkDirection("inbound")} className={`text-xs font-medium transition-colors ${walkDirection === "inbound" ? "text-emerald-300" : "text-zinc-500 hover:text-zinc-300"}`}>
                Blast Radius ({inboundWalk.step1.length + inboundWalk.step2.length})
              </button>
              <span className="text-zinc-700">/</span>
              <button type="button" onClick={() => setWalkDirection("outbound")} className={`text-xs font-medium transition-colors ${walkDirection === "outbound" ? "text-emerald-300" : "text-zinc-500 hover:text-zinc-300"}`}>
                Dependency Chain ({outboundWalk.step1.length + outboundWalk.step2.length})
              </button>
            </div>
            {activeWalk.step1.length === 0 && activeWalk.step2.length === 0 ? (
              <div className="border-b border-white/[0.06] px-4 py-3 text-xs text-zinc-500">No {walkDirection === "inbound" ? "inbound callers" : "outbound imports"} recorded.</div>
            ) : (
              <>
                {[...activeWalk.step1, ...activeWalk.step2].map((entry) => (
                  <LedgerFileRow key={`d${entry.depth}-${entry.fileId}`} label={entry.relPath} role={entry.role} badge={entry.depth === 1 ? (entry.badges[0] ?? "1-hop") : "2-hop"} hint={formatCalledHint(entry.fileId, entry.depth)} count={entry.edgeCount} {...fileRowProps(entry.fileId)} />
                ))}
                {activeWalk.furtherOutCount > 0 && <div className="border-b border-white/[0.06] px-4 py-1.5 font-mono text-[0.6875rem] tabular-nums text-zinc-500">+{activeWalk.furtherOutCount} further out beyond 2 hops</div>}
              </>
            )}
            <UnresolvedSection items={unresolvedHere} />
          </div>
        ) : (
          <div>
            <ExplanationBlock contentHash={contentHash} cached={explanationCache.get(cacheKey)} isExplaining={isExplaining} emptyHint={`Generate a structural explanation for ${relPath}.`} dataset={dataset} onExplain={() => triggerExplain(cacheKey, summaryText)} onSelectNode={onSelectNode} />
            <SectionHeading title="Neighbor files" meta={neighbors.length} />
            {neighbors.map((entry) => (
              <LedgerFileRow key={entry.fileId} label={entry.relPath} role={entry.role} reviewStatus={reviewStatuses[entry.fileId] ?? "unreviewed"} count={entry.edgeCount} {...fileRowProps(entry.fileId)} />
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderNodeInspector = () => {
    if (!selectedNode) return null;
    const fnMeta = selectedNode.kind === "function" ? dataset.functionMeta[selectedNode.id] : undefined;
    const title = selectedNode.kind === "function" ? fnMeta?.name ?? selectedNode.id.split("#")[1] ?? selectedNode.id : selectedNode.id.replace(/^(module|file|entry):/, "");
    const blast = computeBlastRadius(dataset, selectedNode.id);
    const unresolvedHere = (dataset.graph.unresolved ?? []).filter((u) => u.from === selectedNode.id);
    const isCycleMember = dataset.issues.some((i) => i.kind === "cycle" && i.cyclePath.includes(selectedNode.id));

    return (
      <div className="flex flex-1 flex-col overflow-hidden">
        <StickyHeader title={title} kindLabel={selectedNode.kind === "entry_point" ? "Entry" : "Function"} canGoBack={canGoBack} onBack={onBack} onClose={onClose} />
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-2">
          {(Boolean(activeEntryPointId) || selectedNode.kind === "function" || selectedNode.kind === "entry_point") && (
            <div className="inline-flex rounded border border-white/[0.08] bg-white/[0.02] p-0.5">
              {(["plain", "code"] as const).map((mode) => (
                <button key={mode} type="button" onClick={() => onViewModeChange(mode)} className={`rounded-sm px-2 py-0.5 text-xs font-medium transition-colors active:scale-[0.98] ${viewMode === mode ? "bg-white/[0.08] text-zinc-100" : "text-zinc-500 hover:text-zinc-300"}`}>
                  {mode === "plain" ? "Plain" : "Code"}
                </button>
              ))}
            </div>
          )}
          <ReviewStatusControl value={reviewStatuses[selectedNode.id] ?? "unreviewed"} onChange={(status) => onChangeReviewStatus(selectedNode.id, status)} />
        </div>
        <div className="flex-1 overflow-y-auto">
          <div className="border-b border-white/[0.08] px-4 py-3 text-xs">
            {viewMode === "plain" ? (
              <p className="text-[0.8125rem] leading-relaxed text-zinc-300">
                {fnMeta?.jsdoc ??
                  fnMeta?.deterministicFallback ??
                  (selectedNode.kind === "entry_point"
                    ? `Entry point ${selectedNode.label ?? title}`
                    : "Function node")}
              </p>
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
                <code className="block overflow-x-auto font-mono text-xs text-emerald-300">{fnMeta?.signature ?? title}</code>
              </div>
            )}
          </div>
          <SectionHeading title="Blast radius" meta={`${blast.upstream.length} up · ${blast.downstream.length} down`} />
          {([{ label: "Callers", ids: blast.upstream, Icon: ArrowUpRight }, { label: "Dependencies", ids: blast.downstream, Icon: ArrowDownRight }] as const).map(({ label, ids, Icon }) =>
            ids.length > 0 && (
              <div key={label} className="border-b border-white/[0.06] px-4 py-2">
                <div className="mb-1.5 flex items-center gap-1 text-[0.6875rem] text-zinc-500"><Icon className="h-3 w-3" /> {label}</div>
                <div className="flex flex-wrap gap-1">
                  {ids.map((id) => (
                    <button key={id} type="button" onClick={() => onSelectNode(id)} className="rounded border border-white/[0.08] px-1.5 py-0.5 font-mono text-xs text-zinc-300 transition-colors hover:border-emerald-400/50 active:scale-[0.98]">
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
                <div className="text-xs text-amber-300/80">Participates in a mutual recursion loop; back-edge routed in amber.</div>
              </div>
            </div>
          )}
        </div>
        <div className="border-t border-white/[0.08] p-3">
          <button type="button" onClick={() => { setCopiedFocus(true); window.setTimeout(() => setCopiedFocus(false), 1800); }} className="flex h-8 w-full items-center justify-center gap-2 rounded border border-emerald-500/30 bg-emerald-500/10 px-3 text-[0.8125rem] font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20 active:scale-[0.98]">
            {copiedFocus ? <><Check className="h-3.5 w-3.5" /> Focus staged (copied)</> : <><Terminal className="h-3.5 w-3.5" /> Focus in Antigravity <Copy className="ml-auto h-3 w-3 opacity-60" /></>}
          </button>
        </div>
      </div>
    );
  };

  const renderAskTab = () => (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto">
        {messages.length === 0 ? (
          <div>
            <div className="border-b border-white/[0.08] px-4 py-3">
              <div className="text-[0.8125rem] font-medium text-zinc-100">Ask about {dataset.repoName}</div>
              <p className="mt-1 text-xs leading-relaxed text-zinc-500">Graph-grounded answers. Select any file chip to inspect it.</p>
            </div>
            <SectionHeading title="Starter questions" />
            {starterQuestions.map((q) => (
              <button key={q} type="button" onClick={() => submitAsk(q)} className="flex h-8 w-full items-center border-b border-white/[0.06] px-4 text-left font-mono text-xs text-zinc-300 transition-colors hover:bg-white/[0.04] hover:text-emerald-300 active:scale-[0.98]">
                <span className="truncate">{q}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {messages.map((msg) => (
              <div key={msg.id} className="px-4 py-3 text-xs">
                <div className="mb-1 text-[0.6875rem] font-medium text-zinc-500">{msg.role === "user" ? "You" : "TraceFlow"}</div>
                {msg.role === "assistant" ? <RichProse text={msg.text} dataset={dataset} onSelectNode={handleSelectFileOverview} /> : <p className="text-[0.8125rem] text-zinc-200">{msg.text}</p>}
                {msg.fileIds && msg.fileIds.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {msg.fileIds.map((fid) => (
                      <button key={fid} type="button" onClick={() => handleSelectFileOverview(fid)} className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-xs text-emerald-200 transition-colors hover:bg-emerald-500/20 active:scale-[0.98]">
                        <FileCode2 className="h-3 w-3 text-emerald-400" />
                        {fid.replace(/^file:/, "")}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); submitAsk(askInput); }} className="border-t border-white/[0.08] p-3">
        <div className="flex h-8 items-center gap-2 rounded border border-white/[0.08] bg-white/[0.02] px-2.5 focus-within:border-emerald-400/50">
          <input type="text" value={askInput} onChange={(e) => setAskInput(e.target.value)} placeholder="Ask about routes, blast radius, cycles…" className="min-w-0 flex-1 bg-transparent font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none" />
          <button type="submit" disabled={!askInput.trim()} aria-label="Send question" className="rounded p-1 text-emerald-400 transition-colors hover:bg-emerald-500/15 disabled:opacity-40 active:scale-[0.98]">
            <Send className="h-3.5 w-3.5" />
          </button>
        </div>
      </form>
    </div>
  );

  return (
    <aside className="flex h-full w-full shrink-0 flex-col border-l border-white/[0.08] bg-[#0b0d11] text-zinc-100">
      <UnderlineTabs tabs={[{ id: "overview", label: "Overview" }, { id: "ask", label: "Ask" }]} value={topTab} onChange={setTopTab} />
      {topTab === "ask" ? renderAskTab() : !selectedNode ? renderOverviewRepo() : selectedNode.kind === "module" && moduleSummary ? renderModuleInspector() : selectedNode.kind === "file" ? renderFileInspector(selectedNode) : renderNodeInspector()}
    </aside>
  );
}
