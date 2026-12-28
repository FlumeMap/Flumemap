import type { FocusEntry, FocusStore } from "@flumemap/core";
import type { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FocusCanvasOverlay, FocusHistoryControl } from "./FocusBar.js";
import { NodeContextMenu } from "./NodeContextMenu.js";
import { installJsdomGlobals } from "./test-setup.js";

function makeEntry(
  id: string,
  label: string,
  tone: "info" | "warn" | "danger" | "success" = "info",
): FocusEntry {
  return {
    id,
    label,
    items: [{ id: `file:src/${id}.ts`, tone }],
    source: "ui",
    createdAt: "2026-12-28T10:00:00.000Z",
  };
}

describe("FocusHistoryControl, FocusCanvasOverlay & NodeContextMenu", () => {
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

  it("FocusHistoryControl pins active entry as disabled, restores prior snapshot, and updates maxHistory", async () => {
    const store: FocusStore = {
      version: 1,
      active: makeEntry("current", "Auth flow", "warn"),
      history: [makeEntry("prev-1", "Billing check", "danger")],
      maxHistory: 20,
    };
    const onRestoreFocus = vi.fn();
    const onSetMaxHistory = vi.fn();

    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(FocusHistoryControl, {
          focusStore: store,
          onRestoreFocus,
          onSetMaxHistory,
        }),
      );
    });

    const historyBtn = container.querySelector('[data-testid="focus-history-toggle"]') as HTMLButtonElement;
    expect(historyBtn.textContent).toContain("2");

    await act(async () => {
      historyBtn.click();
    });

    const menu = container.querySelector('[data-testid="focus-history-menu"]')!;
    const activeItem = Array.from(menu.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes("Auth flow"),
    ) as HTMLButtonElement;
    expect(activeItem.disabled).toBe(true);
    expect(activeItem.getAttribute("aria-current")).toBe("true");
    expect(activeItem.textContent).toContain("Active");

    // Clicking disabled active entry does not trigger restore
    await act(async () => {
      activeItem.click();
    });
    expect(onRestoreFocus).not.toHaveBeenCalled();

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
    expect(historyItem.disabled).toBe(false);
    await act(async () => {
      historyItem.click();
    });
    expect(onRestoreFocus).toHaveBeenCalledWith("prev-1");
  });

  it("FocusCanvasOverlay renders target chips with full-ID title, overflow badge, and Clear action", async () => {
    const active: FocusEntry = {
      id: "multi-1",
      items: [
        { id: "module:src", tone: "info" },
        { id: "file:.storybook/main.ts", tone: "warn" },
        { id: "fn:src/app/page.tsx#Home", tone: "danger" },
        { id: "module:.", tone: "success" },
      ],
      source: "cli",
      createdAt: "2026-12-28T10:00:00.000Z",
    };
    const onClearFocus = vi.fn();

    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(FocusCanvasOverlay, { active, onClearFocus }),
      );
    });

    const overlay = container.querySelector('[data-testid="focus-overlay"]')!;
    expect(overlay.textContent).toContain("src");
    expect(overlay.textContent).toContain(".storybook/main.ts");
    expect(overlay.textContent).toContain("Home");
    expect(overlay.textContent).toContain("+1");
    expect(overlay.querySelector('[title="file:.storybook/main.ts"]')).not.toBeNull();

    const clearBtn = container.querySelector('[data-testid="focus-clear-button"]') as HTMLButtonElement;
    await act(async () => {
      clearBtn.click();
    });
    expect(onClearFocus).toHaveBeenCalledTimes(1);
  });

  it("NodeContextMenu triggers onFocusNode and shows Add to Focus when onAddFocusNode is provided", async () => {
    const onFocusNode = vi.fn();
    const onAddFocusNode = vi.fn();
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
          onAddFocusNode,
          onClose,
        }),
      );
    });

    const addBtn = Array.from(container.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes("Add to Focus"),
    ) as HTMLButtonElement;
    expect(addBtn).not.toBeUndefined();
    await act(async () => {
      addBtn.click();
    });
    expect(onAddFocusNode).toHaveBeenCalledWith("file:src/auth.ts", "info");
    expect(onFocusNode).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
