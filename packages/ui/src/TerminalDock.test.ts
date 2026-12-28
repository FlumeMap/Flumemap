import type { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TauriPtyClient } from "./tauri-pty.js";
import { installJsdomGlobals } from "./test-setup.js";

const mockTerminalPanelState = vi.hoisted(() => ({
  mounts: 0,
  unmounts: 0,
  lastProps: null as Record<string, unknown> | null,
}));

vi.mock("./TerminalPanel.js", async () => {
  const { useEffect, createElement: h } = await import("react");
  return {
    TerminalPanel: (props: Record<string, unknown>) => {
      mockTerminalPanelState.lastProps = props;
      useEffect(() => {
        mockTerminalPanelState.mounts += 1;
        return () => {
          mockTerminalPanelState.unmounts += 1;
        };
      }, []);
      return h("div", { "data-testid": "mock-terminal-panel" }, "terminal");
    },
  };
});

import {
  DEFAULT_TERMINAL_HEIGHT,
  MIN_TERMINAL_HEIGHT,
  TerminalDock,
  clampTerminalHeight,
} from "./TerminalDock.js";

function createFakePtyClient(isAvailable = true): TauriPtyClient {
  return {
    isAvailable,
    getActiveRepo: vi.fn(async () => "/repo"),
    spawn: vi.fn(async () => {}),
    write: vi.fn(async () => {}),
    resize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    onData: vi.fn(async () => () => {}),
    onExit: vi.fn(async () => () => {}),
  };
}

describe("clampTerminalHeight", () => {
  it("clamps requested height between minimum and 70% of viewport height", () => {
    expect(clampTerminalHeight(50, 900)).toBe(MIN_TERMINAL_HEIGHT);
    expect(clampTerminalHeight(300, 900)).toBe(300);
    expect(clampTerminalHeight(850, 900)).toBe(630);
    // Tiny viewports never drop below MIN_TERMINAL_HEIGHT
    expect(clampTerminalHeight(400, 100)).toBe(MIN_TERMINAL_HEIGHT);
  });
});

describe("TerminalDock", () => {
  let dom: JSDOM;
  let root: Root;

  beforeEach(() => {
    dom = installJsdomGlobals();
    Object.defineProperty(dom.window, "innerHeight", { value: 900, configurable: true });
    mockTerminalPanelState.mounts = 0;
    mockTerminalPanelState.unmounts = 0;
    mockTerminalPanelState.lastProps = null;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.restoreAllMocks();
  });

  it("renders nothing in browser mode (non-Tauri)", async () => {
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(
        createElement(TerminalDock, {
          open: true,
          repoKey: "demo",
          ptyClient: createFakePtyClient(false),
          onClose: vi.fn(),
        }),
      );
    });

    expect(container.querySelector('[data-testid="terminal-dock"]')).toBeNull();
    expect(mockTerminalPanelState.mounts).toBe(0);
  });

  it("starts unmounted when closed, then keeps TerminalPanel mounted when hidden", async () => {
    const ptyClient = createFakePtyClient(true);
    const onClose = vi.fn();
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    // Initially closed -> not mounted at all (lazy spawn)
    await act(async () => {
      root.render(
        createElement(TerminalDock, {
          open: false,
          repoKey: "repo-a",
          ptyClient,
          onClose,
        }),
      );
    });
    expect(container.querySelector('[data-testid="terminal-dock"]')).toBeNull();
    expect(mockTerminalPanelState.mounts).toBe(0);

    // Open -> mounts TerminalPanel
    await act(async () => {
      root.render(
        createElement(TerminalDock, {
          open: true,
          repoKey: "repo-a",
          ptyClient,
          onClose,
        }),
      );
    });
    const dockOpen = container.querySelector('[data-testid="terminal-dock"]') as HTMLElement;
    expect(dockOpen).not.toBeNull();
    expect(dockOpen.className).not.toContain("hidden");
    expect(mockTerminalPanelState.mounts).toBe(1);
    expect(mockTerminalPanelState.unmounts).toBe(0);

    // Hide -> stays mounted with `hidden` class so shell session survives
    await act(async () => {
      root.render(
        createElement(TerminalDock, {
          open: false,
          repoKey: "repo-a",
          ptyClient,
          onClose,
        }),
      );
    });
    const dockHidden = container.querySelector('[data-testid="terminal-dock"]') as HTMLElement;
    expect(dockHidden).not.toBeNull();
    expect(dockHidden.className).toContain("hidden");
    expect(mockTerminalPanelState.mounts).toBe(1);
    expect(mockTerminalPanelState.unmounts).toBe(0);
  });

  it("remounts TerminalPanel when repo changes or restart button is clicked", async () => {
    const ptyClient = createFakePtyClient(true);
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(
        createElement(TerminalDock, {
          open: true,
          repoKey: "repo-a",
          ptyClient,
          onClose: vi.fn(),
        }),
      );
    });
    expect(mockTerminalPanelState.mounts).toBe(1);
    expect(mockTerminalPanelState.unmounts).toBe(0);

    // Click Restart
    const restartBtn = container.querySelector('button[aria-label="Restart terminal"]')!;
    await act(async () => {
      restartBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    expect(mockTerminalPanelState.mounts).toBe(2);
    expect(mockTerminalPanelState.unmounts).toBe(1);

    // Switch repo
    await act(async () => {
      root.render(
        createElement(TerminalDock, {
          open: true,
          repoKey: "repo-b",
          ptyClient,
          onClose: vi.fn(),
        }),
      );
    });
    expect(mockTerminalPanelState.mounts).toBe(3);
    expect(mockTerminalPanelState.unmounts).toBe(2);
  });

  it("resizes height via top border drag handle within min/max bounds and calls onClose", async () => {
    const onClose = vi.fn();
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(
        createElement(TerminalDock, {
          open: true,
          repoKey: "repo-a",
          ptyClient: createFakePtyClient(true),
          onClose,
        }),
      );
    });

    const dock = container.querySelector('[data-testid="terminal-dock"]') as HTMLElement;
    const handle = container.querySelector('[role="separator"]') as HTMLElement;
    expect(dock.style.height).toBe(`${DEFAULT_TERMINAL_HEIGHT}px`);

    // Drag upward by 100px -> height grows by 100px
    await act(async () => {
      handle.dispatchEvent(new dom.window.MouseEvent("mousedown", { clientY: 500, bubbles: true }));
      dom.window.dispatchEvent(new dom.window.MouseEvent("mousemove", { clientY: 400 }));
      dom.window.dispatchEvent(new dom.window.MouseEvent("mouseup"));
    });
    expect(dock.style.height).toBe(`${DEFAULT_TERMINAL_HEIGHT + 100}px`);

    // Drag way down -> clamps to MIN_TERMINAL_HEIGHT
    await act(async () => {
      handle.dispatchEvent(new dom.window.MouseEvent("mousedown", { clientY: 400, bubbles: true }));
      dom.window.dispatchEvent(new dom.window.MouseEvent("mousemove", { clientY: 1000 }));
      dom.window.dispatchEvent(new dom.window.MouseEvent("mouseup"));
    });
    expect(dock.style.height).toBe(`${MIN_TERMINAL_HEIGHT}px`);

    // Drag way up -> clamps to 70% of 900 = 630px
    await act(async () => {
      handle.dispatchEvent(new dom.window.MouseEvent("mousedown", { clientY: 600, bubbles: true }));
      dom.window.dispatchEvent(new dom.window.MouseEvent("mousemove", { clientY: -200 }));
      dom.window.dispatchEvent(new dom.window.MouseEvent("mouseup"));
    });
    expect(dock.style.height).toBe("630px");

    // Shrinking the window clamps displayed height and separator aria values
    await act(async () => {
      Object.defineProperty(dom.window, "innerHeight", { value: 500, configurable: true });
      dom.window.dispatchEvent(new dom.window.Event("resize"));
    });
    expect(dock.style.height).toBe("350px");
    expect(handle.getAttribute("aria-valuemax")).toBe("350");
    expect(handle.getAttribute("aria-valuenow")).toBe("350");

    // Hide button calls onClose
    const closeBtn = container.querySelector('button[aria-label="Hide terminal"]')!;
    await act(async () => {
      closeBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
