import { describe, expect, it } from "vitest";
import {
  MAX_SUMMARY_LENGTH,
  SUMMARY_SOURCES,
  SUMMARY_VERSION,
  SummariesStoreSchema,
  SummaryEntrySchema,
  classifySummaryFreshness,
  getSummaryFreshness,
  normalizeSummaryText,
  safeParseSummariesStore,
  type SummaryEntry,
} from "./summary.js";
import type { Node } from "./schema.js";

describe("@flumemap/core/summary schema", () => {
  it("exports version and source constants", () => {
    expect(SUMMARY_VERSION).toBe(1);
    expect(SUMMARY_SOURCES).toEqual(["llm", "agent"]);
  });

  it("accepts a valid llm summary entry with optional model and updatedAt", () => {
    const entry = {
      hash: "a9f3c2",
      text: "Finds the user by email, checks the password hash, and signs a 7-day JWT.",
      source: "llm",
      model: "qwen2.5-coder:7b",
      updatedAt: "2026-12-26T16:00:00Z",
    };

    expect(SummaryEntrySchema.parse(entry)).toEqual(entry);
  });

  it("accepts a valid agent summary entry without optional fields", () => {
    const entry = {
      hash: "deadbeef",
      text: "Validates incoming payloads against the schema.",
      source: "agent",
    };

    expect(SummaryEntrySchema.parse(entry)).toEqual(entry);
  });

  it("rejects invalid summary entries", () => {
    expect(
      SummaryEntrySchema.safeParse({ hash: "", text: "Hi.", source: "llm" })
        .success,
    ).toBe(false);
    expect(
      SummaryEntrySchema.safeParse({ hash: "abc", text: "", source: "llm" })
        .success,
    ).toBe(false);
    expect(
      SummaryEntrySchema.safeParse({
        hash: "abc",
        text: "Hi.",
        source: "human",
      }).success,
    ).toBe(false);
    expect(
      SummaryEntrySchema.safeParse({
        hash: "abc",
        text: "Hi.",
        source: "llm",
        updatedAt: "not-a-timestamp",
      }).success,
    ).toBe(false);
  });

  it("validates a versioned summaries store keyed by file/fn nodeId", () => {
    const store = {
      version: 1,
      entries: {
        "fn:src/auth.ts#login": {
          hash: "a9f3c2",
          text: "Finds the user by email and signs a JWT.",
          source: "llm",
          model: "qwen2.5-coder:7b",
          updatedAt: "2026-12-26T16:00:00Z",
        },
        "file:src/auth.ts": {
          hash: "b1c2d3",
          text: "Handles user authentication and token issuance.",
          source: "agent",
        },
      },
    };

    expect(SummariesStoreSchema.parse(store)).toEqual(store);
    expect(safeParseSummariesStore(store).success).toBe(true);
  });

  it("rejects unsupported versions and non-file/function keys", () => {
    expect(
      safeParseSummariesStore({ version: 2, entries: {} }).success,
    ).toBe(false);
    expect(
      safeParseSummariesStore({
        version: 1,
        entries: {
          "module:src/auth": {
            hash: "abc",
            text: "Auth module.",
            source: "llm",
          },
        },
      }).success,
    ).toBe(false);
    expect(
      safeParseSummariesStore({
        version: 1,
        entries: {
          "entry:http:GET /login": {
            hash: "abc",
            text: "Login route.",
            source: "llm",
          },
        },
      }).success,
    ).toBe(false);
  });
});

describe("normalizeSummaryText", () => {
  it("strips markdown code fences and collapses whitespace/newlines", () => {
    expect(
      normalizeSummaryText("```text\nFinds the user\n  by email.\n```"),
    ).toBe("Finds the user by email.");
    expect(normalizeSummaryText("```Returns a generated summary.```")).toBe(
      "Returns a generated summary.",
    );
  });

  it("strips wrapping straight and curly quotes", () => {
    expect(normalizeSummaryText('"Checks the password hash."')).toBe(
      "Checks the password hash.",
    );
    expect(normalizeSummaryText("'Signs a 7-day JWT.'")).toBe(
      "Signs a 7-day JWT.",
    );
    expect(normalizeSummaryText("“Parses the config file.”")).toBe(
      "Parses the config file.",
    );
    expect(normalizeSummaryText("```\n\"Nested quotes.\"\n```")).toBe(
      "Nested quotes.",
    );
  });

  it("keeps only the first sentence without splitting on file extensions", () => {
    expect(
      normalizeSummaryText(
        "Reads src/auth.ts and validates tokens. Also refreshes expired sessions.",
      ),
    ).toBe("Reads src/auth.ts and validates tokens.");
  });

  it("rejects empty or whitespace/fence/quote-only input", () => {
    expect(() => normalizeSummaryText("")).toThrow();
    expect(() => normalizeSummaryText("   \n\t  ")).toThrow();
    expect(() => normalizeSummaryText("```\n```")).toThrow();
    expect(() => normalizeSummaryText('""')).toThrow();
  });

  it("truncates over-long single sentences within MAX_SUMMARY_LENGTH", () => {
    const long =
      "Validates the incoming HTTP request payload headers query parameters route parameters cookies authentication bearer token rate limiting quota and schema constraints before delegating execution directly to the downstream domain service handler";
    const result = normalizeSummaryText(long);
    expect(result.length).toBeLessThanOrEqual(MAX_SUMMARY_LENGTH);
    expect(result.endsWith("…")).toBe(true);
  });
});

describe("summary freshness classification", () => {
  const entries: Record<string, SummaryEntry> = {
    "file:src/fresh.ts": {
      hash: "h1",
      text: "Fresh file summary.",
      source: "llm",
    },
    "fn:src/stale.ts#run": {
      hash: "old-hash",
      text: "Stale function summary.",
      source: "agent",
    },
    "file:src/no-hash.ts": {
      hash: "h3",
      text: "Entry without matching node hash.",
      source: "llm",
    },
  };

  it("classifies fresh, stale, missing for Files and Functions and skips Modules and Entry Points", () => {
    const freshFile: Node = {
      id: "file:src/fresh.ts",
      kind: "file",
      role: "service",
      hash: "h1",
    };
    const staleFn: Node = {
      id: "fn:src/stale.ts#run",
      kind: "function",
      hash: "new-hash",
    };
    const missingFile: Node = {
      id: "file:src/missing.ts",
      kind: "file",
      role: "utility",
      hash: "h2",
    };
    const noHashFile: Node = {
      id: "file:src/no-hash.ts",
      kind: "file",
      role: "utility",
    };
    const mod: Node = { id: "module:src", kind: "module" };
    const entry: Node = { id: "entry:http:GET /", kind: "entry_point" };

    expect(getSummaryFreshness(freshFile, entries)).toBe("fresh");
    expect(getSummaryFreshness(staleFn, entries)).toBe("stale");
    expect(getSummaryFreshness(missingFile, entries)).toBe("missing");
    expect(getSummaryFreshness(noHashFile, entries)).toBe("stale");
    expect(getSummaryFreshness(mod, entries)).toBeNull();
    expect(getSummaryFreshness(entry, entries)).toBeNull();

    expect(
      classifySummaryFreshness(
        [entry, staleFn, mod, missingFile, freshFile, noHashFile],
        { version: 1, entries },
      ),
    ).toEqual({
      "file:src/fresh.ts": "fresh",
      "file:src/missing.ts": "missing",
      "file:src/no-hash.ts": "stale",
      "fn:src/stale.ts#run": "stale",
    });
  });
});
