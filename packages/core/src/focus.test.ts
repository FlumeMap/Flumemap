import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_FOCUS_MAX_HISTORY,
  DEFAULT_FOCUS_TONE,
  FOCUS_SOURCES,
  FOCUS_TONES,
  FOCUS_VERSION,
  FOCUS_VIEWS,
  FocusEntrySchema,
  FocusItemSchema,
  FocusSchema,
  FocusStoreSchema,
  clearActiveFocus,
  createEmptyFocusStore,
  pushFocusEntry,
  readFocus,
  restoreFocusFromHistory,
  setFocusMaxHistory,
  writeFocus,
  type FocusEntry,
} from "./focus.js";

function makeEntry(id: string, overrides: Partial<FocusEntry> = {}): FocusEntry {
  return {
    id,
    items: [{ id: `file:src/${id}.ts`, tone: DEFAULT_FOCUS_TONE }],
    source: "ui",
    createdAt: "2026-12-27T12:00:00Z",
    ...overrides,
  };
}

describe("@flumemap/core focus schema", () => {
  it("exports version, tone, view, source, and maxHistory defaults", () => {
    expect(FOCUS_VERSION).toBe(1);
    expect(DEFAULT_FOCUS_TONE).toBe("info");
    expect(DEFAULT_FOCUS_MAX_HISTORY).toBe(20);
    expect(FOCUS_TONES).toEqual(["info", "warn", "danger", "success"]);
    expect(FOCUS_VIEWS).toEqual(["architecture", "flow"]);
    expect(FOCUS_SOURCES).toEqual(["ui", "cli", "exec"]);
  });

  it("validates single-target and multi-target entries with per-item tones and optional fields", () => {
    const single = {
      id: "focus-1",
      items: [{ id: "file:src/auth.ts" }],
      source: "ui",
      createdAt: "2026-12-27T12:00:00Z",
    };
    const multi = {
      id: "focus-2",
      items: [
        { id: "file:src/auth.ts", tone: "warn" },
        { id: "fn:src/auth.ts#login", tone: "danger" },
        { id: "module:src/billing", tone: "success" },
      ],
      label: "Auth review",
      note: "Check token expiry path.",
      entryPointId: "entry:http:POST /login",
      view: "flow",
      source: "cli",
      createdAt: "2026-12-27T12:05:00Z",
    };

    expect(FocusItemSchema.parse({ id: "file:src/auth.ts" })).toEqual({
      id: "file:src/auth.ts",
      tone: DEFAULT_FOCUS_TONE,
    });
    const parsedSingle = {
      ...single,
      items: [{ id: "file:src/auth.ts", tone: DEFAULT_FOCUS_TONE }],
    };
    expect(FocusEntrySchema.parse(single)).toEqual(parsedSingle);
    expect(FocusEntrySchema.parse(multi)).toEqual(multi);

    const store = {
      version: 1,
      active: multi,
      history: [single],
      maxHistory: 10,
    };
    const parsedStore = {
      ...store,
      history: [parsedSingle],
    };
    expect(FocusSchema.parse(store)).toEqual(parsedStore);
    expect(FocusStoreSchema.parse(store)).toEqual(parsedStore);
  });

  it("defaults maxHistory to 20 when omitted and rejects invalid tone, view, source, or maxHistory < 1", () => {
    expect(
      FocusSchema.parse({
        version: 1,
        active: null,
        history: [],
      }),
    ).toEqual(createEmptyFocusStore());

    expect(
      FocusItemSchema.safeParse({ id: "file:src/a.ts", tone: "critical" })
        .success,
    ).toBe(false);
    expect(
      FocusEntrySchema.safeParse({
        id: "focus-bad",
        items: [],
        source: "ui",
        createdAt: "2026-12-27T12:00:00Z",
      }).success,
    ).toBe(false);
    expect(
      FocusEntrySchema.safeParse({
        id: "focus-bad",
        items: [{ id: "file:src/a.ts" }],
        view: "table",
        source: "ui",
        createdAt: "2026-12-27T12:00:00Z",
      }).success,
    ).toBe(false);
    expect(
      FocusEntrySchema.safeParse({
        id: "focus-bad",
        items: [{ id: "file:src/a.ts" }],
        source: "bot",
        createdAt: "2026-12-27T12:00:00Z",
      }).success,
    ).toBe(false);
    expect(
      FocusEntrySchema.safeParse({
        id: "focus-bad",
        items: [{ id: "file:src/a.ts" }],
        source: "ui",
        createdAt: "not-a-timestamp",
      }).success,
    ).toBe(false);
    expect(
      FocusSchema.safeParse({
        version: 1,
        active: null,
        history: [],
        maxHistory: 0,
      }).success,
    ).toBe(false);
    expect(
      FocusSchema.safeParse({
        version: 1,
        active: null,
        history: [],
        maxHistory: -3,
      }).success,
    ).toBe(false);
    expect(
      FocusSchema.safeParse({
        version: 2,
        active: null,
        history: [],
        maxHistory: 20,
      }).success,
    ).toBe(false);
  });
});

describe("focus store persistence", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function makeTempFocusPath(): string {
    const dir = mkdtempSync(join(tmpdir(), "flumemap-focus-"));
    tempDirs.push(dir);
    return join(dir, ".flumemap", "focus.json");
  }

  it("returns an empty store when focus.json is missing, corrupt, or invalid", () => {
    const focusPath = makeTempFocusPath();
    expect(readFocus(focusPath)).toEqual(createEmptyFocusStore());

    writeFocus(focusPath, createEmptyFocusStore());
    writeFileSync(focusPath, "{not-valid-json", "utf8");
    expect(readFocus(focusPath)).toEqual(createEmptyFocusStore());

    writeFileSync(
      focusPath,
      JSON.stringify({ version: 1, active: null, history: [], maxHistory: 0 }),
      "utf8",
    );
    expect(readFocus(focusPath)).toEqual(createEmptyFocusStore());
  });

  it("creates parent directories, writes deterministic JSON with trailing newline, and round-trips", () => {
    const focusPath = makeTempFocusPath();
    const store = {
      version: 1 as const,
      active: makeEntry("auth", { label: "Auth focus", view: "flow" }),
      history: [makeEntry("billing")],
      maxHistory: 5,
    };

    const written = writeFocus(focusPath, store);
    expect(written).toEqual(store);
    const raw = readFileSync(focusPath, "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(JSON.parse(raw)).toEqual(store);
    expect(readFocus(focusPath)).toEqual(store);
  });

  it("trims oversized history when writing a store", () => {
    const focusPath = makeTempFocusPath();
    const written = writeFocus(focusPath, {
      version: 1,
      active: makeEntry("d"),
      history: [makeEntry("c"), makeEntry("b"), makeEntry("a")],
      maxHistory: 2,
    });

    expect(written.history.map((entry) => entry.id)).toEqual(["c", "b"]);
    expect(readFocus(focusPath).history.map((entry) => entry.id)).toEqual([
      "c",
      "b",
    ]);
  });
});

describe("focus history helpers", () => {
  it("moves previous active entry to the front of history and trims FIFO at maxHistory", () => {
    let store = createEmptyFocusStore(2);
    store = pushFocusEntry(store, makeEntry("first"));
    expect(store.active?.id).toBe("first");
    expect(store.history).toEqual([]);

    store = pushFocusEntry(store, makeEntry("second"));
    expect(store.active?.id).toBe("second");
    expect(store.history.map((entry) => entry.id)).toEqual(["first"]);

    store = pushFocusEntry(store, makeEntry("third"));
    expect(store.active?.id).toBe("third");
    expect(store.history.map((entry) => entry.id)).toEqual(["second", "first"]);

    store = pushFocusEntry(store, makeEntry("fourth"));
    expect(store.active?.id).toBe("fourth");
    expect(store.history.map((entry) => entry.id)).toEqual(["third", "second"]);
  });

  it("clears active focus by moving it to the front of history", () => {
    let store = createEmptyFocusStore(5);
    store = pushFocusEntry(store, makeEntry("first"));
    store = pushFocusEntry(store, makeEntry("second"));

    const cleared = clearActiveFocus(store);
    expect(cleared.active).toBeNull();
    expect(cleared.history.map((entry) => entry.id)).toEqual([
      "second",
      "first",
    ]);

    const clearedAgain = clearActiveFocus(cleared);
    expect(clearedAgain.history.map((entry) => entry.id)).toEqual([
      "second",
      "first",
    ]);
  });

  it("restores a selected history entry to active without losing history", () => {
    let store = createEmptyFocusStore(3);
    store = pushFocusEntry(store, makeEntry("first"));
    store = pushFocusEntry(store, makeEntry("second"));
    store = pushFocusEntry(store, makeEntry("third"));

    const restored = restoreFocusFromHistory(store, "first");
    expect(restored.active?.id).toBe("first");
    expect(restored.history.map((entry) => entry.id)).toEqual([
      "third",
      "second",
    ]);

    const restoredMissing = restoreFocusFromHistory(restored, "does-not-exist");
    expect(restoredMissing).toEqual(restored);

    const fromCleared = restoreFocusFromHistory(
      clearActiveFocus(restored),
      "second",
    );
    expect(fromCleared.active?.id).toBe("second");
    expect(fromCleared.history.map((entry) => entry.id)).toEqual([
      "first",
      "third",
    ]);
  });

  it("trims existing history when maxHistory is lowered and rejects maxHistory < 1", () => {
    let store = createEmptyFocusStore(5);
    store = pushFocusEntry(store, makeEntry("first"));
    store = pushFocusEntry(store, makeEntry("second"));
    store = pushFocusEntry(store, makeEntry("third"));
    store = pushFocusEntry(store, makeEntry("fourth"));

    const shrunk = setFocusMaxHistory(store, 2);
    expect(shrunk.maxHistory).toBe(2);
    expect(shrunk.active?.id).toBe("fourth");
    expect(shrunk.history.map((entry) => entry.id)).toEqual([
      "third",
      "second",
    ]);

    expect(() => setFocusMaxHistory(store, 0)).toThrow();
    expect(() => setFocusMaxHistory(store, -1)).toThrow();
  });

  it("treats pushing an already-active entry ID as idempotent", () => {
    const entry = makeEntry("same-id");
    const store = pushFocusEntry(createEmptyFocusStore(), entry);
    const retried = pushFocusEntry(store, entry);

    expect(retried).toBe(store);
    expect(retried.active?.id).toBe("same-id");
    expect(retried.history).toEqual([]);
  });
});
