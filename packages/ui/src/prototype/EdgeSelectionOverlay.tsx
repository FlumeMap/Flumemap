import type { Edge as RFEdge } from "@xyflow/react";
import { EdgeContextMenu } from "./EdgeContextMenu.js";
import type { EdgeContextMenuState } from "./edge-focus-helpers.js";

export interface EdgeSelectionOverlayProps {
  selectedEdge: RFEdge | null;
  onClearSelectedEdge: () => void;
  contextMenu: EdgeContextMenuState | null;
  onHoverContextEdge?: (edgeId: string | null) => void;
  onSelectContextEdge: (edgeId: string) => void;
  onCloseContextMenu: () => void;
}

/**
 * Renders the floating selected-edge status bar and the right-click
 * overlapping-edge disambiguation menu.
 */
export function EdgeSelectionOverlay({
  selectedEdge,
  onClearSelectedEdge,
  contextMenu,
  onHoverContextEdge,
  onSelectContextEdge,
  onCloseContextMenu,
}: EdgeSelectionOverlayProps) {
  return (
    <>
      {selectedEdge && (
        <div className="pointer-events-auto absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded border border-emerald-400/40 bg-[#0b0d11]/95 px-3 py-1.5 font-mono text-xs text-zinc-200 shadow-lg backdrop-blur">
          <span className="text-emerald-400">
            {selectedEdge.source.replace("module:", "")}
          </span>
          <span className="text-zinc-500">→</span>
          <span className="text-amber-300">
            {selectedEdge.target.replace("module:", "")}
          </span>
          {selectedEdge.label && (
            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[0.6875rem] text-zinc-400">
              {String(selectedEdge.label)}
            </span>
          )}
          <button
            type="button"
            onClick={onClearSelectedEdge}
            className="ml-1 text-[0.6875rem] text-zinc-500 transition-colors hover:text-zinc-200"
          >
            Clear
          </button>
        </div>
      )}

      {contextMenu && (
        <EdgeContextMenu
          position={contextMenu.position}
          edges={contextMenu.edges}
          selectedEdgeId={selectedEdge?.id ?? null}
          onHoverEdge={onHoverContextEdge}
          onSelectEdge={onSelectContextEdge}
          onClose={onCloseContextMenu}
        />
      )}
    </>
  );
}
