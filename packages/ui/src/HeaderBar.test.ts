import { describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { SCHEMA_VERSION, type UnresolvedReference } from "@flumemap/core/schema";
import { HeaderBar, computeImportResolutionSummary, extractInstallWarning } from "./HeaderBar.js";
import { installJsdomGlobals } from "./test-setup.js";
import { DEFAULT_CANVAS_SETTINGS, type PrototypeDataset } from "./types.js";

function makeUnresolved(
  count: number,
  reason: UnresolvedReference["reason"],
  kind: UnresolvedReference["kind"] = "import",
): UnresolvedReference[] {
  return Array.from({ length: count }, (_, idx) => ({
    kind,
    from: `file:src/file${idx}.ts`,
    codeSnippet: `import x from "pkg-${idx}"`,
    reason,
    line: idx + 1,
  }));
}

function makeDataset(
  resolvedImports: number,
  totalImports: number,
  unresolved?: UnresolvedReference[],
): PrototypeDataset {
  return {
    repoName: "test-repo",
    graph: {
      metadata: {
        schemaVersion: SCHEMA_VERSION,
        generatedAt: "2026-12-19T00:00:00.000Z",
        frameworks: ["express"],
        resolutionStats: { resolvedImports, totalImports },
      },
      nodes: [],
      edges: [],
      unresolved,
    },
    modules: [],
    moduleEdges: [],
    functionMeta: {},
    issues: [],
    entryPoints: [],
    allNodesById: {},
  };
}

describe("computeImportResolutionSummary", () => {
  it("treats 29 resolved / 65 total / 36 external as 100% internal with no warning", () => {
    const dataset = makeDataset(29, 65, makeUnresolved(36, "external"));
    const summary = computeImportResolutionSummary(dataset);

    expect(summary).toEqual({
      resolvedImports: 29,
      totalImports: 65,
      externalImports: 36,
      unresolvableImports: 0,
      dynamicImports: 0,
      internalTotal: 29,
      internalPct: 100,
      hasInternalWarning: false,
    });
  });

  it("flags warning state when internal imports fail to resolve (28/65/36 ext/1 unresolvable)", () => {
    const dataset = makeDataset(28, 65, [
      ...makeUnresolved(36, "external"),
      ...makeUnresolved(1, "unresolvable"),
    ]);
    const summary = computeImportResolutionSummary(dataset);

    expect(summary).toEqual({
      resolvedImports: 28,
      totalImports: 65,
      externalImports: 36,
      unresolvableImports: 1,
      dynamicImports: 0,
      internalTotal: 29,
      internalPct: 96.6,
      hasInternalWarning: true,
    });
  });

  it("ignores non-import unresolved refs when counting external/unresolvable imports", () => {
    const dataset = makeDataset(10, 12, [
      ...makeUnresolved(2, "external", "import"),
      ...makeUnresolved(3, "external", "call"),
      ...makeUnresolved(4, "unresolvable", "call"),
      ...makeUnresolved(2, "dynamic", "import"),
    ]);
    const summary = computeImportResolutionSummary(dataset);

    expect(summary.externalImports).toBe(2);
    expect(summary.unresolvableImports).toBe(0);
    expect(summary.dynamicImports).toBe(2);
    expect(summary.internalTotal).toBe(10);
    expect(summary.internalPct).toBe(100);
    expect(summary.hasInternalWarning).toBe(false);
  });

  it("falls back cleanly to 0 external/unresolvable when graph.unresolved is omitted", () => {
    const dataset = makeDataset(5, 5);
    const summary = computeImportResolutionSummary(dataset);

    expect(summary).toEqual({
      resolvedImports: 5,
      totalImports: 5,
      externalImports: 0,
      unresolvableImports: 0,
      dynamicImports: 0,
      internalTotal: 5,
      internalPct: 100,
      hasInternalWarning: false,
    });
  });

  it("formats internalPct to one decimal place and caps at 99.9 when unresolved internal imports remain", () => {
    const dataset = makeDataset(6880, 9150, [
      ...makeUnresolved(2249, "external"),
      ...makeUnresolved(12, "unresolvable"),
      ...makeUnresolved(9, "dynamic"),
    ]);
    const summary = computeImportResolutionSummary(dataset);

    expect(summary).toEqual({
      resolvedImports: 6880,
      totalImports: 9150,
      externalImports: 2249,
      unresolvableImports: 12,
      dynamicImports: 9,
      internalTotal: 6901,
      internalPct: 99.7,
      hasInternalWarning: true,
    });

    const nearlyComplete = makeDataset(9999, 10000, makeUnresolved(1, "unresolvable"));
    expect(computeImportResolutionSummary(nearlyComplete).internalPct).toBe(99.9);
  });
});

describe("extractInstallWarning", () => {
  it("extracts the quoted package manager install command when node_modules is missing", () => {
    const warning =
      'node_modules not found — resolution may be incomplete. Run "pnpm install" and re-scan.';
    expect(extractInstallWarning([warning])).toEqual({
      message: warning,
      command: "pnpm install",
    });
  });

  it("returns null when warnings are absent or unrelated", () => {
    expect(extractInstallWarning(undefined)).toBeNull();
    expect(extractInstallWarning(["some other warning"])).toBeNull();
  });
});

describe("HeaderBar terminal toggle", () => {
  it("hides the terminal toggle in browser mode and toggles it when available", async () => {
    const dom = installJsdomGlobals();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const dataset = makeDataset(5, 5);
    const onToggleTerminal = vi.fn();

    const baseProps = {
      dataset,
      activeEntryPointId: null,
      depthCap: 8,
      canvasSettings: DEFAULT_CANVAS_SETTINGS,
      onOpenNavigatorInsights: vi.fn(),
      onBackToArchitectureMap: vi.fn(),
      onDepthCapChange: vi.fn(),
      onOpenPalette: vi.fn(),
      onCanvasSettingsChange: vi.fn(),
    };

    try {
      // Browser mode: toggle hidden
      await act(async () => {
        root.render(createElement(HeaderBar, baseProps));
      });
      expect(container.querySelector('button[aria-label="Toggle terminal"]')).toBeNull();

      // Desktop mode (closed)
      await act(async () => {
        root.render(
          createElement(HeaderBar, {
            ...baseProps,
            terminal: { open: false, onToggle: onToggleTerminal },
          }),
        );
      });
      const toggle = container.querySelector(
        'button[aria-label="Toggle terminal"]',
      ) as HTMLButtonElement;
      expect(toggle).not.toBeNull();
      expect(toggle.getAttribute("aria-pressed")).toBe("false");

      await act(async () => {
        toggle.click();
      });
      expect(onToggleTerminal).toHaveBeenCalledTimes(1);

      // Desktop mode (open)
      await act(async () => {
        root.render(
          createElement(HeaderBar, {
            ...baseProps,
            terminal: { open: true, onToggle: onToggleTerminal },
          }),
        );
      });
      expect(toggle.getAttribute("aria-pressed")).toBe("true");
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});

describe("HeaderBar folder nesting depth control", () => {
  it("renders Flat | 1 | 2 | 3 | 4 | 5 | All with default 3 selected and emits changes", async () => {
    const dom = installJsdomGlobals();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const dataset = makeDataset(5, 5);
    const onCanvasSettingsChange = vi.fn();

    try {
      await act(async () => {
        root.render(
          createElement(HeaderBar, {
            dataset,
            activeEntryPointId: null,
            depthCap: 8,
            canvasSettings: DEFAULT_CANVAS_SETTINGS,
            onOpenNavigatorInsights: vi.fn(),
            onBackToArchitectureMap: vi.fn(),
            onDepthCapChange: vi.fn(),
            onOpenPalette: vi.fn(),
            onCanvasSettingsChange,
          }),
        );
      });

      const settingsBtn = container.querySelector('button[aria-label="Settings"]') as HTMLButtonElement;
      await act(async () => {
        settingsBtn.click();
      });

      const group = container.querySelector('[role="group"][aria-label="Folder nesting depth"]');
      expect(group).not.toBeNull();
      const buttons = Array.from(group!.querySelectorAll("button"));
      expect(buttons.map((b) => b.textContent)).toEqual(["Flat", "1", "2", "3", "4", "5", "All"]);
      expect(buttons[3].getAttribute("aria-pressed")).toBe("true");

      await act(async () => {
        buttons[0].click();
      });
      expect(onCanvasSettingsChange).toHaveBeenCalledWith({ folderNestingDepth: "flat" });

      await act(async () => {
        buttons[6].click();
      });
      expect(onCanvasSettingsChange).toHaveBeenCalledWith({ folderNestingDepth: "all" });
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});
