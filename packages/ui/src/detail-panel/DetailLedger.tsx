import type { FocusTone } from "@flumemap/core";
import { useEffect, useMemo, useState } from "react";
import type { BlastPathHover } from "../graph-highlight.js";
import type { WalkDirection } from "../graph-walk.js";
import type { PrototypeDataset, ViewMode } from "../types.js";
import { answerFromDataset } from "./ask-helpers.js";
import { AskTab, type AskMessage } from "./AskTab.js";
import { computeRepoOverviewMetrics, type ReviewStatus } from "./helpers.js";
import {
  FileInspector,
  NodeInspector,
} from "./FileNodeInspectors.js";
import {
  MODULE_FILES_PAGE_SIZE,
  ModuleInspector,
  RepoOverview,
} from "./RepoModuleInspectors.js";
import { UnderlineTabs, type CachedExplanation } from "./primitives.js";

const explanationCache = new Map<string, CachedExplanation>();

export interface DetailLedgerProps {
  dataset: PrototypeDataset;
  selectedNodeId: string | null;
  activeEntryPointId?: string | null;
  hoveredFileId?: string | null;
  viewMode: ViewMode;
  canGoBack?: boolean;
  reviewStatuses: Record<string, ReviewStatus>;
  onChangeReviewStatus: (nodeId: string, status: ReviewStatus) => void;
  onChangeFileRole: (fileId: string, role: string) => void;
  onBack?: () => void;
  onFocusNode?: (nodeId: string, tone?: FocusTone) => void;
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
  onSelectFile: (fileId: string) => void;
  onHoverFile?: (fileId: string | null) => void;
  onHoverBlastTarget?: (hover: BlastPathHover | null) => void;
  onSelectEntryPoint: (entryPointId: string) => void;
  onViewModeChange: (mode: ViewMode) => void;
}

export function DetailLedger({
  dataset,
  selectedNodeId,
  activeEntryPointId,
  hoveredFileId,
  viewMode,
  canGoBack,
  reviewStatuses,
  onChangeReviewStatus,
  onChangeFileRole,
  onBack,
  onFocusNode,
  onClose,
  onSelectNode,
  onSelectFile,
  onHoverFile,
  onHoverBlastTarget,
  onSelectEntryPoint,
  onViewModeChange,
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
  const moduleSummary =
    selectedNode?.kind === "module"
      ? dataset.modules.find((m) => m.node.id === selectedNode.id)
      : undefined;

  useEffect(() => {
    setIsExplaining(false);
    setModuleFileLimit(MODULE_FILES_PAGE_SIZE);
  }, [selectedNodeId]);

  const repoMetrics = useMemo(
    () => computeRepoOverviewMetrics(dataset, reviewStatuses),
    [dataset, reviewStatuses],
  );
  const starterQuestions = useMemo(() => {
    const base = [
      "Where does execution start?",
      "Which files have the highest blast radius?",
      "Are there any cycles or unresolved imports?",
    ];
    return selectedNode?.kind === "file"
      ? [`Explain ${selectedNode.id.replace(/^file:/, "")}`, ...base.slice(0, 2)]
      : base;
  }, [selectedNode]);

  const handleSelectFileOverview = (fileId: string) => {
    onSelectFile(fileId);
    setTopTab("overview");
  };

  const getFileRowProps = (fileId: string) => ({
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
    setMessages((prev) => [
      ...prev,
      { id: `u-${ts}`, role: "user", text: trimmed },
      { id: `a-${ts}`, role: "assistant", text: answer.text, fileIds: answer.fileIds },
    ]);
    setAskInput("");
  };

  const handleCopyFocus = () => {
    if (selectedNode) {
      onFocusNode?.(selectedNode.id);
    }
    setCopiedFocus(true);
    window.setTimeout(() => setCopiedFocus(false), 1800);
  };

  return (
    <aside className="flex h-full w-full shrink-0 flex-col border-l border-white/[0.08] bg-[#0b0d11] text-zinc-100">
      <UnderlineTabs
        tabs={[
          { id: "overview", label: "Overview" },
          { id: "ask", label: "Ask" },
        ]}
        value={topTab}
        onChange={setTopTab}
      />
      {topTab === "ask" ? (
        <AskTab
          dataset={dataset}
          messages={messages}
          starterQuestions={starterQuestions}
          askInput={askInput}
          onAskInputChange={setAskInput}
          onSubmitAsk={submitAsk}
          onSelectFileOverview={handleSelectFileOverview}
        />
      ) : !selectedNode ? (
        <RepoOverview
          dataset={dataset}
          repoMetrics={repoMetrics}
          reviewStatuses={reviewStatuses}
          hoveredFileId={hoveredFileId}
          onSelectFileOverview={handleSelectFileOverview}
          onHoverFile={onHoverFile}
        />
      ) : selectedNode.kind === "module" && moduleSummary ? (
        <ModuleInspector
          dataset={dataset}
          moduleSummary={moduleSummary}
          reviewStatuses={reviewStatuses}
          subTab={subTab}
          onSubTabChange={setSubTab}
          moduleFileLimit={moduleFileLimit}
          onShowMoreFiles={() => setModuleFileLimit((prev) => prev + MODULE_FILES_PAGE_SIZE)}
          canGoBack={canGoBack}
          onBack={onBack}
          onFocusNode={onFocusNode}
          onClose={onClose}
          onChangeReviewStatus={onChangeReviewStatus}
          onSelectEntryPoint={onSelectEntryPoint}
          onSelectNode={onSelectNode}
          getFileRowProps={getFileRowProps}
          cachedExplanation={(key) => explanationCache.get(key)}
          isExplaining={isExplaining}
          onTriggerExplain={triggerExplain}
        />
      ) : selectedNode.kind === "file" ? (
        <FileInspector
          dataset={dataset}
          fileNode={selectedNode}
          viewMode={viewMode}
          reviewStatuses={reviewStatuses}
          subTab={subTab}
          onSubTabChange={setSubTab}
          walkDirection={walkDirection}
          onWalkDirectionChange={setWalkDirection}
          canGoBack={canGoBack}
          onBack={onBack}
          onFocusNode={onFocusNode}
          onClose={onClose}
          onChangeFileRole={onChangeFileRole}
          onChangeReviewStatus={onChangeReviewStatus}
          onSelectNode={onSelectNode}
          getFileRowProps={getFileRowProps}
          cachedExplanation={(key) => explanationCache.get(key)}
          isExplaining={isExplaining}
          onTriggerExplain={triggerExplain}
        />
      ) : (
        <NodeInspector
          dataset={dataset}
          selectedNode={selectedNode}
          activeEntryPointId={activeEntryPointId}
          viewMode={viewMode}
          reviewStatuses={reviewStatuses}
          copiedFocus={copiedFocus}
          onCopyFocus={handleCopyFocus}
          canGoBack={canGoBack}
          onBack={onBack}
          onFocusNode={onFocusNode}
          onClose={onClose}
          onViewModeChange={onViewModeChange}
          onChangeReviewStatus={onChangeReviewStatus}
          onSelectNode={onSelectNode}
          onHoverBlastTarget={onHoverBlastTarget}
        />
      )}
    </aside>
  );
}
