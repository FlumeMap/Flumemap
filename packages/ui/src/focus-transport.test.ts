import type { FocusEntry, FocusStore } from "@flumemap/core";
import { describe, expect, it, vi } from "vitest";
import {
  FOCUS_TONE_STYLES,
  buildFocusEntry,
  createEmptyUiFocusStore,
  createFocusTransport,
  focusItemsEqual,
  formatFocusPointer,
  mergeFocusItem,
} from "./focus-transport.js";

function makeStore(overrides: Partial<FocusStore> = {}): FocusStore {
  return {
    version: 1,
    active: null,
    history: [],
    maxHistory: 20,
    ...overrides,
  };
}

describe("focus-transport", () => {
  it("defines distinct styles for info, warn, danger, and success tones", () => {
    const borders = new Set([
      FOCUS_TONE_STYLES.info.border,
      FOCUS_TONE_STYLES.warn.border,
      FOCUS_TONE_STYLES.danger.border,
      FOCUS_TONE_STYLES.success.border,
    ]);
    const rows = new Set([
      FOCUS_TONE_STYLES.info.row,
      FOCUS_TONE_STYLES.warn.row,
      FOCUS_TONE_STYLES.danger.row,
      FOCUS_TONE_STYLES.success.row,
    ]);
    expect(borders.size).toBe(4);
    expect(rows.size).toBe(4);
  });

  it("formats a concise 1-line pointer referencing .flumemap/focus.json", () => {
    const entry: FocusEntry = {
      id: "focus-1",
      items: [
        { id: "file:src/a.ts", tone: "warn" },
        { id: "fn:src/b.ts#run", tone: "danger" },
      ],
      label: "Login regression",
      source: "ui",
      createdAt: "2026-12-28T10:00:00.000Z",
    };
    const pointer = formatFocusPointer(entry);
    expect(pointer).toContain("Read active in .flumemap/focus.json");
    expect(pointer).toContain("Login regression");
    expect(pointer).toContain("2 targets");
    expect(pointer).not.toContain("\n");
  });

  it("uses short summary in pointer pointing to active in .flumemap/focus.json", () => {
    const single: FocusEntry = {
      id: "focus-1",
      items: [{ id: "module:src", tone: "info" }],
      source: "ui",
      createdAt: "2026-12-28T10:00:00.000Z",
    };
    expect(formatFocusPointer(single)).toBe(
      "Read active in .flumemap/focus.json — src (1 target)",
    );

    const multi: FocusEntry = {
      id: "focus-2",
      items: [
        { id: "module:src", tone: "info" },
        { id: "module:src/app", tone: "warn" },
        { id: "file:.storybook/main.ts", tone: "danger" },
        { id: "module:.", tone: "success" },
      ],
      source: "ui",
      createdAt: "2026-12-28T10:00:00.000Z",
    };
    expect(formatFocusPointer(multi)).toBe(
      "Read active in .flumemap/focus.json — src +3 (4 targets)",
    );
  });

  it("focusItemsEqual checks id and tone equality regardless of order", () => {
    const a = [
      { id: "module:src", tone: "info" as const },
      { id: "file:a.ts", tone: "warn" as const },
    ];
    expect(
      focusItemsEqual(a, [
        { id: "file:a.ts", tone: "warn" },
        { id: "module:src", tone: "info" },
      ]),
    ).toBe(true);
    expect(
      focusItemsEqual(a, [
        { id: "module:src", tone: "danger" },
        { id: "file:a.ts", tone: "warn" },
      ]),
    ).toBe(false);
    expect(focusItemsEqual(a, [{ id: "module:src", tone: "info" }])).toBe(false);
  });

  it("mergeFocusItem appends new targets and updates tone for existing IDs", () => {
    const initial = [{ id: "module:src", tone: "info" as const }];
    const added = mergeFocusItem(initial, "file:.storybook/main.ts", "danger");
    expect(added).toEqual([
      { id: "module:src", tone: "info" },
      { id: "file:.storybook/main.ts", tone: "danger" },
    ]);
    const updated = mergeFocusItem(added, "module:src", "warn");
    expect(updated).toEqual([
      { id: "module:src", tone: "warn" },
      { id: "file:.storybook/main.ts", tone: "danger" },
    ]);
  });

  it("always persists push via POST /api/focus and notifies browser clipboard hook", async () => {
    const entry = buildFocusEntry({
      items: [{ id: "file:src/auth.ts", tone: "danger" }],
      label: "Auth bug",
    });
    const returnedStore = makeStore({ active: entry });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(returnedStore), { status: 200 }));
    const writeText = vi.fn(async () => undefined);
    const onNotify = vi.fn();

    const transport = createFocusTransport({
      fetchImpl,
      writeClipboard: writeText,
      onNotify,
    });

    const result = await transport.push(entry);
    expect(result).toEqual(returnedStore);
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/focus",
      expect.objectContaining({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "push", entry }),
      }),
    );
    expect(onNotify).toHaveBeenCalledWith(formatFocusPointer(entry), entry);
    // Custom onNotify hook replaces default clipboard write (ready for Spec 2 PTY write).
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies pointer to clipboard by default when no onNotify hook is provided", async () => {
    const entry = buildFocusEntry({ items: [{ id: "module:src/api" }] });
    const returnedStore = makeStore({ active: entry });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(returnedStore), { status: 200 }));
    const writeText = vi.fn(async () => undefined);

    const transport = createFocusTransport({
      fetchImpl,
      writeClipboard: writeText,
    });

    await transport.push(entry);
    expect(writeText).toHaveBeenCalledWith(formatFocusPointer(entry));
  });

  it("posts clear, restore, and setMaxHistory actions to /api/focus", async () => {
    const empty = createEmptyUiFocusStore();
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(empty), { status: 200 }));
    const transport = createFocusTransport({ fetchImpl });

    await transport.clear();
    await transport.restore("focus-old");
    await transport.setMaxHistory(10);

    const bodies = fetchImpl.mock.calls.map((call) => JSON.parse(String(call[1]?.body)));
    expect(bodies).toEqual([
      { action: "clear" },
      { action: "restore", entryId: "focus-old" },
      { action: "setMaxHistory", maxHistory: 10 },
    ]);
  });

  it("returns empty store from fetchFocus when /api/focus responds 404", async () => {
    const fetchImpl = vi.fn(async () => new Response("Not found", { status: 404 }));
    const transport = createFocusTransport({ fetchImpl });

    const store = await transport.fetchFocus();
    expect(store).toEqual(createEmptyUiFocusStore());
  });

  it("retries idempotent requests once on TypeError network failures", async () => {
    const empty = createEmptyUiFocusStore();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("Load failed"))
      .mockResolvedValueOnce(new Response(JSON.stringify(empty), { status: 200 }));

    const transport = createFocusTransport({ fetchImpl });
    const store = await transport.clear();

    expect(store).toEqual(empty);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it("does not retry push on TypeError and logs failure details", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const entry = buildFocusEntry({ items: [{ id: "file:src/a.ts" }] });
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError("Load failed"));

    const transport = createFocusTransport({ fetchImpl });
    await expect(transport.push(entry)).rejects.toThrow("Load failed");

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });
});
