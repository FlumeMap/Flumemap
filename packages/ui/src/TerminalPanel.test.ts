import type { JSDOM } from "jsdom";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TauriPtyClient } from "./tauri-pty.js";
import { installJsdomGlobals } from "./test-setup.js";

const mockTerminalState = vi.hoisted(() => ({
  instances: [] as Array<{
    options: Record<string, unknown>;
    cols: number;
    rows: number;
    open: ReturnType<typeof vi.fn>;
    write: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    loadAddon: ReturnType<typeof vi.fn>;
    onData: ReturnType<typeof vi.fn>;
    emitData: (data: string) => void;
    triggerKey: (event: Partial<KeyboardEvent>) => boolean | undefined;
    paste: ReturnType<typeof vi.fn>;
  }>,
  fitCalls: 0,
  webglShouldThrow: false,
  webglInstances: [] as Array<{
    dispose: ReturnType<typeof vi.fn>;
    triggerContextLoss: () => void;
  }>,
}));

vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class MockTerminal {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    open = vi.fn();
    write = vi.fn();
    focus = vi.fn();
    dispose = vi.fn();
    loadAddon = vi.fn((addon: { activate?: (term: unknown) => void }) => {
      addon.activate?.(this);
    });
    private dataHandlers: Array<(data: string) => void> = [];
    private keyHandler: ((event: KeyboardEvent) => boolean) | null = null;
    paste = vi.fn();
    refresh = vi.fn();
    buffer = { active: { cursorY: 0 } };
    hasSelection = vi.fn(() => true);
    getSelection = vi.fn(() => "selected output");
    attachCustomKeyEventHandler = vi.fn((cb: (event: KeyboardEvent) => boolean) => {
      this.keyHandler = cb;
    });
    onData = vi.fn((cb: (data: string) => void) => {
      this.dataHandlers.push(cb);
      return { dispose: vi.fn() };
    });

    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
      mockTerminalState.instances.push({
        options,
        cols: this.cols,
        rows: this.rows,
        open: this.open,
        write: this.write,
        focus: this.focus,
        dispose: this.dispose,
        loadAddon: this.loadAddon,
        onData: this.onData,
        emitData: (data: string) => {
          for (const handler of this.dataHandlers) handler(data);
        },
        triggerKey: (event: Partial<KeyboardEvent>) =>
          this.keyHandler?.(event as KeyboardEvent),
        paste: this.paste,
      });
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class MockFitAddon {
    activate() {}
    dispose() {}
    fit() {
      mockTerminalState.fitCalls += 1;
    }
  },
}));

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class MockWebglAddon {
    private contextLossHandlers: Array<() => void> = [];
    onContextLoss = (cb: () => void) => {
      this.contextLossHandlers.push(cb);
      return { dispose: vi.fn() };
    };
    dispose = vi.fn();

    activate() {
      if (mockTerminalState.webglShouldThrow) {
        throw new Error("WebGL unavailable");
      }
      mockTerminalState.webglInstances.push({
        dispose: this.dispose,
        triggerContextLoss: () => {
          for (const cb of this.contextLossHandlers) cb();
        },
      });
    }
  },
}));

import { TerminalPanel, shouldUseWebglAddon, type TerminalPanelHandle } from "./TerminalPanel.js";

function createFakePtyClient(isAvailable = true) {
  let dataHandler: ((chunk: string) => void) | null = null;
  let exitHandler: (() => void) | null = null;
  const unlistenData = vi.fn();
  const unlistenExit = vi.fn();

  const client: TauriPtyClient = {
    isAvailable,
    getActiveRepo: vi.fn(async () => "/repo"),
    spawn: vi.fn(async () => {}),
    write: vi.fn(async () => {}),
    resize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    onData: vi.fn(async (handler) => {
      dataHandler = handler;
      return unlistenData;
    }),
    onExit: vi.fn(async (handler) => {
      exitHandler = handler;
      return unlistenExit;
    }),
  };

  return {
    client,
    emitData: (chunk: string) => dataHandler?.(chunk),
    emitExit: () => exitHandler?.(),
    unlistenData,
    unlistenExit,
  };
}

describe("TerminalPanel", () => {
  let dom: JSDOM;
  let root: Root;
  let resizeCallbacks: Array<() => void>;
  let mockRenderer: string | null;

  function installWebglCanvasMock() {
    const proto = dom.window.HTMLCanvasElement.prototype;
    vi.spyOn(proto, "getContext").mockImplementation(((contextId: string) => {
      if ((contextId !== "webgl2" && contextId !== "webgl") || mockRenderer === null) {
        return null;
      }
      return {
        RENDERER: 0x1f01,
        getExtension: (name: string) =>
          name === "WEBGL_debug_renderer_info"
            ? { UNMASKED_RENDERER_WEBGL: 0x9246 }
            : null,
        getParameter: () => mockRenderer,
      };
    }) as typeof proto.getContext);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    dom = installJsdomGlobals();
    mockRenderer = "ANGLE (NVIDIA GeForce RTX 4080)";
    installWebglCanvasMock();
    mockTerminalState.instances = [];
    mockTerminalState.fitCalls = 0;
    mockTerminalState.webglShouldThrow = false;
    mockTerminalState.webglInstances = [];
    resizeCallbacks = [];

    class CapturingResizeObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        resizeCallbacks.push(this.cb);
      }
      unobserve() {}
      disconnect() {}
    }

    const globals = globalThis as Record<string, unknown>;
    dom.window.ResizeObserver = CapturingResizeObserver as unknown as typeof ResizeObserver;
    globals.ResizeObserver = CapturingResizeObserver;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("spawns PTY on mount, streams bidirectional I/O, supports imperative write, and cleans up on unmount", async () => {
    const fake = createFakePtyClient(true);
    const onExit = vi.fn();
    const ref = createRef<TerminalPanelHandle>();
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(createElement(TerminalPanel, { ref, ptyClient: fake.client, onExit }));
    });

    const term = mockTerminalState.instances[0]!;
    expect(term).toBeDefined();
    expect(term.open).toHaveBeenCalledTimes(1);
    expect(mockTerminalState.fitCalls).toBe(1);
    expect(mockTerminalState.webglInstances).toHaveLength(1);
    expect(fake.client.onData).toHaveBeenCalledTimes(1);
    expect(fake.client.onExit).toHaveBeenCalledTimes(1);
    expect(fake.client.spawn).toHaveBeenCalledWith({ cols: 80, rows: 24 });

    // Incoming PTY output writes into xterm
    await act(async () => {
      fake.emitData("prompt> ");
    });
    expect(term.write).toHaveBeenCalledWith("prompt> ");

    // User typing forwards to pty_write
    await act(async () => {
      term.emitData("ls\r");
    });
    expect(fake.client.write).toHaveBeenCalledWith("ls\r");

    // Imperative handle writes to active PTY (used by Focus bridge)
    await act(async () => {
      await ref.current?.write("Read active in .flumemap/focus.json");
    });
    expect(fake.client.write).toHaveBeenCalledWith("Read active in .flumemap/focus.json");

    // Exit event triggers callback
    await act(async () => {
      fake.emitExit();
    });
    expect(onExit).toHaveBeenCalledTimes(1);

    // Unmount closes PTY, unlistens events, and disposes terminal
    await act(async () => {
      root.unmount();
    });
    root = undefined as unknown as Root;

    expect(fake.unlistenData).toHaveBeenCalledTimes(1);
    expect(fake.unlistenExit).toHaveBeenCalledTimes(1);
    expect(fake.client.close).toHaveBeenCalledTimes(1);
    expect(term.dispose).toHaveBeenCalledTimes(1);
  });

  it("debounces ResizeObserver fit and pty_resize by ~100ms", async () => {
    const fake = createFakePtyClient(true);
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(createElement(TerminalPanel, { ptyClient: fake.client }));
    });

    const termContainer = container.querySelector('[data-testid="terminal-container"]')!;
    Object.defineProperty(termContainer, "clientWidth", { value: 800, configurable: true });
    Object.defineProperty(termContainer, "clientHeight", { value: 240, configurable: true });

    const initialFitCalls = mockTerminalState.fitCalls;
    expect(resizeCallbacks.length).toBeGreaterThan(0);

    // Trigger rapid resize bursts
    act(() => {
      resizeCallbacks[0]?.();
      vi.advanceTimersByTime(50);
      resizeCallbacks[0]?.();
      vi.advanceTimersByTime(50);
    });

    // Not yet fired because debounce timer reset
    expect(fake.client.resize).not.toHaveBeenCalled();

    // Advance past 100ms debounce window
    await act(async () => {
      vi.advanceTimersByTime(60);
    });

    expect(mockTerminalState.fitCalls).toBe(initialFitCalls + 1);
    expect(fake.client.resize).toHaveBeenCalledTimes(1);
    expect(fake.client.resize).toHaveBeenCalledWith(80, 24);
  });

  it("falls back cleanly to DOM renderer when WebGL throws or loses context", async () => {
    mockTerminalState.webglShouldThrow = true;
    const fake = createFakePtyClient(true);
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(createElement(TerminalPanel, { ptyClient: fake.client }));
    });

    // Terminal still mounts and spawns PTY even though WebGL threw
    expect(mockTerminalState.instances).toHaveLength(1);
    expect(fake.client.spawn).toHaveBeenCalledTimes(1);
    expect(mockTerminalState.webglInstances).toHaveLength(0);

    // Now test context loss fallback
    await act(async () => {
      root.unmount();
    });
    mockTerminalState.webglShouldThrow = false;
    root = createRoot(container);

    await act(async () => {
      root.render(createElement(TerminalPanel, { ptyClient: fake.client }));
    });

    const webgl = mockTerminalState.webglInstances[0]!;
    expect(webgl).toBeDefined();
    act(() => {
      webgl.triggerContextLoss();
    });
    expect(webgl.dispose).toHaveBeenCalledTimes(1);
  });

  it("skips WebGL addon when software rendering or no WebGL context is detected", async () => {
    mockRenderer = "llvmpipe (LLVM 15.0.7, 256 bits)";
    expect(shouldUseWebglAddon()).toBe(false);

    mockRenderer = "Google SwiftShader";
    expect(shouldUseWebglAddon()).toBe(false);

    mockRenderer = null;
    expect(shouldUseWebglAddon()).toBe(false);

    mockRenderer = "ANGLE (NVIDIA GeForce RTX 4080)";
    expect(shouldUseWebglAddon()).toBe(true);

    mockRenderer = "llvmpipe (LLVM 15.0.7, 256 bits)";
    const fake = createFakePtyClient(true);
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(createElement(TerminalPanel, { ptyClient: fake.client }));
    });

    expect(mockTerminalState.instances).toHaveLength(1);
    expect(mockTerminalState.webglInstances).toHaveLength(0);
    expect(fake.client.spawn).toHaveBeenCalledTimes(1);
  });

  it("renders a graceful placeholder without spawning a PTY outside Tauri", async () => {
    const fake = createFakePtyClient(false);
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(createElement(TerminalPanel, { ptyClient: fake.client }));
    });

    expect(fake.client.spawn).not.toHaveBeenCalled();
    expect(container.textContent).toContain("desktop app");
  });

  it("keeps padding off terminal-container so FitAddon measures exact inner height", async () => {
    const fake = createFakePtyClient(true);
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(createElement(TerminalPanel, { ptyClient: fake.client }));
    });

    const termContainer = container.querySelector('[data-testid="terminal-container"]')!;
    expect(termContainer.className).not.toContain("p-2");
    expect(termContainer.parentElement?.className).toContain("p-2");
  });

  it("ignores ResizeObserver events when container is hidden (zero dimensions)", async () => {
    const fake = createFakePtyClient(true);
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(createElement(TerminalPanel, { ptyClient: fake.client }));
    });

    const termContainer = container.querySelector('[data-testid="terminal-container"]')!;
    Object.defineProperty(termContainer, "clientWidth", { value: 0, configurable: true });
    Object.defineProperty(termContainer, "clientHeight", { value: 0, configurable: true });

    const initialFitCalls = mockTerminalState.fitCalls;

    await act(async () => {
      resizeCallbacks[0]?.();
      vi.advanceTimersByTime(150);
    });

    expect(mockTerminalState.fitCalls).toBe(initialFitCalls);
    expect(fake.client.resize).not.toHaveBeenCalled();
  });

  it("reports ready state changes after spawn resolves, on exit, and on unmount", async () => {
    let resolveSpawn!: () => void;
    const fake = createFakePtyClient(true);
    fake.client.spawn = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSpawn = resolve;
        }),
    );
    const onReadyChange = vi.fn();
    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(
        createElement(TerminalPanel, { ptyClient: fake.client, onReadyChange }),
      );
    });

    // Not ready while spawn is still pending
    expect(onReadyChange).not.toHaveBeenCalledWith(true);

    await act(async () => {
      resolveSpawn();
      await Promise.resolve();
    });
    expect(onReadyChange).toHaveBeenCalledWith(true);

    // Exiting resets readiness to false
    await act(async () => {
      fake.emitExit();
    });
    expect(onReadyChange).toHaveBeenLastCalledWith(false);

    onReadyChange.mockClear();
    await act(async () => {
      root.unmount();
    });
    expect(onReadyChange).toHaveBeenCalledWith(false);
  });

  it("handles Ctrl+Shift+C copy and Ctrl+Shift+V paste and reports user input", async () => {
    const fake = createFakePtyClient(true);
    const onUserInput = vi.fn();
    const writeText = vi.fn(async () => {});
    const readText = vi.fn(async () => "pasted text");
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText, readText },
      configurable: true,
    });

    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    await act(async () => {
      root.render(
        createElement(TerminalPanel, { ptyClient: fake.client, onUserInput }),
      );
    });

    const term = mockTerminalState.instances[0]!;
    const copyHandled = term.triggerKey({
      type: "keydown",
      ctrlKey: true,
      shiftKey: true,
      key: "C",
    });
    expect(copyHandled).toBe(false);
    expect(writeText).toHaveBeenCalledWith("selected output");

    await act(async () => {
      const pasteHandled = term.triggerKey({
        type: "keydown",
        ctrlKey: true,
        shiftKey: true,
        key: "V",
      });
      expect(pasteHandled).toBe(false);
      await Promise.resolve();
    });
    expect(readText).toHaveBeenCalledTimes(1);
    expect(term.paste).toHaveBeenCalledWith("pasted text");

    term.emitData("\x1b[O");
    term.emitData("\x1b[I");
    term.emitData("\x1b[?1;2c");
    expect(onUserInput).not.toHaveBeenCalled();

    term.emitData("a");
    expect(onUserInput).toHaveBeenCalledTimes(1);
  });
});
