import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Edge } from "@xyflow/react";
import type { TraceFlowEdgeData } from "./TraceFlowEdge.js";

const VIEWPORT_MARGIN_PX = 8;

export interface EdgeContextMenuProps {
  /** Viewport-relative cursor coordinates where the popover should open. */
  position: { x: number; y: number };
  /** Overlapping edges at the cursor, ordered closest-first. */
  edges: Edge[];
  /** Currently selected edge ID, if any. */
  selectedEdgeId?: string | null;
  /** Invoked when the user hovers or leaves an edge item in the menu. */
  onHoverEdge?: (edgeId: string | null) => void;
  /** Invoked when the user chooses an edge from the menu. */
  onSelectEdge: (edgeId: string) => void;
  /** Invoked when the menu should close (selection, outside click, or Escape). */
  onClose: () => void;
}

interface EdgeFileData extends TraceFlowEdgeData {
  sourceFile?: string;
  targetFile?: string;
  sourceFiles?: string[];
  targetFiles?: string[];
}

interface IndicatorStyle {
  dotClass: string;
  label: string;
}

function getEdgeIndicator(edge: Edge, isSelected: boolean): IndicatorStyle {
  const data = edge.data as TraceFlowEdgeData | undefined;
  const visual = data?.visual;

  if (visual?.isCycle) {
    return { dotClass: "bg-amber-400", label: "Cycle" };
  }
  if (visual?.isInbound) {
    return { dotClass: "bg-emerald-400", label: "Inbound" };
  }
  if (visual?.isOutbound) {
    return { dotClass: "bg-amber-400", label: "Outbound" };
  }
  if (visual?.isActive || visual?.isSelected || isSelected) {
    const dotClass = (data?.offset ?? 0) < 0 ? "bg-amber-400" : "bg-emerald-400";
    return { dotClass, label: "Active" };
  }
  return { dotClass: "bg-zinc-600", label: "Edge" };
}

function getEdgeLabel(edge: Edge): string | null {
  const data = edge.data as TraceFlowEdgeData | undefined;
  const raw = data?.label ?? edge.label;
  if (typeof raw === "string" && raw.trim().length > 0) return raw;
  if (typeof raw === "number") return String(raw);
  return null;
}

function formatModuleFile(
  moduleNodeId: string,
  files?: string[],
  singleFile?: string,
): string {
  const strippedModule = moduleNodeId.replace(/^module:/, "");
  const primaryFile = singleFile ?? files?.[0];
  if (!primaryFile) return strippedModule;

  const modSegment = strippedModule.split("/").filter(Boolean).pop() ?? strippedModule;
  const cleanedFile = primaryFile.replace(/^file:/, "");
  const fileName = cleanedFile.split("/").filter(Boolean).pop() ?? cleanedFile;
  const extraCount = files && files.length > 1 ? ` +${files.length - 1}` : "";
  return `${modSegment}/${fileName}${extraCount}`;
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

/**
 * Right-click disambiguation popover for selecting among overlapping React Flow edges
 * at the cursor position.
 */
export function EdgeContextMenu({
  position,
  edges,
  selectedEdgeId = null,
  onHoverEdge,
  onSelectEdge,
  onClose,
}: EdgeContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ x: number; y: number }>(() =>
    clampToViewport(position.x, position.y, 260, 220),
  );

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setCoords(clampToViewport(position.x, position.y, rect.width, rect.height));
  }, [position.x, position.y, edges.length]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (menuRef.current && target instanceof Node && !menuRef.current.contains(target)) {
        onClose();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  if (edges.length === 0) return null;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Overlapping edges"
      style={{ left: coords.x, top: coords.y }}
      className="fixed z-50 max-h-64 w-max min-w-56 max-w-88 overflow-y-auto rounded-md border border-white/[0.1] bg-[#0b0d11] p-1 font-mono text-xs text-zinc-200 shadow-xl"
    >
      <div className="px-2 py-1 text-[0.625rem] uppercase tracking-wider text-zinc-500">
        Select edge ({edges.length})
      </div>
      <div className="flex flex-col" onMouseLeave={() => onHoverEdge?.(null)}>
        {edges.map((edge) => {
          const isSelected = edge.id === selectedEdgeId;
          const indicator = getEdgeIndicator(edge, isSelected);
          const edgeLabel = getEdgeLabel(edge);
          const edgeData = edge.data as EdgeFileData | undefined;
          const sourceText = formatModuleFile(
            edge.source,
            edgeData?.sourceFiles,
            edgeData?.sourceFile,
          );
          const targetText = formatModuleFile(
            edge.target,
            edgeData?.targetFiles,
            edgeData?.targetFile,
          );

          return (
            <button
              key={edge.id}
              type="button"
              role="menuitem"
              onMouseEnter={() => onHoverEdge?.(edge.id)}
              onClick={() => {
                onHoverEdge?.(null);
                onSelectEdge(edge.id);
                onClose();
              }}
              className={`flex w-full items-center gap-2 rounded px-2 py-2 text-left text-[0.6875rem] transition-colors ${
                isSelected
                  ? "bg-emerald-400/10 text-emerald-300"
                  : "text-zinc-200 hover:bg-white/[0.06]"
              }`}
            >
              <span
                title={indicator.label}
                aria-label={indicator.label}
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${indicator.dotClass}`}
              />
              <span className="min-w-0 flex-1 truncate">
                <span className="text-emerald-400">{sourceText}</span>
                <span className="mx-1 text-zinc-500">→</span>
                <span className="text-amber-300">{targetText}</span>
              </span>
              {edgeLabel !== null && (
                <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[0.625rem] leading-none text-zinc-400 tabular-nums">
                  {edgeLabel}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
