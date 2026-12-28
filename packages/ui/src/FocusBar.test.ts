import type { FocusEntry, FocusStore } from "@flumemap/core";
import type { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FocusBar } from "./FocusBar.js";
import { NodeContextMenu } from "./NodeContextMenu.js";
import { installJsdomGlobals } from "./test-setup.js";

function makeEntry(id: string, label: string, tone: "info" | "warn" | "danger" | "success" = "info"): FocusEntry {
  return {
    id,
    label,
    items: [{ id: `file:src/${id}.ts`, tone }],
    source: "ui",
    createdAt: "2026-12-28T10:00:00.000Z",
  };
}

describe("FocusBar & NodeContextMenu", () => {
  let dom: JSDOM;
  let root: Root;

  beforeEach(() => {
    dom = installJsdomGlobals();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.restoreAllMocks();
  });

  it("renders active Focus label/count, opens History dropdown, restores snapshot, updates maxHistory, and clears Focus", async () => {
    const store: FocusStore = {
      version: 1,
      active: makeEntry("current", "Auth flow", "warn"),
      history: [makeEntry("prev-1", "Billing check", "danger")],
      maxHistory: 20,
    };
    const onClearFocus = vi.fn();
    const onRestoreFocus = vi.fn();
    const onSetMaxHistory = vi.fn();

    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(FocusBar, {
          focusStore: store,
          onClearFocus,
          onRestoreFocus,
          onSetMaxHistory,
        }),
      );
    });

    const bar = container.querySelector('[data-testid="focus-bar"]')!;
    expect(bar.textContent).toContain("Auth flow");
    expect(bar.textContent).toContain("1 target");

    // Open History dropdown
    const historyBtn = container.querySelector('[data-testid="focus-history-toggle"]') as HTMLButtonElement;
    await act(async () => {
      historyBtn.click();
    });

    const menu = container.querySelector('[data-testid="focus-history-menu"]')!;
    expect(menu.textContent).toContain("Billing check");

    // Update maxHistory via Enter
    const maxInput = container.querySelector('[data-testid="focus-max-history-input"]') as HTMLInputElement;
    await act(async () => {
      maxInput.focus();
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(maxInput, "5");
      maxInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => {
      maxInput.value = "5";
      maxInput.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onSetMaxHistory).toHaveBeenCalledWith(5);

    // Restore prior entry from History dropdown
    const historyItem = Array.from(menu.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes("Billing check"),
    ) as HTMLButtonElement;
    await act(async () => {
      historyItem.click();
    });
    expect(onRestoreFocus).toHaveBeenCalledWith("prev-1");

    // Clear active Focus
    const clearBtn = container.querySelector('[data-testid="focus-clear-button"]') as HTMLButtonElement;
    await act(async () => {
      clearBtn.click();
    });
    expect(onClearFocus).toHaveBeenCalledTimes(1);
  });

  it("NodeContextMenu triggers onFocusNode with default info or chosen semantic tone", async () => {
    const onFocusNode = vi.fn();
    const onClose = vi.fn();

    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(NodeContextMenu, {
          menu: {
            position: { x: 100, y: 100 },
            nodeId: "file:src/auth.ts",
            label: "src/auth.ts",
          },
          onFocusNode,
          onClose,
        }),
      );
    });

    const dangerSwatch = container.querySelector('button[aria-label="Focus with danger tone"]') as HTMLButtonElement;
    await act(async () => {
      dangerSwatch.click();
    });
    expect(onFocusNode).toHaveBeenCalledWith("file:src/auth.ts", "danger");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
