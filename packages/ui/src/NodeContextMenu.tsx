import type { FocusTone } from "@flumemap/core";
import { Crosshair, Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const VIEWPORT_MARGIN_PX = 8;

export interface NodeContextMenuState {
  position: { x: number; y: number };
  nodeId: string;
  label: string;
}

export interface NodeContextMenuProps {
  menu: NodeContextMenuState;
  onFocusNode: (nodeId: string, tone: FocusTone) => void;
  onAddFocusNode?: (nodeId: string, tone: FocusTone) => void;
  onClose: () => void;
}

function clampToViewport(
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number } {
  if (typeof window === "undefined") return { x, y };
  const maxX = Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - width - VIEWPORT_MARGIN_PX);
  const maxY = Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - height - VIEWPORT_MARGIN_PX);
  return {
    x: Math.max(VIEWPORT_MARGIN_PX, Math.min(x, maxX)),
    y: Math.max(VIEWPORT_MARGIN_PX, Math.min(y, maxY)),
  };
}

/** Right-click context menu for triggering Focus (or Add to Focus) on any Node. */
export function NodeContextMenu({ menu, onFocusNode, onAddFocusNode, onClose }: NodeContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState(() =>
    clampToViewport(menu.position.x, menu.position.y, 196, 88),
  );

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setCoords(clampToViewport(menu.position.x, menu.position.y, rect.width, rect.height));
  }, [menu.position.x, menu.position.y]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && e.target instanceof Node && !ref.current.contains(e.target)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Node actions"
      style={{ left: coords.x, top: coords.y }}
      className="fixed z-50 min-w-48 rounded-md border border-white/[0.1] bg-[#0b0d11] p-1 font-mono text-xs text-zinc-200 shadow-xl shadow-black/50"
    >
      <div className="truncate px-2 py-1 text-[0.625rem] text-zinc-500">
        {menu.label}
      </div>
      <div className="border-t border-white/[0.08] pt-0.5">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onFocusNode(menu.nodeId, "info");
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[0.6875rem] text-zinc-100 transition-colors hover:bg-white/[0.06]"
        >
          <Crosshair className="h-3.5 w-3.5 text-zinc-400" />
          <span>Focus</span>
        </button>
        {onAddFocusNode && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddFocusNode(menu.nodeId, "info");
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[0.6875rem] text-zinc-100 transition-colors hover:bg-white/[0.06]"
          >
            <Plus className="h-3.5 w-3.5 text-zinc-400" />
            <span>Add to Focus</span>
          </button>
        )}
      </div>
    </div>
  );
}
