import type { FocusTone } from "@flumemap/core";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { BlastPathHover } from "../graph-highlight.js";
import type { PrototypeDataset, ViewMode } from "../types.js";
import { DetailLedger } from "./DetailLedger.js";
import { applyRoleOverrides, type ReviewStatus } from "./helpers.js";

const DEFAULT_WIDTH = 400;
const MIN_WIDTH = 320;
const MAX_WIDTH = 560;

export interface RightDetailPaneProps {
  dataset: PrototypeDataset;
  selectedNodeId: string | null;
  activeEntryPointId?: string | null;
  hoveredFileId?: string | null;
  viewMode: ViewMode;
  canGoBack?: boolean;
  onBack?: () => void;
  onFocusNode?: (nodeId: string, tone?: FocusTone) => void;
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
  onSelectFile: (fileId: string) => void;
  onHoverFile?: (fileId: string | null) => void;
  onHoverNode?: (nodeId: string | null) => void;
  onHoverBlastTarget?: (hover: BlastPathHover | null) => void;
  onSelectEntryPoint: (entryPointId: string) => void;
  onViewModeChange: (mode: ViewMode) => void;
}

/**
 * Right detail pane backed by DetailLedger with local review-status and
 * file-role override state plus a drag-resizable left edge (320px–560px)
 * and an Expand toggle (~55vw).
 */
export function RightDetailPane({
  dataset,
  selectedNodeId,
  activeEntryPointId,
  hoveredFileId,
  viewMode,
  canGoBack,
  onBack,
  onFocusNode,
  onClose,
  onSelectNode,
  onSelectFile,
  onHoverFile,
  onHoverNode,
  onHoverBlastTarget,
  onSelectEntryPoint,
  onViewModeChange,
}: RightDetailPaneProps) {
  const [reviewStatuses, setReviewStatuses] = useState<Record<string, ReviewStatus>>({});
  const [roleOverrides, setRoleOverrides] = useState<Record<string, string>>({});
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const effectiveDataset = useMemo(
    () => applyRoleOverrides(dataset, roleOverrides),
    [dataset, roleOverrides],
  );

  const handleChangeReviewStatus = useCallback((nodeId: string, status: ReviewStatus) => {
    setReviewStatuses((prev) => ({ ...prev, [nodeId]: status }));
  }, []);

  const handleChangeFileRole = useCallback((fileId: string, role: string) => {
    setRoleOverrides((prev) => ({ ...prev, [fileId]: role }));
  }, []);

  const handleSelectNode = useCallback(
    (id: string) => {
      if (id.startsWith("file:")) {
        onSelectFile(id);
      } else {
        onSelectNode(id);
      }
    },
    [onSelectFile, onSelectNode],
  );

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      cleanupRef.current?.();
      const startX = event.clientX;
      const startWidth = width;
      setIsResizing(true);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const nextWidth = Math.min(
          MAX_WIDTH,
          Math.max(MIN_WIDTH, startWidth + (startX - moveEvent.clientX)),
        );
        setWidth(nextWidth);
      };

      const stopResizing = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", stopResizing);
        window.removeEventListener("pointercancel", stopResizing);
        cleanupRef.current = null;
        setIsResizing(false);
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", stopResizing);
      window.addEventListener("pointercancel", stopResizing);
      cleanupRef.current = stopResizing;
    },
    [width],
  );

  const paneWidthStyle = isExpanded ? "55vw" : width;

  return (
    <div
      style={{ width: paneWidthStyle }}
      className={`relative flex h-full shrink-0 ${isResizing ? "select-none" : ""}`}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize detail panel"
        aria-valuenow={width}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        onPointerDown={(e) => {
          setIsExpanded(false);
          handleResizePointerDown(e);
        }}
        className={`absolute inset-y-0 -left-0.5 z-20 w-1 cursor-col-resize transition-colors ${
          isResizing ? "bg-cyan-400/70" : "bg-transparent hover:bg-cyan-400/40"
        }`}
      />
      <DetailLedger
        dataset={effectiveDataset}
        selectedNodeId={selectedNodeId}
        activeEntryPointId={activeEntryPointId}
        hoveredFileId={hoveredFileId}
        viewMode={viewMode}
        canGoBack={canGoBack}
        isExpanded={isExpanded}
        onToggleExpand={() => setIsExpanded((prev) => !prev)}
        reviewStatuses={reviewStatuses}
        onChangeReviewStatus={handleChangeReviewStatus}
        onChangeFileRole={handleChangeFileRole}
        onBack={onBack}
        onFocusNode={onFocusNode}
        onClose={onClose}
        onSelectNode={handleSelectNode}
        onSelectFile={onSelectFile}
        onHoverFile={onHoverFile}
        onHoverNode={onHoverNode}
        onHoverBlastTarget={onHoverBlastTarget}
        onSelectEntryPoint={onSelectEntryPoint}
        onViewModeChange={onViewModeChange}
      />
    </div>
  );
}
