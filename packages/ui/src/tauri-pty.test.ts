import { describe, expect, it, vi } from "vitest";
import {
  PTY_DATA_EVENT,
  PTY_EXIT_EVENT,
  createTauriPtyClient,
  isTauriRuntime,
  type TauriGlobal,
} from "./tauri-pty.js";

describe("tauri-pty", () => {
  it("detects Tauri runtime only when __TAURI__.core.invoke is a function", () => {
    expect(isTauriRuntime({})).toBe(false);
    expect(isTauriRuntime({ __TAURI__: {} })).toBe(false);
    expect(isTauriRuntime({ __TAURI__: { core: {} } })).toBe(false);
    expect(
      isTauriRuntime({
        __TAURI__: {
          core: { invoke: vi.fn() },
        },
      }),
    ).toBe(true);
  });

  it("degrades cleanly to no-ops outside Tauri", async () => {
    const client = createTauriPtyClient({});

    expect(client.isAvailable).toBe(false);
    expect(await client.getActiveRepo()).toBeNull();
    await expect(client.spawn({ cols: 80, rows: 24 })).resolves.toBeUndefined();
    await expect(client.write("ls\n")).resolves.toBeUndefined();
    await expect(client.resize(120, 40)).resolves.toBeUndefined();
    await expect(client.close()).resolves.toBeUndefined();

    const unlistenData = await client.onData(() => {});
    const unlistenExit = await client.onExit(() => {});
    expect(() => unlistenData()).not.toThrow();
    expect(() => unlistenExit()).not.toThrow();
  });

  it("invokes exact Tauri PTY commands and streams data/exit events", async () => {
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === "get_active_repo") return "/repo/flumemap";
      return undefined;
    });

    const listeners = new Map<string, (event: { payload: unknown }) => void>();
    const unlistenFns = new Map<string, ReturnType<typeof vi.fn>>();
    const listen = vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
      listeners.set(event, handler);
      const unlisten = vi.fn();
      unlistenFns.set(event, unlisten);
      return unlisten;
    });

    const tauri: TauriGlobal = {
      core: { invoke: invoke as NonNullable<TauriGlobal["core"]>["invoke"] },
      event: { listen: listen as NonNullable<TauriGlobal["event"]>["listen"] },
    };

    const client = createTauriPtyClient({ __TAURI__: tauri });

    expect(client.isAvailable).toBe(true);
    expect(await client.getActiveRepo()).toBe("/repo/flumemap");
    expect(invoke).toHaveBeenCalledWith("get_active_repo");

    await client.spawn({ cols: 100, rows: 30 });
    expect(invoke).toHaveBeenCalledWith("pty_spawn", { cols: 100, rows: 30 });

    await client.write("echo hi\r");
    expect(invoke).toHaveBeenCalledWith("pty_write", { data: "echo hi\r" });

    await client.resize(120, 40);
    expect(invoke).toHaveBeenCalledWith("pty_resize", { cols: 120, rows: 40 });

    await client.close();
    expect(invoke).toHaveBeenCalledWith("pty_close");

    const received: string[] = [];
    const onExit = vi.fn();
    const unlistenData = await client.onData((chunk) => received.push(chunk));
    const unlistenExit = await client.onExit(onExit);

    listeners.get(PTY_DATA_EVENT)?.({ payload: "hello " });
    listeners.get(PTY_DATA_EVENT)?.({ payload: "world" });
    listeners.get(PTY_EXIT_EVENT)?.({ payload: null });

    expect(received).toEqual(["hello ", "world"]);
    expect(onExit).toHaveBeenCalledTimes(1);

    unlistenData();
    unlistenExit();
    expect(unlistenFns.get(PTY_DATA_EVENT)).toHaveBeenCalledTimes(1);
    expect(unlistenFns.get(PTY_EXIT_EVENT)).toHaveBeenCalledTimes(1);
  });
});
