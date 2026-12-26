import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SummaryEntrySchema,
  SummaryNodeIdSchema,
  compareAscii,
  extractRelPathFromNodeId,
  normalizeSummaryText,
  readSummaries,
  upsertSummaries,
  type Node,
  type SummaryEntry,
} from "@flumemap/core";
import { getSummariesPath, loadGraphReadOnly } from "./summarize.js";

export const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434";
const MAX_PROMPT_SOURCE_CHARS = 8000;

export interface SummarizeWithOllamaOptions {
  model: string;
  baseUrl?: string;
  concurrency?: number;
  refreshModel?: boolean;
  force?: boolean;
  dryRun?: boolean;
  refresh?: boolean;
  fetch?: typeof fetch;
}

export interface SummarizeWithOllamaResult {
  model: string;
  baseUrl: string;
  dryRun: boolean;
  total: number;
  skipped: number;
  targeted: number;
  summarized: number;
  summariesPath: string;
  nodeIds: string[];
}

type TargetNode = Extract<Node, { kind: "file" | "function" }>;

function readNodeSnippet(cwd: string, node: TargetNode): string {
  const relPath = extractRelPathFromNodeId(node.id);
  if (!relPath) {
    throw new Error(`Cannot determine source file path for ${node.id}.`);
  }
  const fullPath = join(cwd, relPath);
  if (!existsSync(fullPath)) {
    throw new Error(
      `Source file not found for ${node.id}: ${relPath}. Re-run with --refresh to rebuild the graph.`,
    );
  }
  const content = readFileSync(fullPath, "utf8");
  let snippet = content;
  if (node.kind === "function" && node.startLine !== undefined && node.endLine !== undefined) {
    const lines = content.split(/\r?\n/);
    snippet = lines.slice(Math.max(0, node.startLine - 1), node.endLine).join("\n");
  }
  if (snippet.length > MAX_PROMPT_SOURCE_CHARS) {
    return snippet.slice(0, MAX_PROMPT_SOURCE_CHARS);
  }
  return snippet;
}

function buildPrompt(cwd: string, node: TargetNode): string {
  const relPath = extractRelPathFromNodeId(node.id) ?? node.id;
  const snippet = readNodeSnippet(cwd, node);
  const header =
    node.kind === "file"
      ? `File: ${relPath} (role: ${node.role})`
      : `Function: ${node.id}${node.signature ? ` (${node.signature})` : ""}`;
  return [
    "Write exactly one short plain-English sentence (under 200 characters) explaining what this code does.",
    "Do not use markdown, code fences, quotes, or preamble.",
    header,
    "Code:",
    snippet,
  ].join("\n");
}

async function generateSummary(
  fetchImpl: typeof fetch,
  baseUrl: string,
  model: string,
  nodeId: string,
  prompt: string,
): Promise<string> {
  const endpoint = `${baseUrl}/api/generate`;
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, prompt, stream: false }),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to reach Ollama at ${endpoint}: ${reason}. Start Ollama (e.g. \`ollama serve\`) or pass --base-url <url>.`,
    );
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    const snippet = detail.trim().slice(0, 200);
    const hint = response.status === 404 ? ` Verify that model "${model}" is pulled (\`ollama pull ${model}\`).` : "";
    throw new Error(
      `Ollama request failed (${response.status}) at ${endpoint} for ${nodeId}${snippet ? `: ${snippet}` : "."}${hint}`,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Malformed JSON response from Ollama at ${endpoint} for ${nodeId}: ${reason}`);
  }

  if (body === null || typeof body !== "object" || typeof (body as { response?: unknown }).response !== "string") {
    throw new Error(
      `Malformed Ollama response for ${nodeId}: expected a JSON object with a string "response" field.`,
    );
  }

  const rawText = (body as { response: string }).response;
  try {
    return normalizeSummaryText(rawText);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Malformed Ollama summary output for ${nodeId}: ${reason}`);
  }
}

/** Generate and persist plain-English Summaries for File and Function Nodes using a local Ollama server. */
export async function summarizeWithOllama(
  cwd: string,
  options: SummarizeWithOllamaOptions,
): Promise<SummarizeWithOllamaResult> {
  const model = options.model.trim();
  if (model.length === 0) {
    throw new Error("Model name for --model must not be empty.");
  }
  const baseUrl = (options.baseUrl ?? DEFAULT_OLLAMA_BASE_URL).trim().replace(/\/+$/, "");
  if (baseUrl.length === 0) {
    throw new Error("Ollama --base-url must not be empty.");
  }
  const concurrency = options.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`Invalid --concurrency value (expected positive integer): ${concurrency}`);
  }
  const refreshModel = options.refreshModel ?? false;
  const force = options.force ?? false;
  const dryRun = options.dryRun ?? false;
  const fetchImpl = options.fetch ?? globalThis.fetch;

  const graph = await loadGraphReadOnly(cwd, options.refresh ?? false);
  const summariesPath = getSummariesPath(cwd);
  const store = readSummaries(summariesPath);

  const candidates = graph.nodes
    .filter((node): node is TargetNode => node.kind === "file" || node.kind === "function")
    .sort((a, b) => compareAscii(a.id, b.id));

  const targets: TargetNode[] = [];
  let skipped = 0;
  for (const node of candidates) {
    if (!node.hash) {
      skipped++;
      continue;
    }
    const existing = store.entries[node.id];
    const isFresh = existing !== undefined && existing.hash === node.hash;
    const needsRefresh =
      force ||
      !isFresh ||
      (refreshModel && existing.source === "llm" && existing.model !== model);
    if (needsRefresh) {
      targets.push(node);
    } else {
      skipped++;
    }
  }

  const nodeIds = targets.map((n) => n.id);
  if (dryRun || targets.length === 0) {
    return {
      model,
      baseUrl,
      dryRun,
      total: candidates.length,
      skipped,
      targeted: targets.length,
      summarized: 0,
      summariesPath,
      nodeIds,
    };
  }

  const updates: Record<string, SummaryEntry> = {};
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, targets.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < targets.length) {
      const idx = nextIndex++;
      const node = targets[idx]!;
      const validNodeId = SummaryNodeIdSchema.parse(node.id);
      const text = await generateSummary(
        fetchImpl,
        baseUrl,
        model,
        validNodeId,
        buildPrompt(cwd, node),
      );
      updates[validNodeId] = SummaryEntrySchema.parse({
        hash: node.hash!,
        text,
        source: "llm",
        model,
        updatedAt: new Date().toISOString(),
      });
    }
  });
  await Promise.all(workers);

  upsertSummaries(summariesPath, updates);

  return {
    model,
    baseUrl,
    dryRun: false,
    total: candidates.length,
    skipped,
    targeted: targets.length,
    summarized: nodeIds.length,
    summariesPath,
    nodeIds,
  };
}
