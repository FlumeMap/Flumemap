import type { FocusEntry } from "@flumemap/core";
import type { Node as RFNode } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import {
  buildActiveFocusToneMap,
  computeFocusNodeTargets,
  resolveFocusEscAction,
} from "./focus-highlights.js";
import type { ArchFocusContext } from "./graph-highlight.js";
import { updateNodesForFocus } from "./node-focus.js";
import type { PrototypeDataset } from "./types.js";

const emptyArchFocus: ArchFocusContext = {
  connectedModules: new Set<string>(),
  hasModuleDimming: false,
  hasSelection: false,
  archSelectId: null,
  selectedFileId: null,
};

function makeDataset(): PrototypeDataset {
  return {
    allNodesById: {
      "module:src/auth": { id: "module:src/auth", kind: "module" },
      "module:src/billing": { id: "module:src/billing", kind: "module" },
      "file:src/auth/login.ts": {
        id: "file:src/auth/login.ts",
        kind: "file",
        role: "service",
        parentId: "module:src/auth",
      },
      "file:src/auth/token.ts": {
        id: "file:src/auth/token.ts",
        kind: "file",
        role: "utility",
        parentId: "module:src/auth",
      },
      "file:src/billing/charge.ts": {
        id: "file:src/billing/charge.ts",
        kind: "file",
        role: "service",
        parentId: "module:src/billing",
      },
      "fn:src/auth/login.ts#verifyPassword": {
        id: "fn:src/auth/login.ts#verifyPassword",
        kind: "function",
        parentId: "file:src/auth/login.ts",
      },
    },
    modules: [],
    moduleEdges: [],
    graph: { nodes: [], edges: [] },
  } as unknown as PrototypeDataset;
}

const noopCallbacks = {
  onSelectFile: () => {},
  onHoverFile: () => {},
  onCollapse: () => {},
  onScrollWindowChange: () => {},
};

describe("focus-highlights", () => {
  it("builds tone map with per-item overrides and info default", () => {
    const entry: FocusEntry = {
      id: "f1",
      items: [
        { id: "file:src/auth/login.ts", tone: "warn" },
        { id: "module:src/billing", tone: "danger" },
      ],
      source: "ui",
      createdAt: "2026-12-28T10:00:00.000Z",
    };
    const tones = buildActiveFocusToneMap(entry);
    expect(tones.get("file:src/auth/login.ts")).toBe("warn");
    expect(tones.get("module:src/billing")).toBe("danger");
    expect(buildActiveFocusToneMap(null).size).toBe(0);
  });

  it("keeps File/Function Focus row-only while exposing parent containers as undimmed", () => {
    const dataset = makeDataset();
    const tones = new Map([
      ["file:src/auth/login.ts", "warn" as const],
      ["fn:src/auth/login.ts#verifyPassword", "danger" as const],
    ]);
    const targets = computeFocusNodeTargets(tones, dataset);

    expect(targets.focusedModuleIds.size).toBe(0);
    expect(targets.undimmedModuleIds.has("module:src/auth")).toBe(true);
    expect(targets.undimmedModuleIds.has("module:src/billing")).toBe(false);
    expect(targets.undimmedFileIds.has("file:src/auth/login.ts")).toBe(true);
    expect(targets.fileTonesByModule.get("module:src/auth")).toEqual({
      "file:src/auth/login.ts": "warn",
    });
  });

  it("resolves Esc precedence: temporary UI & lens before persistent Focus", () => {
    expect(
      resolveFocusEscAction({
        paletteOpen: true,
        hasContextMenu: true,
        hasTemporaryLens: true,
        hasActiveFocus: true,
      }),
    ).toBe("palette");

    expect(
      resolveFocusEscAction({
        paletteOpen: false,
        hasContextMenu: true,
        hasTemporaryLens: true,
        hasActiveFocus: true,
      }),
    ).toBe("contextMenu");

    expect(
      resolveFocusEscAction({
        paletteOpen: false,
        hasContextMenu: false,
        hasTemporaryLens: true,
        hasActiveFocus: true,
      }),
    ).toBe("temporaryLens");

    expect(
      resolveFocusEscAction({
        paletteOpen: false,
        hasContextMenu: false,
        hasTemporaryLens: false,
        hasActiveFocus: true,
      }),
    ).toBe("focus");

    expect(
      resolveFocusEscAction({
        paletteOpen: false,
        hasContextMenu: false,
        hasTemporaryLens: false,
        hasActiveFocus: false,
      }),
    ).toBe("none");
  });

  it("updateNodesForFocus highlights File row (not Module border) and dims non-matching Modules", () => {
    const dataset = makeDataset();
    const nodes: RFNode[] = [
      { id: "module:src/auth", type: "moduleNode", position: { x: 0, y: 0 }, data: {} },
      { id: "module:src/billing", type: "moduleNode", position: { x: 100, y: 0 }, data: {} },
    ];
    const focusTones = new Map([["file:src/auth/login.ts", "warn" as const]]);

    const next = updateNodesForFocus({
      nodes,
      dataset,
      activeModuleId: null,
      expandedModuleId: null,
      selectedNodeId: null,
      highlightedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
      archFocus: emptyArchFocus,
      edgeEndpoints: null,
      edgeHighlightFileIds: [],
      focusTones,
      callbacks: noopCallbacks,
    });

    const auth = next.find((n) => n.id === "module:src/auth")!;
    const billing = next.find((n) => n.id === "module:src/billing")!;
    expect(auth.data.focusTone).toBeNull();
    expect(auth.data.focusFileTones).toEqual({ "file:src/auth/login.ts": "warn" });
    expect(auth.data.isDimmed).toBe(false);
    expect(billing.data.focusTone).toBeNull();
    expect(billing.data.isDimmed).toBe(true);
  });

  it("updateNodesForFocus highlights Module border when Module itself is targeted", () => {
    const dataset = makeDataset();
    const nodes: RFNode[] = [
      { id: "module:src/auth", type: "moduleNode", position: { x: 0, y: 0 }, data: {} },
      { id: "module:src/billing", type: "moduleNode", position: { x: 100, y: 0 }, data: {} },
    ];
    const focusTones = new Map([["module:src/billing", "success" as const]]);

    const next = updateNodesForFocus({
      nodes,
      dataset,
      activeModuleId: null,
      expandedModuleId: null,
      selectedNodeId: null,
      highlightedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
      archFocus: emptyArchFocus,
      edgeEndpoints: null,
      edgeHighlightFileIds: [],
      focusTones,
      callbacks: noopCallbacks,
    });

    const auth = next.find((n) => n.id === "module:src/auth")!;
    const billing = next.find((n) => n.id === "module:src/billing")!;
    expect(billing.data.focusTone).toBe("success");
    expect(billing.data.isDimmed).toBe(false);
    expect(auth.data.focusTone).toBeNull();
    expect(auth.data.isDimmed).toBe(true);
  });

  it("temporary hover lens dims active Focus targets until hover clears", () => {
    const dataset = makeDataset();
    const nodes: RFNode[] = [
      { id: "module:src/auth", type: "moduleNode", position: { x: 0, y: 0 }, data: {} },
      { id: "module:src/billing", type: "moduleNode", position: { x: 100, y: 0 }, data: {} },
    ];
    const focusTones = new Map([["module:src/auth", "info" as const]]);

    const hovered = updateNodesForFocus({
      nodes,
      dataset,
      activeModuleId: null,
      expandedModuleId: null,
      selectedNodeId: null,
      highlightedNodeId: null,
      hoveredNodeId: "module:src/billing",
      hoveredFileId: null,
      activeRoleFilter: null,
      archFocus: emptyArchFocus,
      edgeEndpoints: null,
      edgeHighlightFileIds: [],
      focusTones,
      callbacks: noopCallbacks,
    });

    expect(hovered.find((n) => n.id === "module:src/billing")!.data.isDimmed).toBe(false);
    expect(hovered.find((n) => n.id === "module:src/auth")!.data.isDimmed).toBe(true);

    const restored = updateNodesForFocus({
      nodes: hovered,
      dataset,
      activeModuleId: null,
      expandedModuleId: null,
      selectedNodeId: null,
      highlightedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
      archFocus: emptyArchFocus,
      edgeEndpoints: null,
      edgeHighlightFileIds: [],
      focusTones,
      callbacks: noopCallbacks,
    });

    expect(restored.find((n) => n.id === "module:src/auth")!.data.isDimmed).toBe(false);
    expect(restored.find((n) => n.id === "module:src/auth")!.data.focusTone).toBe("info");
    expect(restored.find((n) => n.id === "module:src/billing")!.data.isDimmed).toBe(true);
  });
});
