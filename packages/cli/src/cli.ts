import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildGraph } from "@flumemap/core";
import { runExec } from "./exec.js";
import { parseRepo } from "./parse.js";
import { startServer, type RunningServer } from "./server.js";
import {
  applySummariesPayload,
  buildMissingSummariesReport,
  setSummaryEntry,
} from "./summarize.js";
import { formatHelp } from "./cli-help.js";
import { summarizeWithOllama } from "./summarize-ollama.js";

export type CliCommand = "parse" | "serve" | "exec" | "summarize" | "help";

export interface CliArgs {
  command: CliCommand;
  port: number;
  open: boolean;
  refresh: boolean;
  dryRun?: boolean;
  code?: string;
  timeoutMs?: number;
  maxOutput?: number;
  full?: boolean;
  missing?: boolean;
  apply?: boolean;
  file?: string;
  set?: string;
  hash?: string;
  text?: string;
  model?: string;
  baseUrl?: string;
  concurrency?: number;
  refreshModel?: boolean;
  force?: boolean;
}

export interface RunCliOptions {
  cwd?: string;
  log?: (message: string) => void;
  stdin?: NodeJS.ReadableStream;
  fetch?: typeof fetch;
}

export interface RunCliResult {
  command: CliCommand;
  server?: RunningServer;
}

const DEFAULT_EXEC_TIMEOUT_MS = 2000;
const DEFAULT_EXEC_MAX_OUTPUT = 4000;

function parseIntFlag(flag: string, raw: string, min: number, max: number): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid ${flag} value: ${raw}`);
  }
  const value = Number(raw);
  if (value < min || value > max) {
    throw new Error(`Invalid ${flag} value (expected ${min}-${max}): ${raw}`);
  }
  return value;
}

function readFlagValue(
  argv: readonly string[],
  index: number,
  flag: string,
): { value: string; nextIndex: number } {
  const arg = argv[index]!;
  if (arg.startsWith(`${flag}=`)) {
    return { value: arg.slice(flag.length + 1), nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined) {
    throw new Error(`Missing value for ${flag}`);
  }
  return { value: next, nextIndex: index + 1 };
}

/** Parse CLI arguments for `flumemap [parse|serve|exec|summarize|help] ...`. */
export function parseCliArgs(argv: readonly string[]): CliArgs {
  let command: CliCommand | undefined;
  let port = 4310;
  let hasPort = false;
  let open = true;
  let hasNoOpen = false;
  let refresh = false;
  let dryRun = false;
  let help = false;
  let code: string | undefined;
  let timeoutMs = DEFAULT_EXEC_TIMEOUT_MS;
  let hasTimeout = false;
  let maxOutput = DEFAULT_EXEC_MAX_OUTPUT;
  let hasMaxOutput = false;
  let full = false;
  let missing = false;
  let apply = false;
  let file: string | undefined;
  let set: string | undefined;
  let hash: string | undefined;
  let text: string | undefined;
  let model: string | undefined;
  let baseUrl: string | undefined;
  let concurrency: number | undefined;
  let refreshModel = false;
  let force = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--no-open") {
      open = false;
      hasNoOpen = true;
    } else if (arg === "--refresh") {
      refresh = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--full") {
      full = true;
    } else if (arg === "--missing") {
      missing = true;
    } else if (arg === "--apply") {
      apply = true;
    } else if (arg === "--file" || arg.startsWith("--file=")) {
      const res = readFlagValue(argv, i, "--file");
      file = res.value;
      i = res.nextIndex;
    } else if (arg === "--set" || arg.startsWith("--set=")) {
      const res = readFlagValue(argv, i, "--set");
      set = res.value;
      i = res.nextIndex;
    } else if (arg === "--hash" || arg.startsWith("--hash=")) {
      const res = readFlagValue(argv, i, "--hash");
      hash = res.value;
      i = res.nextIndex;
    } else if (arg === "--text" || arg.startsWith("--text=")) {
      const res = readFlagValue(argv, i, "--text");
      text = res.value;
      i = res.nextIndex;
    } else if (arg === "--model" || arg.startsWith("--model=")) {
      const res = readFlagValue(argv, i, "--model");
      model = res.value;
      i = res.nextIndex;
    } else if (arg === "--base-url" || arg.startsWith("--base-url=")) {
      const res = readFlagValue(argv, i, "--base-url");
      baseUrl = res.value;
      i = res.nextIndex;
    } else if (arg === "--concurrency" || arg.startsWith("--concurrency=")) {
      const res = readFlagValue(argv, i, "--concurrency");
      concurrency = parseIntFlag("--concurrency", res.value, 1, Number.MAX_SAFE_INTEGER);
      i = res.nextIndex;
    } else if (arg === "--refresh-model") {
      refreshModel = true;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--port" || arg.startsWith("--port=")) {
      const res = readFlagValue(argv, i, "--port");
      port = parseIntFlag("--port", res.value, 0, 65535);
      hasPort = true;
      i = res.nextIndex;
    } else if (arg === "-e" || arg.startsWith("-e=")) {
      const res = readFlagValue(argv, i, "-e");
      code = res.value;
      i = res.nextIndex;
    } else if (arg === "--timeout" || arg.startsWith("--timeout=")) {
      const res = readFlagValue(argv, i, "--timeout");
      timeoutMs = parseIntFlag("--timeout", res.value, 1, Number.MAX_SAFE_INTEGER);
      hasTimeout = true;
      i = res.nextIndex;
    } else if (arg === "--max-output" || arg.startsWith("--max-output=")) {
      const res = readFlagValue(argv, i, "--max-output");
      maxOutput = parseIntFlag("--max-output", res.value, 1, Number.MAX_SAFE_INTEGER);
      hasMaxOutput = true;
      i = res.nextIndex;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else if (
      !command &&
      (arg === "parse" || arg === "serve" || arg === "exec" || arg === "summarize" || arg === "help")
    ) {
      command = arg;
    } else {
      throw new Error(`Unknown command: ${arg}`);
    }
  }

  const resolvedCommand = help ? "help" : (command ?? "serve");
  if (resolvedCommand === "help") {
    return {
      command: "help",
      port,
      open,
      refresh,
    };
  }
  if (dryRun && resolvedCommand !== "parse" && resolvedCommand !== "summarize") {
    throw new Error("--dry-run is only valid with `flumemap parse` or `flumemap summarize`");
  }
  if (hasPort && resolvedCommand !== "serve") {
    throw new Error("--port is only valid with `flumemap serve`");
  }
  if (hasNoOpen && resolvedCommand !== "serve") {
    throw new Error("--no-open is only valid with `flumemap serve`");
  }
  if (code !== undefined && resolvedCommand !== "exec") {
    throw new Error("-e is only valid with `flumemap exec`");
  }
  if (hasTimeout && resolvedCommand !== "exec") {
    throw new Error("--timeout is only valid with `flumemap exec`");
  }
  if (hasMaxOutput && resolvedCommand !== "exec") {
    throw new Error("--max-output is only valid with `flumemap exec`");
  }
  if (full && resolvedCommand !== "exec") {
    throw new Error("--full is only valid with `flumemap exec`");
  }
  if (missing && resolvedCommand !== "summarize") {
    throw new Error("--missing is only valid with `flumemap summarize`");
  }
  if (apply && resolvedCommand !== "summarize") {
    throw new Error("--apply is only valid with `flumemap summarize`");
  }
  if (file !== undefined && resolvedCommand !== "summarize") {
    throw new Error("--file is only valid with `flumemap summarize`");
  }
  if (set !== undefined && resolvedCommand !== "summarize") {
    throw new Error("--set is only valid with `flumemap summarize`");
  }
  if (hash !== undefined && resolvedCommand !== "summarize") {
    throw new Error("--hash is only valid with `flumemap summarize`");
  }
  if (text !== undefined && resolvedCommand !== "summarize") {
    throw new Error("--text is only valid with `flumemap summarize`");
  }
  if (
    (model !== undefined ||
      baseUrl !== undefined ||
      concurrency !== undefined ||
      refreshModel ||
      force) &&
    resolvedCommand !== "summarize"
  ) {
    throw new Error(
      "--model, --base-url, --concurrency, --refresh-model, and --force are only valid with `flumemap summarize`",
    );
  }
  if (resolvedCommand === "parse") {
    return {
      command: "parse",
      port,
      open,
      refresh,
      dryRun,
    };
  }
  if (resolvedCommand === "exec") {
    return {
      command: "exec",
      port,
      open,
      refresh,
      ...(code !== undefined ? { code } : {}),
      timeoutMs,
      maxOutput,
      full,
    };
  }
  if (resolvedCommand === "summarize") {
    const modeCount =
      Number(missing) +
      Number(apply) +
      Number(set !== undefined) +
      Number(model !== undefined);
    if (modeCount !== 1) {
      throw new Error(
        "Specify exactly one of --missing, --apply, --set <nodeId>, or --model <name> with `flumemap summarize`.",
      );
    }
    if (file !== undefined && !apply) {
      throw new Error("--file is only valid with `flumemap summarize --apply`");
    }
    if ((hash !== undefined || text !== undefined) && set === undefined) {
      throw new Error("--hash and --text are only valid with `flumemap summarize --set`");
    }
    if (set !== undefined && (hash === undefined || text === undefined)) {
      throw new Error("`flumemap summarize --set` requires both --hash and --text.");
    }
    if (
      (baseUrl !== undefined || concurrency !== undefined || refreshModel || force) &&
      model === undefined
    ) {
      throw new Error(
        "--base-url, --concurrency, --refresh-model, and --force are only valid with `flumemap summarize --model`.",
      );
    }
    return {
      command: "summarize",
      port,
      open,
      refresh,
      dryRun,
      missing,
      apply,
      ...(file !== undefined ? { file } : {}),
      ...(set !== undefined ? { set } : {}),
      ...(hash !== undefined ? { hash } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(concurrency !== undefined ? { concurrency } : {}),
      ...(refreshModel ? { refreshModel } : {}),
      ...(force ? { force } : {}),
    };
  }

  return {
    command: resolvedCommand,
    port,
    open,
    refresh,
  };
}

async function readStreamUtf8(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function formatDuration(ms: number): string {
  const rounded = Math.round(ms);
  return rounded < 1000 ? `${rounded}ms` : `${(rounded / 1000).toFixed(2)}s`;
}

/** Execute a FlumeMap CLI command (`parse`, `serve`, `exec`, or `help`). */
export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {},
): Promise<RunCliResult> {
  const args = parseCliArgs(argv);
  const cwd = options.cwd ?? process.cwd();
  const log = options.log ?? ((msg: string) => console.log(msg));

  if (args.command === "help") {
    const useColor =
      options.log === undefined && Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
    log(formatHelp(useColor));
    return { command: "help" };
  }

  if (args.command === "parse") {
    const startMs = performance.now();
    if (args.dryRun) {
      const graph = await buildGraph(cwd, { useCache: false });
      for (const warning of graph.metadata.warnings ?? []) {
        console.warn(warning);
      }
      const elapsed = formatDuration(performance.now() - startMs);
      const { filesFound, filesParsed } = graph.metadata;
      log(
        `Parsed ${filesParsed ?? 0}/${filesFound ?? 0} files in ${elapsed} (dry-run, nothing written)`,
      );
      return { command: "parse" };
    }
    const result = await parseRepo(cwd);
    const elapsed = formatDuration(performance.now() - startMs);
    const { filesFound, filesParsed } = result.graph.metadata;
    log(
      `Parsed ${filesParsed ?? 0}/${filesFound ?? 0} files in ${elapsed} -> .flumemap/graph.json & .flumemap/flumemap.d.ts`,
    );
    return { command: "parse" };
  }

  if (args.command === "exec") {
    let code = args.code;
    if (code === undefined) {
      const stdin = options.stdin ?? process.stdin;
      if (!(stdin === process.stdin && process.stdin.isTTY)) {
        code = await readStreamUtf8(stdin);
      }
    }
    if (!code || code.trim().length === 0) {
      throw new Error("No TypeScript input provided. Pass -e <code> or pipe via stdin.");
    }
    const execResult = await runExec({
      cwd,
      code,
      ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
      ...(args.maxOutput !== undefined ? { maxOutput: args.maxOutput } : {}),
      ...(args.full !== undefined ? { full: args.full } : {}),
      refresh: args.refresh,
    });
    if (execResult.output.length > 0) {
      log(execResult.output);
    }
    return { command: "exec" };
  }

  if (args.command === "summarize") {
    if (args.missing) {
      const report = await buildMissingSummariesReport(cwd, {
        refresh: args.refresh,
      });
      log(JSON.stringify(report, null, 2));
      return { command: "summarize" };
    }
    if (args.apply) {
      let rawText: string | undefined;
      if (args.file !== undefined) {
        rawText = readFileSync(resolve(cwd, args.file), "utf8");
      } else {
        const stdin = options.stdin ?? process.stdin;
        if (!(stdin === process.stdin && process.stdin.isTTY)) {
          rawText = await readStreamUtf8(stdin);
        }
      }
      if (!rawText || rawText.trim().length === 0) {
        throw new Error("No JSON input provided. Pass --file <path> or pipe JSON via stdin.");
      }
      const result = applySummariesPayload(cwd, rawText, { dryRun: args.dryRun });
      log(JSON.stringify(result, null, 2));
      return { command: "summarize" };
    }
    if (args.model !== undefined) {
      const result = await summarizeWithOllama(cwd, {
        model: args.model,
        ...(args.baseUrl !== undefined ? { baseUrl: args.baseUrl } : {}),
        ...(args.concurrency !== undefined ? { concurrency: args.concurrency } : {}),
        refreshModel: args.refreshModel,
        force: args.force,
        dryRun: args.dryRun,
        refresh: args.refresh,
        ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      });
      log(JSON.stringify(result, null, 2));
      return { command: "summarize" };
    }
    const result = setSummaryEntry(cwd, args.set!, args.hash!, args.text!, {
      dryRun: args.dryRun,
    });
    log(JSON.stringify(result, null, 2));
    return { command: "summarize" };
  }

  const server = await startServer({
    cwd,
    port: args.port,
    open: args.open,
    refresh: args.refresh,
  });
  log(`FlumeMap UI listening on ${server.url} (port ${server.port})`);
  return { command: "serve", server };
}
