export interface FlumeMapEdgeVisualState {
  isInbound: boolean;
  isOutbound: boolean;
  isCycle: boolean;
  isHandles: boolean;
  isHovered: boolean;
  isSelected: boolean;
  isDimmed: boolean;
  isActive: boolean;
  isAnimated?: boolean;
}

/** File IDs attached to an edge for focus highlighting, hit-testing, and menus. */
export interface EdgeFileMeta {
  sourceFile?: string;
  targetFile?: string;
  sourceFiles?: string[];
  targetFiles?: string[];
}

export interface FlumeMapEdgeData extends EdgeFileMeta {
  label?: string;
  isFlowEdge?: boolean;
  offset?: number;
  visual?: FlumeMapEdgeVisualState;
}
