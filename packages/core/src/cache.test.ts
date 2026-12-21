import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CACHE_VERSION } from "./cache.js";

function computeParsedFragmentShapeHash(): string {
  const metadataPath = fileURLToPath(
    new URL("./languages/ts-js/parser-metadata.ts", import.meta.url),
  );
  const src = readFileSync(metadataPath, "utf8");
  const start = src.indexOf("export interface RawImport");
  const end = src.indexOf("export interface LanguageParser");
  if (start < 0 || end <= start) {
    throw new Error(
      "Could not locate RawImport..LanguageParser section in parser-metadata.ts",
    );
  }
  const stripped = src
    .slice(start, end)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return createHash("sha256").update(stripped).digest("hex");
}

describe("CACHE_VERSION guard", () => {
  it("bumps CACHE_VERSION when ParsedFileFragment or Raw* types change", () => {
    const pinnedVersion = 7;
    const pinnedShapeHash =
      "33aa7ad40575659639ca1063c63303e3b1ee4b090239e7f625f2f7d5ac57beae";
    const currentShapeHash = computeParsedFragmentShapeHash();

    if (currentShapeHash !== pinnedShapeHash) {
      expect(
        CACHE_VERSION,
        "ParsedFileFragment shape changed: bump CACHE_VERSION in cache.ts and update pinnedVersion/pinnedShapeHash in cache.test.ts",
      ).toBeGreaterThan(pinnedVersion);
    }

    expect(
      { version: CACHE_VERSION, shapeHash: currentShapeHash },
      "ParsedFileFragment shape or CACHE_VERSION changed: keep cache.ts and cache.test.ts in sync",
    ).toEqual({
      version: pinnedVersion,
      shapeHash: pinnedShapeHash,
    });
  });
});
