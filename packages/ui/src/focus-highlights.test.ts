import type { FocusEntry } from "@flumemap/core";
import type { Node as RFNode } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import {
  buildActiveFocusToneMap,
  computeFocusNodeTargets,
  resolveFocusEscAction,
} from "./focus-highlights.js";
import type { ArchFocusContext } from "./graph-highlight.js";
import { isRowDimmedByFocus, updateNodesForFocus } from "./node-focus.js";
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

  it("clicking another Module dims active Focus Module even if connectedModules includes it", () => {
    const dataset = makeDataset();
    const nodes: RFNode[] = [
      { id: "module:src/auth", type: "moduleNode", position: { x: 0, y: 0 }, data: {} },
      { id: "module:src/billing", type: "moduleNode", position: { x: 100, y: 0 }, data: {} },
    ];
    const focusTones = new Map([["module:src/auth", "info" as const]]);
    const archFocus: ArchFocusContext = {
      connectedModules: new Set(["module:src/auth", "module:src/billing"]),
      hasModuleDimming: true,
      hasSelection: true,
      archSelectId: "module:src/billing",
      selectedFileId: null,
    };

    const next = updateNodesForFocus({
      nodes,
      dataset,
      activeModuleId: "module:src/billing",
      expandedModuleId: null,
      selectedNodeId: "module:src/billing",
      highlightedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
      archFocus,
      edgeEndpoints: null,
      edgeHighlightFileIds: [],
      focusTones,
      callbacks: noopCallbacks,
    });

    expect(next.find((n) => n.id === "module:src/billing")!.data.isDimmed).toBe(false);
    expect(next.find((n) => n.id === "module:src/auth")!.data.isDimmed).toBe(true);
  });

  it("hoveredFunctionId lens keeps hovered function and parent file container lit while dimming others", () => {
    const dataset = makeDataset();
    const nodes: RFNode[] = [
      { id: "entry:login", type: "entryPointNode", position: { x: 0, y: 0 }, data: {} },
      { id: "file:src/auth/login.ts", type: "fileContainerNode", position: { x: 100, y: 0 }, data: {} },
      { id: "file:src/billing/charge.ts", type: "fileContainerNode", position: { x: 200, y: 0 }, data: {} },
      { id: "fn:src/auth/login.ts#verifyPassword", type: "functionNode", position: { x: 100, y: 100 }, data: {} },
    ];
    const focusTones = new Map([["file:src/billing/charge.ts", "warn" as const]]);

    const next = updateNodesForFocus({
      nodes,
      dataset,
      activeModuleId: null,
      expandedModuleId: null,
      selectedNodeId: null,
      highlightedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      hoveredFunctionId: "fn:src/auth/login.ts#verifyPassword",
      activeRoleFilter: null,
      archFocus: emptyArchFocus,
      edgeEndpoints: null,
      edgeHighlightFileIds: [],
      focusTones,
      callbacks: noopCallbacks,
    });

    expect(next.find((n) => n.id === "fn:src/auth/login.ts#verifyPassword")!.data.isDimmed).toBe(false);
    expect(next.find((n) => n.id === "file:src/auth/login.ts")!.data.isDimmed).toBe(false);
    expect(next.find((n) => n.id === "file:src/auth/login.ts")!.data.hoveredFunctionId).toBe(
      "fn:src/auth/login.ts#verifyPassword",
    );
    expect(next.find((n) => n.id === "file:src/billing/charge.ts")!.data.isDimmed).toBe(true);
    expect(next.find((n) => n.id === "entry:login")!.data.isDimmed).toBe(true);
  });

  it("hoveredFileId lens dims non-matching flow nodes and keeps parent Module readable", () => {
    const dataset = makeDataset();
    const nodes: RFNode[] = [
      { id: "module:src/auth", type: "moduleNode", position: { x: 0, y: 0 }, data: {} },
      { id: "module:src/billing", type: "moduleNode", position: { x: 100, y: 0 }, data: {} },
      { id: "entry:login", type: "entryPointNode", position: { x: 0, y: 100 }, data: {} },
      { id: "file:src/auth/login.ts", type: "fileContainerNode", position: { x: 100, y: 100 }, data: {} },
      { id: "fn:src/auth/login.ts#verifyPassword", type: "functionNode", position: { x: 200, y: 100 }, data: {} },
    ];
    const focusTones = new Map([["entry:login", "info" as const]]);

    const next = updateNodesForFocus({
      nodes,
      dataset,
      activeModuleId: null,
      expandedModuleId: null,
      selectedNodeId: null,
      highlightedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: "file:src/auth/login.ts",
      activeRoleFilter: null,
      archFocus: emptyArchFocus,
      edgeEndpoints: null,
      edgeHighlightFileIds: [],
      focusTones,
      callbacks: noopCallbacks,
    });

    expect(next.find((n) => n.id === "module:src/auth")!.data.isDimmed).toBe(false);
    expect(next.find((n) => n.id === "module:src/billing")!.data.isDimmed).toBe(true);
    expect(next.find((n) => n.id === "file:src/auth/login.ts")!.data.isDimmed).toBe(false);
    expect(next.find((n) => n.id === "entry:login")!.data.isDimmed).toBe(true);
    expect(next.find((n) => n.id === "fn:src/auth/login.ts#verifyPassword")!.data.isDimmed).toBe(true);
  });

  it("isRowDimmedByFocus dims sibling rows under Focus and temporary hover lenses", () => {
    expect(
      isRowDimmedByFocus({
        rowId: "file:src/auth/token.ts",
        hasRowFocusTone: false,
        containerHasFocusTone: false,
        hasContainerRowFocusTones: true,
        hasActiveFocus: true,
        hoveredRowId: null,
        hasHoveredRowInContainer: false,
      }),
    ).toBe(true);

    expect(
      isRowDimmedByFocus({
        rowId: "file:src/auth/login.ts",
        hasRowFocusTone: true,
        containerHasFocusTone: false,
        hasContainerRowFocusTones: true,
        hasActiveFocus: true,
        hoveredRowId: null,
        hasHoveredRowInContainer: false,
      }),
    ).toBe(false);

    // Temporary hover on a sibling dims even a row with an active Focus tone.
    expect(
      isRowDimmedByFocus({
        rowId: "file:src/auth/login.ts",
        hasRowFocusTone: true,
        containerHasFocusTone: false,
        hasContainerRowFocusTones: true,
        hasActiveFocus: true,
        hoveredRowId: "file:src/auth/token.ts",
        hasHoveredRowInContainer: true,
      }),
    ).toBe(true);

    // Directly focused container with no row focus tones keeps all rows readable.
    expect(
      isRowDimmedByFocus({
        rowId: "file:src/auth/token.ts",
        hasRowFocusTone: false,
        containerHasFocusTone: true,
        hasContainerRowFocusTones: false,
        hasActiveFocus: true,
        hoveredRowId: null,
        hasHoveredRowInContainer: false,
      }),
    ).toBe(false);

    // Unfocused container under active Focus dims its non-matching rows.
    expect(
      isRowDimmedByFocus({
        rowId: "file:src/auth/token.ts",
        hasRowFocusTone: false,
        containerHasFocusTone: false,
        hasContainerRowFocusTones: false,
        hasActiveFocus: true,
        hoveredRowId: null,
        hasHoveredRowInContainer: false,
      }),
    ).toBe(true);
  });

  it("updateNodesForFocus dims non-matching Modules under coverage filter and spotlights hoveredFileId", () => {
    const dataset: PrototypeDataset = {
      allNodesById: {
        "module:src/auth": { id: "module:src/auth", kind: "module" },
        "module:src/billing": { id: "module:src/billing", kind: "module" },
        "file:src/auth/login.ts": {
          id: "file:src/auth/login.ts",
          kind: "file",
          role: "service",
          parentId: "module:src/auth",
          hash: "h-login",
        },
        "file:src/auth/token.ts": {
          id: "file:src/auth/token.ts",
          kind: "file",
          role: "utility",
          parentId: "module:src/auth",
          hash: "h-token",
        },
        "file:src/billing/charge.ts": {
          id: "file:src/billing/charge.ts",
          kind: "file",
          role: "service",
          parentId: "module:src/billing",
          hash: "h-charge",
        },
      },
      modules: [],
      moduleEdges: [],
      summaries: {
        entries: {
          "file:src/auth/login.ts": { hash: "h-login", text: "Fresh login", source: "llm" },
        },
      },
      graph: {
        nodes: [
          { id: "module:src/auth", kind: "module" },
          { id: "module:src/billing", kind: "module" },
          {
            id: "file:src/auth/login.ts",
            kind: "file",
            role: "service",
            parentId: "module:src/auth",
            hash: "h-login",
          },
          {
            id: "file:src/auth/token.ts",
            kind: "file",
            role: "utility",
            parentId: "module:src/auth",
            hash: "h-token",
          },
          {
            id: "file:src/billing/charge.ts",
            kind: "file",
            role: "service",
            parentId: "module:src/billing",
            hash: "h-charge",
          },
        ],
        edges: [],
      },
    } as unknown as PrototypeDataset;

    const nodes: RFNode[] = [
      { id: "module:src/auth", type: "moduleNode", position: { x: 0, y: 0 }, data: {} },
      { id: "module:src/billing", type: "moduleNode", position: { x: 100, y: 0 }, data: {} },
    ];

    // 1. Fresh filter lights only src/auth.
    const freshFiltered = updateNodesForFocus({
      nodes,
      dataset,
      activeModuleId: null,
      expandedModuleId: null,
      selectedNodeId: null,
      highlightedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
      summaryCoverageFilter: "fresh",
      archFocus: emptyArchFocus,
      edgeEndpoints: null,
      edgeHighlightFileIds: [],
      callbacks: noopCallbacks,
    });
    expect(freshFiltered.find((n) => n.id === "module:src/auth")!.data.dimmedByCoverage).toBe(false);
    expect(freshFiltered.find((n) => n.id === "module:src/billing")!.data.dimmedByCoverage).toBe(true);
    expect(
      (freshFiltered.find((n) => n.id === "module:src/auth")!.data.coverageMatchedFileIds as ReadonlySet<string>)
        .has("file:src/auth/login.ts"),
    ).toBe(true);

    // 2. Missing + role:service AND composition dims src/auth (its missing file is utility, not service).
    const andFiltered = updateNodesForFocus({
      nodes,
      dataset,
      activeModuleId: null,
      expandedModuleId: null,
      selectedNodeId: null,
      highlightedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: "service",
      summaryCoverageFilter: "missing",
      archFocus: emptyArchFocus,
      edgeEndpoints: null,
      edgeHighlightFileIds: [],
      callbacks: noopCallbacks,
    });
    expect(andFiltered.find((n) => n.id === "module:src/auth")!.data.dimmedByCoverage).toBe(true);
    expect(andFiltered.find((n) => n.id === "module:src/billing")!.data.dimmedByCoverage).toBe(false);

    // 3. Hovering a single file spotlights ONLY its parent Module, then unhover restores full filtered set.
    const spotlighted = updateNodesForFocus({
      nodes,
      dataset,
      activeModuleId: null,
      expandedModuleId: null,
      selectedNodeId: null,
      highlightedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: "file:src/billing/charge.ts",
      activeRoleFilter: null,
      summaryCoverageFilter: "missing",
      archFocus: emptyArchFocus,
      edgeEndpoints: null,
      edgeHighlightFileIds: [],
      callbacks: noopCallbacks,
    });
    expect(spotlighted.find((n) => n.id === "module:src/billing")!.data.dimmedByCoverage).toBe(false);
    expect(spotlighted.find((n) => n.id === "module:src/auth")!.data.dimmedByCoverage).toBe(true);

    const restored = updateNodesForFocus({
      nodes: spotlighted,
      dataset,
      activeModuleId: null,
      expandedModuleId: null,
      selectedNodeId: null,
      highlightedNodeId: null,
      hoveredNodeId: null,
      hoveredFileId: null,
      activeRoleFilter: null,
      summaryCoverageFilter: "missing",
      archFocus: emptyArchFocus,
      edgeEndpoints: null,
      edgeHighlightFileIds: [],
      callbacks: noopCallbacks,
    });
    expect(restored.find((n) => n.id === "module:src/billing")!.data.dimmedByCoverage).toBe(false);
    expect(restored.find((n) => n.id === "module:src/auth")!.data.dimmedByCoverage).toBe(false);
  });
});
