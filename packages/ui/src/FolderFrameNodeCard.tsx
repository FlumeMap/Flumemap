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
  const metaParts: string[] = [];
  if (frame.directFileCount > 0) metaParts.push(`${frame.directFileCount} direct`);
  if (frame.collapsedChain) metaParts.push("collapsed chain");
  else if (frame.groupCount > 0) metaParts.push(`${frame.groupCount} ${frame.groupCount === 1 ? "group" : "groups"}`);

  return (
    <div
      data-frame={frame.dirPath}
      className={`h-full w-full border border-white/[0.075] transition-colors duration-150 hover:border-white/[0.14] ${
        isOuter
          ? "rounded-[10px] bg-white/[0.012]"
          : "rounded-lg bg-white/[0.008]"
      }`}
    >
      <div className="pointer-events-none absolute left-[11px] top-[7px] inline-flex max-w-[calc(100%-22px)] items-center gap-1.5 font-mono text-[0.65625rem] font-medium leading-none tracking-[0.01em] text-zinc-500 select-none">
        {isOuter && <Folder className="h-[11px] w-[11px] shrink-0 text-zinc-500/90" />}
        <span className="truncate">{frame.label}/</span>
        {metaParts.length > 0 && (
          <span className="shrink-0 text-[0.625rem] font-normal text-zinc-600">
            {metaParts.join(" · ")}
          </span>
        )}
      </div>
    </div>
  );
});
