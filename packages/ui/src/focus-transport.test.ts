import type { FocusEntry, FocusStore } from "@flumemap/core";
import { describe, expect, it, vi } from "vitest";
import {
  FOCUS_TONE_STYLES,
  buildFocusEntry,
  createEmptyUiFocusStore,
  createFocusTransport,
  formatFocusPointer,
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
    expect(pointer).toContain("Read .flumemap/focus.json");
    expect(pointer).toContain("Login regression");
    expect(pointer).toContain("2 targets");
    expect(pointer).not.toContain("\n");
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
});
