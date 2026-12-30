import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifySummaryFreshness,
  compareAscii,
  findCycles,
  getFlow,
  getHubs,
  readFocus,
  readSummaries,
  type Edge,
  type EdgeKind,
  type EntriesResponse,
  type FileNode,
  type FunctionNode,
  type Graph,
  type NodeId,
  type OverviewResponse,
  type SummariesStore,
} from "@flumemap/core";
import { getFocusPath, handleFocusPost } from "./focus-api.js";
import { FLUMEMAP_DIR, SUMMARIES_FILENAME, loadOrParseGraph } from "./parse.js";
import { handleSourceGet } from "./source-api.js";

export interface StartServerOptions {
  cwd: string;
  port?: number;
  open?: boolean;
  refresh?: boolean;
  uiDistDir?: string;
}

export interface RunningServer {
  port: number;
  url: string;
  close: () => Promise<void>;
}

const DEFAULT_PORT = 4310;
const MAX_PORT_ATTEMPTS = 20;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function defaultUiDistDir(): string {
  const here = fileURLToPath(new URL(".", import.meta.url));
  // Prefer bundled UI inside the published package; fall back to the monorepo sibling in dev/tests.
  const packagedUi = resolve(here, "ui");
  if (existsSync(join(packagedUi, "index.html"))) {
    return packagedUi;
  }
  return resolve(here, "..", "..", "ui", "dist");
}

// Graph loading/auto-parsing is shared with `exec` via `loadOrParseGraph` in `parse.ts`.

function sortRecord(counts: Record<string, number>): Record<string, number> {
  const sorted: Record<string, number> = {};
  for (const key of Object.keys(counts).sort(compareAscii)) {
    sorted[key] = counts[key]!;
  }
  return sorted;
}

function buildOverview(graph: Graph, cwd: string, summaries: SummariesStore): OverviewResponse {
  const fileToModule = new Map<string, string>();
  const fnToModule = new Map<string, string>();
  const moduleStats = new Map<string, { fileCount: number; entryPointCount: number }>();
  const fileRoles: Record<string, number> = {};
  const files: FileNode[] = [];
  const functions: FunctionNode[] = [];

  for (const node of graph.nodes) {
    if (node.kind === "module") {
      moduleStats.set(node.id, { fileCount: 0, entryPointCount: 0 });
    } else if (node.kind === "file") {
      files.push(node);
      fileRoles[node.role] = (fileRoles[node.role] ?? 0) + 1;
      if (node.parentId) {
        fileToModule.set(node.id, node.parentId);
        const stats = moduleStats.get(node.parentId);
        if (stats) stats.fileCount++;
      }
    }
  }
  files.sort((a, b) => compareAscii(a.id, b.id));

  for (const node of graph.nodes) {
    if (node.kind === "function") {
      functions.push(node);
      if (node.parentId) {
        const modId = fileToModule.get(node.parentId);
        if (modId) fnToModule.set(node.id, modId);
      }
    } else if (node.kind === "entry_point" && node.parentId) {
      const modId = fileToModule.get(node.parentId);
      const stats = modId ? moduleStats.get(modId) : undefined;
      if (stats) stats.entryPointCount++;
    }
  }
  functions.sort((a, b) => compareAscii(a.id, b.id));

  const edgeCounts = new Map<string, { from: string; to: string; kind: EdgeKind; count: number }>();
  for (const edge of graph.edges) {
    const lookup = edge.kind === "imports" ? fileToModule : edge.kind === "calls" ? fnToModule : null;
    if (!lookup) continue;
    const fromMod = lookup.get(edge.from);
    const toMod = lookup.get(edge.to);
    if (!fromMod || !toMod || fromMod === toMod) continue;
    const key = `${edge.kind}:${fromMod}->${toMod}`;
    const existing = edgeCounts.get(key);
    if (existing) {
      existing.count++;
    } else {
      edgeCounts.set(key, { from: fromMod, to: toMod, kind: edge.kind, count: 1 });
    }
  }

  const importEdges: Edge[] = graph.edges
    .filter((edge) => edge.kind === "imports")
    .sort(
      (a, b) =>
        compareAscii(a.from, b.from) ||
        compareAscii(a.to, b.to) ||
        (a.order ?? -1) - (b.order ?? -1),
    );

  const handlesEdges: Edge[] = graph.edges
    .filter((edge) => edge.kind === "handles")
    .sort(
      (a, b) =>
        compareAscii(a.from, b.from) ||
        compareAscii(a.to, b.to) ||
        (a.order ?? -1) - (b.order ?? -1),
    );

  const unresolvedItems = graph.unresolved ?? [];
  const byKind: Record<string, number> = {};
  const byReason: Record<string, number> = {};
  for (const item of unresolvedItems) {
    byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
    byReason[item.reason] = (byReason[item.reason] ?? 0) + 1;
  }

  return {
    repoName: basename(cwd) || "repository",
    repoRoot: resolve(cwd),
    metadata: graph.metadata,
    modules: [...moduleStats.entries()]
      .sort(([a], [b]) => compareAscii(a, b))
      .map(([id, stats]) => ({ id, ...stats })),
    files,
    functions,
    importEdges,
    handlesEdges,
    moduleEdges: [...edgeCounts.values()].sort(
      (a, b) =>
        compareAscii(a.kind, b.kind) ||
        compareAscii(a.from, b.from) ||
        compareAscii(a.to, b.to),
    ),
    fileRoles: sortRecord(fileRoles),
    hubs: getHubs(graph),
    cycles: findCycles(graph),
    unresolved: {
      total: unresolvedItems.length,
      byKind: sortRecord(byKind),
      byReason: sortRecord(byReason),
      items: unresolvedItems,
    },
    summaries,
    summaryFreshness: classifySummaryFreshness(graph.nodes, summaries),
  };
}

function buildEntries(graph: Graph): EntriesResponse {
  const fileToModule = new Map<string, string>();
  for (const node of graph.nodes) {
    if (node.kind === "file" && node.parentId) {
      fileToModule.set(node.id, node.parentId);
    }
  }

  const entries = graph.nodes
    .filter((n) => n.kind === "entry_point")
    .sort((a, b) => compareAscii(a.id, b.id))
    .map((node) => {
      const parts = node.id.split(":");
      const tag = parts[1] || "entry";
      const fileId = node.parentId;
      const moduleId = fileId ? fileToModule.get(fileId) : undefined;
      return {
        id: node.id,
        label: node.label ?? parts.slice(2).join(":") ?? node.id,
        tag,
        fileId,
        moduleId,
      };
    });

  const grouped: Record<string, typeof entries> = {};
  for (const entry of entries) {
    (grouped[entry.tag] ??= []).push(entry);
  }

  return { entries, grouped };
}

function sendJsonBody(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  sendJsonBody(res, status, JSON.stringify(payload));
}

const graphResponseCache = new WeakMap<Graph, { overview?: string; entries?: string }>();

function getGraphCacheEntry(graph: Graph): { overview?: string; entries?: string } {
  let entry = graphResponseCache.get(graph);
  if (!entry) {
    entry = {};
    graphResponseCache.set(graph, entry);
  }
  return entry;
}

function getCachedOverviewJson(graph: Graph, cwd: string, summaries: SummariesStore): string {
  const entry = getGraphCacheEntry(graph);
  return (entry.overview ??= JSON.stringify(buildOverview(graph, cwd, summaries)));
}

function getCachedEntriesJson(graph: Graph): string {
  const entry = getGraphCacheEntry(graph);
  return (entry.entries ??= JSON.stringify(buildEntries(graph)));
}

const STATIC_ASSET_EXTENSIONS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".svg",
  ".json",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".map",
  ".txt",
]);

function serveStatic(res: ServerResponse, uiDistDir: string, pathname: string): void {
  const indexPath = join(uiDistDir, "index.html");
  if (!existsSync(indexPath)) {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    res.end("FlumeMap UI bundle not found. Run `pnpm --filter @flumemap/ui build:app` first.");
    return;
  }

  const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const candidate = resolve(uiDistDir, relPath);
  const insideDist = candidate === uiDistDir || candidate.startsWith(`${uiDistDir}${sep}`);
  const existsAsFile = insideDist && existsSync(candidate) && statSync(candidate).isFile();

  if (!existsAsFile && STATIC_ASSET_EXTENSIONS.has(extname(relPath).toLowerCase())) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  const filePath = existsAsFile ? candidate : indexPath;

  const contentType = MIME_TYPES[extname(filePath)] ?? "application/octet-stream";
  const data = readFileSync(filePath);
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": data.byteLength,
  });
  res.end(data);
}

function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  graph: Graph,
  summaries: SummariesStore,
  uiDistDir: string,
  cwd: string,
): void {
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const { pathname, searchParams } = url;

    if (pathname === "/api/focus" && req.method === "POST") {
      void handleFocusPost(req, res, cwd, sendJson);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    if (pathname === "/api/overview") {
      sendJsonBody(res, 200, getCachedOverviewJson(graph, cwd, summaries));
      return;
    }

    if (pathname === "/api/entries") {
      sendJsonBody(res, 200, getCachedEntriesJson(graph));
      return;
    }

    if (pathname === "/api/flow") {
      const entry = searchParams.get("entry");
      if (!entry) {
        sendJson(res, 400, { error: "Missing required query parameter: entry" });
        return;
      }
      const exists = graph.nodes.some((n) => n.kind === "entry_point" && n.id === entry);
      if (!exists) {
        sendJson(res, 404, { error: `Unknown entry point: ${entry}` });
        return;
      }
      sendJson(res, 200, getFlow(graph, entry as NodeId));
      return;
    }

    if (pathname === "/api/focus") {
      sendJson(res, 200, readFocus(getFocusPath(cwd)));
      return;
    }

    if (pathname === "/api/source") {
      handleSourceGet(searchParams, res, cwd, sendJson);
      return;
    }

    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: `Unknown API route: ${pathname}` });
      return;
    }

    serveStatic(res, uiDistDir, pathname);
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const message = err instanceof Error ? err.message : "Internal server error";
    if (req.url?.includes("/api/")) {
      sendJson(res, 500, { error: message });
      return;
    }
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end(message);
  }
}

function listenWithFallback(
  server: ReturnType<typeof createServer>,
  requestedPort: number,
): Promise<number> {
  return new Promise((resolvePort, reject) => {
    let attempt = 0;
    const tryListen = (port: number) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off("listening", onListening);
        if (
          err.code === "EADDRINUSE" &&
          requestedPort > 0 &&
          port < 65535 &&
          attempt < MAX_PORT_ATTEMPTS
        ) {
          attempt++;
          tryListen(port + 1);
          return;
        }
        reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        const addr = server.address();
        if (typeof addr === "object" && addr) {
          resolvePort(addr.port);
        } else {
          reject(new Error("Server bound to non-TCP address"));
        }
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, "127.0.0.1");
    };
    tryListen(requestedPort);
  });
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];

  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // Non-fatal: headless environments may lack a browser opener.
  }
}

/** Load or parse `.flumemap/graph.json`, bind the HTTP server, and serve the UI + lazy `/api/*` endpoints. */
export async function startServer(options: StartServerOptions): Promise<RunningServer> {
  const { graph } = await loadOrParseGraph(options.cwd, options.refresh ?? false);
  const summaries = readSummaries(join(options.cwd, FLUMEMAP_DIR, SUMMARIES_FILENAME));
  const uiDistDir = options.uiDistDir ?? defaultUiDistDir();
  const server = createServer((req, res) =>
    handleRequest(req, res, graph, summaries, uiDistDir, options.cwd),
  );
  // Keep localhost sockets alive longer than Node's 5s default to avoid stale
  // keep-alive connection resets under WebKitGTK (which surface as "Load failed").
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  const port = await listenWithFallback(server, options.port ?? DEFAULT_PORT);
  const url = `http://localhost:${port}`;

  if (options.open !== false) {
    openBrowser(url);
  }

  let closePromise: Promise<void> | undefined;

  return {
    port,
    url,
    close: () => {
      closePromise ??= new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
        server.closeAllConnections();
      });
      return closePromise;
    },
  };
}
