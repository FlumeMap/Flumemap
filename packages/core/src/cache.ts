import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ParsedFileFragment } from "./languages/ts-js/parser.js";

export const CACHE_VERSION = 6 as const;

export interface CacheEntry {
  hash: string;
  fragment: ParsedFileFragment;
}

interface TraceFlowCache {
  cacheVersion: typeof CACHE_VERSION;
  files: Record<string, CacheEntry>;
}

/** Load `.traceflow/cache.json`, returning an empty map if missing or incompatible. */
export function readCache(cachePath: string): Record<string, CacheEntry> {
  if (!existsSync(cachePath)) {
    return {};
  }
  try {
    const raw = JSON.parse(readFileSync(cachePath, "utf8")) as unknown;
    if (
      typeof raw === "object" &&
      raw !== null &&
      "cacheVersion" in raw &&
      (raw as { cacheVersion: unknown }).cacheVersion === CACHE_VERSION &&
      "files" in raw &&
      typeof (raw as { files: unknown }).files === "object" &&
      (raw as { files: unknown }).files !== null
    ) {
      return (raw as TraceFlowCache).files;
    }
  } catch {
    // Corrupt or unreadable cache falls back to a clean full parse.
  }
  return {};
}

/** Persist per-file content hashes and local parse fragments to `.traceflow/cache.json`. */
export function writeCache(
  cachePath: string,
  files: Record<string, CacheEntry>,
): void {
  mkdirSync(dirname(cachePath), { recursive: true });
  const payload: TraceFlowCache = { cacheVersion: CACHE_VERSION, files };
  writeFileSync(cachePath, JSON.stringify(payload), "utf8");
}
