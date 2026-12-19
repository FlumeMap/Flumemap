import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type EdgeProps,
} from "@xyflow/react";
import { getOffsetBezierPath } from "./bidirectional-offset.js";

export interface TraceFlowEdgeVisualState {
  isInbound: boolean;
  isOutbound: boolean;
  isCycle: boolean;
  isHandles: boolean;
  isHovered: boolean;
  isSelected: boolean;
  isDimmed: boolean;
  isActive: boolean;
}

/** File IDs attached to an edge for focus highlighting, hit-testing, and menus. */
export interface EdgeFileMeta {
  sourceFile?: string;
  targetFile?: string;
  sourceFiles?: string[];
  targetFiles?: string[];
}

export interface TraceFlowEdgeData extends EdgeFileMeta {
  label?: string;
  isFlowEdge?: boolean;
  offset?: number;
  visual?: TraceFlowEdgeVisualState;
}

export function TraceFlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps) {
  const edgeData = data as TraceFlowEdgeData | undefined;
  const visual = edgeData?.visual;
  const isFlowEdge = Boolean(edgeData?.isFlowEdge);
  const offset = edgeData?.offset ?? 0;

  const [edgePath, labelX, labelY] = isFlowEdge
    ? getSmoothStepPath({
        sourceX,
        sourceY,
        targetX,
        targetY,
        sourcePosition,
        targetPosition,
        borderRadius: 6,
      })
    : getOffsetBezierPath({
        sourceX,
        sourceY,
        targetX,
        targetY,
        sourcePosition,
        targetPosition,
        curvature: 0.32,
        offset,
      });

  const isHighlighted = Boolean(
    visual?.isActive || visual?.isHovered || visual?.isSelected || visual?.isCycle,
  );
  const isReverseUnfocused =
    !visual?.isInbound &&
    !visual?.isOutbound &&
    !visual?.isCycle &&
    (visual?.isHovered || visual?.isSelected) &&
    offset < 0;
  const stroke = visual?.isHandles
    ? "#fb7185"
    : visual?.isCycle || visual?.isOutbound || isReverseUnfocused
      ? "#f59e0b"
      : visual?.isInbound || visual?.isSelected || visual?.isHovered
        ? "#34d399"
        : "rgba(255,255,255,0.16)";
  const strokeWidth = isHighlighted ? 1.75 : 1;
  const opacity = visual?.isDimmed && !visual?.isHovered ? 0.18 : 1;
  const markerId = `tf-arrow-${id}`;

  return (
    <>
      <defs>
        <marker
          id={markerId}
          markerWidth="7"
          markerHeight="7"
          viewBox="0 0 7 7"
          refX="6.5"
          refY="3.5"
          orient="auto"
          markerUnits="userSpaceOnUse"
        >
          <path d="M 0.5 1 L 6.5 3.5 L 0.5 6 L 1.75 3.5 z" fill={stroke} fillOpacity={opacity} />
        </marker>
      </defs>
      <path
        d={edgePath}
        fill="none"
        stroke="transparent"
        strokeWidth={14}
        data-edge-id={id}
        className="react-flow__edge-interaction"
      />
      <g>
        <BaseEdge
          id={id}
          path={edgePath}
          markerEnd={`url(#${markerId})`}
          className={isHighlighted ? "tf-edge-animated" : undefined}
          style={{
            stroke,
            strokeWidth,
            opacity,
            transition: "stroke 150ms ease-out, opacity 150ms ease-out, stroke-width 150ms ease-out",
          }}
        />
      </g>
      {edgeData?.label && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              opacity,
            }}
            className={`pointer-events-none rounded border px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none tabular-nums transition-colors duration-150 ${
              visual?.isHovered || visual?.isSelected
                ? visual?.isCycle || visual?.isOutbound || isReverseUnfocused
                  ? "border-amber-400/50 bg-[#14110b] text-amber-300"
                  : "border-emerald-400/50 bg-[#0d1213] text-emerald-300"
                : "border-white/[0.1] bg-[#0b0d11] text-zinc-400"
            }`}
          >
            {edgeData.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
