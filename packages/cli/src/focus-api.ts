import { randomUUID } from "node:crypto";
import { renameSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import {
  FocusEntrySchema,
  clearActiveFocus,
  pushFocusEntry,
  readFocus,
  restoreFocusFromHistory,
  setFocusMaxHistory,
  writeFocus,
  type FocusStore,
} from "@flumemap/core";
import { FLUMEMAP_DIR, FOCUS_FILENAME } from "./parse.js";

const MAX_FOCUS_BODY_BYTES = 1024 * 1024;

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request body exceeds 1 MiB limit");
  }
}

/** Resolve the path to `.flumemap/focus.json` for a given repository directory. */
export function getFocusPath(cwd: string): string {
  return join(cwd, FLUMEMAP_DIR, FOCUS_FILENAME);
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_FOCUS_BODY_BYTES) {
        settled = true;
        chunks.length = 0;
        // Drain instead of destroying so the client receives the JSON 413 response.
        req.resume();
        rejectBody(new PayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        rejectBody(new Error("Invalid JSON body"));
      }
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      rejectBody(err);
    });
  });
}

function writeFocusAtomic(focusPath: string, store: FocusStore): FocusStore {
  // Write to a sibling temp file first so concurrent readers never see partial JSON.
  const tmpPath = `${focusPath}.${randomUUID()}.tmp`;
  try {
    const written = writeFocus(tmpPath, store);
    renameSync(tmpPath, focusPath);
    return written;
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function applyFocusAction(current: FocusStore, body: unknown): FocusStore {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Request body must be a JSON object");
  }
  const payload = body as Record<string, unknown>;
  switch (payload.action) {
    case "push": {
      const parsed = FocusEntrySchema.safeParse(payload.entry);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const path = issue?.path.length ? `${issue.path.join(".")}: ` : "";
        throw new Error(`Invalid focus entry (${path}${issue?.message ?? "validation failed"})`);
      }
      return pushFocusEntry(current, parsed.data);
    }
    case "clear":
      return clearActiveFocus(current);
    case "restore":
      if (typeof payload.entryId !== "string" || payload.entryId.length === 0) {
        throw new Error("restore action requires a non-empty entryId string");
      }
      return restoreFocusFromHistory(current, payload.entryId);
    case "setMaxHistory":
      if (
        typeof payload.maxHistory !== "number" ||
        !Number.isInteger(payload.maxHistory) ||
        payload.maxHistory < 1
      ) {
        throw new Error("setMaxHistory action requires an integer maxHistory >= 1");
      }
      return setFocusMaxHistory(current, payload.maxHistory);
    default:
      throw new Error(
        "Invalid focus action. Expected one of: push, clear, restore, setMaxHistory",
      );
  }
}

/** Validate, apply, and atomically persist a `POST /api/focus` action to `.flumemap/focus.json`. */
export async function handleFocusPost(
  req: IncomingMessage,
  res: ServerResponse,
  cwd: string,
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void,
): Promise<void> {
  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const status = err instanceof PayloadTooLargeError ? 413 : 400;
    sendJson(res, status, { error: err instanceof Error ? err.message : "Invalid JSON body" });
    return;
  }

  const focusPath = getFocusPath(cwd);
  let next: FocusStore;
  try {
    next = applyFocusAction(readFocus(focusPath), body);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid focus payload" });
    return;
  }

  try {
    sendJson(res, 200, writeFocusAtomic(focusPath, next));
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal server error" });
  }
}
