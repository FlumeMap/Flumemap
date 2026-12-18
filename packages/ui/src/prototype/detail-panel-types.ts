import type { PrototypeDataset, ViewMode } from "./types.js";

export type ReviewStatus = "unreviewed" | "reviewed" | "flagged";

export const REVIEW_STATUSES: readonly ReviewStatus[] = [
  "unreviewed",
  "reviewed",
  "flagged",
] as const;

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
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
  onSelectFile: (fileId: string) => void;
  onHoverFile?: (fileId: string | null) => void;
  onSelectEntryPoint: (entryPointId: string) => void;
  onViewModeChange: (mode: ViewMode) => void;
}
