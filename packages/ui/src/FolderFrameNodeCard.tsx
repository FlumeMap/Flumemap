import { memo } from "react";
import { type NodeProps } from "@xyflow/react";
import { Folder } from "lucide-react";
import type { FolderFrame } from "./folder-folding.js";

interface FolderFrameNodeData {
  frame: FolderFrame;
}

/**
 * Quiet compound container frame for nested Architecture Map folders.
 * Uses subtle 1px borders and muted top-left labels so module cards and edges
 * keep primary visual contrast.
 */
export const FolderFrameNodeCard = memo(function FolderFrameNodeCard({ data }: NodeProps) {
  const { frame } = data as unknown as FolderFrameNodeData;
  const isOuter = frame.parentFrameId === null;
  const hasMergedDirectCard = frame.directFileCount > 0;
  const metaParts: string[] = [];
  if (frame.collapsedChain) metaParts.push("collapsed chain");
  else if (frame.groupCount > 0) metaParts.push(`${frame.groupCount} ${frame.groupCount === 1 ? "group" : "groups"}`);

  return (
    <div
      data-frame={frame.dirPath}
      className={`h-full w-full border border-white/[0.08] bg-white/[0.015] transition-colors duration-150 hover:border-white/[0.15] ${
        isOuter ? "rounded-[10px]" : "rounded-lg"
      }`}
    >
      {/* Mixed folders show their own name on the merged direct-files ModuleNodeCard header. */}
      {!hasMergedDirectCard && (
        <div className="pointer-events-none absolute left-[12px] top-[8px] inline-flex max-w-[calc(100%-24px)] items-center gap-1.5 font-mono text-[12.5px] font-medium leading-none tracking-[0.01em] text-zinc-300 select-none">
          {isOuter && <Folder className="h-3 w-3 shrink-0 text-zinc-400" />}
          <span className="truncate">{frame.label}/</span>
          {metaParts.length > 0 && (
            <span className="shrink-0 text-[11.5px] font-normal text-zinc-400">
              {metaParts.join(" · ")}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
