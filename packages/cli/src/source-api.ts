import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  extractScopeBindingsFromParsed,
  parseScopeFile,
  type ParsedScopeFile,
  type SourceResponse,
} from "@flumemap/core";

export const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_CACHE_ENTRIES = 64;
const SCOPE_BINDINGS_EXT_RE = /\.(?:[cm]?[tj]s|[tj]sx)$/i;

interface CachedSourceEntry {
  mtimeMs: number;
  size: number;
  content: string;
  lines: string[];
  parsed?: ParsedScopeFile;
}

const sourceCache = new Map<string, CachedSourceEntry>();

function isInsideRoot(root: string, target: string): boolean {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return target.startsWith(prefix);
}

function parsePositiveIntParam(
  value: string | null,
  name: string,
): { ok: true; value?: number } | { ok: false; error: string } {
  if (value === null || value === "") {
    return { ok: true, value: undefined };
  }
  if (!/^\d+$/.test(value)) {
    return { ok: false, error: `Invalid ${name} parameter: expected a positive integer` };
  }
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 1) {
    return { ok: false, error: `Invalid ${name} parameter: expected a positive integer` };
  }
  return { ok: true, value: num };
}

function toPosixRelative(root: string, target: string): string {
  return relative(root, target).split(sep).join("/");
}

function readCachedSource(realPath: string, mtimeMs: number, size: number): CachedSourceEntry {
  const cached = sourceCache.get(realPath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    // Refresh insertion order for simple LRU eviction.
    sourceCache.delete(realPath);
    sourceCache.set(realPath, cached);
    return cached;
  }

  const content = readFileSync(realPath, "utf8");
  const entry: CachedSourceEntry = {
    mtimeMs,
    size,
    content,
    lines: content.split(/\r?\n/),
  };
  sourceCache.set(realPath, entry);
  if (sourceCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = sourceCache.keys().next().value;
    if (oldestKey !== undefined) {
      sourceCache.delete(oldestKey);
    }
  }
  return entry;
}

/** Validate, read (with mtime cache and 1 MB cap), and serve `GET /api/source`. */
export function handleSourceGet(
  searchParams: URLSearchParams,
  res: ServerResponse,
  cwd: string,
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void,
): void {
  const rawFile = searchParams.get("file");
  if (!rawFile || rawFile.trim().length === 0) {
    sendJson(res, 400, { error: "Missing required query parameter: file" });
    return;
  }
  if (rawFile.includes("\0")) {
    sendJson(res, 400, { error: "Invalid file path" });
    return;
  }
  if (isAbsolute(rawFile) || rawFile.startsWith("/") || rawFile.startsWith("\\")) {
    sendJson(res, 403, { error: "Source file path must be relative to the repository root" });
    return;
  }

  const startParsed = parsePositiveIntParam(searchParams.get("start"), "start");
  if (!startParsed.ok) {
    sendJson(res, 400, { error: startParsed.error });
    return;
  }
  const endParsed = parsePositiveIntParam(searchParams.get("end"), "end");
  if (!endParsed.ok) {
    sendJson(res, 400, { error: endParsed.error });
    return;
  }
  if (
    startParsed.value !== undefined &&
    endParsed.value !== undefined &&
    endParsed.value < startParsed.value
  ) {
    sendJson(res, 400, { error: "Query parameter end must be greater than or equal to start" });
    return;
  }

  const resolvedRoot = resolve(cwd);
  const candidate = resolve(resolvedRoot, rawFile);
  if (!isInsideRoot(resolvedRoot, candidate)) {
    sendJson(res, 403, { error: "Source file path escapes the repository root" });
    return;
  }

  if (!existsSync(candidate)) {
    sendJson(res, 404, { error: `Source file not found: ${rawFile}` });
    return;
  }

  const realRoot = realpathSync(resolvedRoot);
  const realTarget = realpathSync(candidate);
  if (!isInsideRoot(realRoot, realTarget)) {
    sendJson(res, 403, { error: "Source file path escapes the repository root" });
    return;
  }

  const stat = statSync(realTarget);
  if (!stat.isFile()) {
    sendJson(res, 404, { error: `Source path is not a file: ${rawFile}` });
    return;
  }

  if (stat.size > MAX_SOURCE_BYTES) {
    sendJson(res, 413, {
      error: `Source file exceeds 1 MB limit (${stat.size} bytes)`,
    });
    return;
  }

  const entry = readCachedSource(realTarget, stat.mtimeMs, stat.size);
  const lineCount = entry.lines.length;
  const hasSlice = startParsed.value !== undefined || endParsed.value !== undefined;
  const relFile = toPosixRelative(realRoot, realTarget);

  if (!hasSlice) {
    const payload: SourceResponse = {
      file: relFile,
      startLine: 1,
      endLine: lineCount,
      content: entry.content,
      lineCount,
    };
    sendJson(res, 200, payload);
    return;
  }

  const maxLine = Math.max(1, lineCount);
  const startLine = Math.max(1, Math.min(startParsed.value ?? 1, maxLine));
  const endLine = Math.max(startLine, Math.min(endParsed.value ?? maxLine, maxLine));

  const payload: SourceResponse = {
    file: relFile,
    startLine,
    endLine,
    content: entry.lines.slice(startLine - 1, endLine).join("\n"),
    lineCount,
  };
  if (SCOPE_BINDINGS_EXT_RE.test(relFile)) {
    entry.parsed ??= parseScopeFile(entry.content, relFile);
    payload.scopeBindings = extractScopeBindingsFromParsed(entry.parsed, startLine, endLine);
  }
  sendJson(res, 200, payload);
}
