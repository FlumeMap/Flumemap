import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readSummaries,
  upsertSummaries,
  writeSummaries,
} from "./summaries-store.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "flumemap-summaries-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("summaries-store", () => {
  it("returns an empty store when file is missing", () => {
    const filePath = join(makeTempDir(), ".flumemap", "summaries.json");
    expect(readSummaries(filePath)).toEqual({ version: 1, entries: {} });
  });

  it("returns an empty store when file is corrupt JSON or fails schema validation", () => {
    const dir = makeTempDir();
    const corruptPath = join(dir, "corrupt.json");
    writeFileSync(corruptPath, "{not valid json", "utf8");
    expect(readSummaries(corruptPath)).toEqual({ version: 1, entries: {} });

    const invalidSchemaPath = join(dir, "invalid.json");
    writeFileSync(
      invalidSchemaPath,
      JSON.stringify({ version: 99, entries: {} }),
      "utf8",
    );
    expect(readSummaries(invalidSchemaPath)).toEqual({
      version: 1,
      entries: {},
    });
  });

  it("writes and reads back a store with deterministic ASCII key order", () => {
    const filePath = join(makeTempDir(), ".flumemap", "summaries.json");
    writeSummaries(filePath, {
      version: 1,
      entries: {
        "fn:src/z.ts#run": {
          hash: "h2",
          text: "Runs Z.",
          source: "agent",
        },
        "file:src/a.ts": {
          hash: "h1",
          text: "Exports A.",
          source: "llm",
          model: "qwen2.5-coder:7b",
          updatedAt: "2026-12-26T16:00:00Z",
        },
      },
    });

    const raw = readFileSync(filePath, "utf8");
    expect(raw.indexOf("file:src/a.ts")).toBeLessThan(
      raw.indexOf("fn:src/z.ts#run"),
    );
    expect(readSummaries(filePath)).toEqual({
      version: 1,
      entries: {
        "file:src/a.ts": {
          hash: "h1",
          text: "Exports A.",
          source: "llm",
          model: "qwen2.5-coder:7b",
          updatedAt: "2026-12-26T16:00:00Z",
        },
        "fn:src/z.ts#run": {
          hash: "h2",
          text: "Runs Z.",
          source: "agent",
        },
      },
    });
  });

  it("overwrites entries in place per nodeId and normalizes text on upsert", () => {
    const filePath = join(makeTempDir(), ".flumemap", "summaries.json");
    upsertSummaries(filePath, {
      "file:src/a.ts": {
        hash: "h1",
        text: "Original summary.",
        source: "llm",
      },
      "fn:src/a.ts#login": {
        hash: "h2",
        text: "Old login summary.",
        source: "llm",
      },
    });

    const updated = upsertSummaries(filePath, {
      "fn:src/a.ts#login": {
        hash: "h3",
        text: '```text\n"Checks password\n  and signs JWT." Second sentence.\n```',
        source: "agent",
      },
    });

    expect(updated.entries).toEqual({
      "file:src/a.ts": {
        hash: "h1",
        text: "Original summary.",
        source: "llm",
      },
      "fn:src/a.ts#login": {
        hash: "h3",
        text: "Checks password and signs JWT.",
        source: "agent",
      },
    });
    expect(readSummaries(filePath)).toEqual(updated);
  });
});
