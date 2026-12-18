import { runExec } from "./exec.js";
import { parseRepo } from "./parse.js";
import { startServer, type RunningServer } from "./server.js";

export type CliCommand = "parse" | "serve" | "exec";

export interface CliArgs {
  command: CliCommand;
  port: number;
  open: boolean;
  refresh: boolean;
  code?: string;
  timeoutMs?: number;
  maxOutput?: number;
  full?: boolean;
}

export interface RunCliOptions {
  cwd?: string;
  log?: (message: string) => void;
  stdin?: NodeJS.ReadableStream;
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

/** Parse CLI arguments for `traceflow [parse|serve|exec] ...`. */
export function parseCliArgs(argv: readonly string[]): CliArgs {
  let command: CliCommand | undefined;
  let port = 4310;
  let open = true;
  let refresh = false;
  let code: string | undefined;
  let timeoutMs = DEFAULT_EXEC_TIMEOUT_MS;
  let maxOutput = DEFAULT_EXEC_MAX_OUTPUT;
  let full = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--no-open") {
      open = false;
    } else if (arg === "--refresh") {
      refresh = true;
    } else if (arg === "--full") {
      full = true;
    } else if (arg === "--port" || arg.startsWith("--port=")) {
      const res = readFlagValue(argv, i, "--port");
      port = parseIntFlag("--port", res.value, 0, 65535);
      i = res.nextIndex;
    } else if (arg === "-e") {
      const res = readFlagValue(argv, i, "-e");
      code = res.value;
      i = res.nextIndex;
    } else if (arg === "--timeout" || arg.startsWith("--timeout=")) {
      const res = readFlagValue(argv, i, "--timeout");
      timeoutMs = parseIntFlag("--timeout", res.value, 1, Number.MAX_SAFE_INTEGER);
      i = res.nextIndex;
    } else if (arg === "--max-output" || arg.startsWith("--max-output=")) {
      const res = readFlagValue(argv, i, "--max-output");
      maxOutput = parseIntFlag("--max-output", res.value, 1, Number.MAX_SAFE_INTEGER);
      i = res.nextIndex;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else if (!command && (arg === "parse" || arg === "serve" || arg === "exec")) {
      command = arg;
    } else {
      throw new Error(`Unknown command: ${arg}`);
    }
  }

  const resolvedCommand = command ?? "serve";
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

/** Execute a TraceFlow CLI command (`parse`, `serve`, or `exec`). */
export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {},
): Promise<RunCliResult> {
  const args = parseCliArgs(argv);
  const cwd = options.cwd ?? process.cwd();
  const log = options.log ?? ((msg: string) => console.log(msg));

  if (args.command === "parse") {
    const result = await parseRepo(cwd);
    const { filesFound, filesParsed } = result.graph.metadata;
    log(
      `Parsed ${filesParsed ?? 0}/${filesFound ?? 0} files -> .traceflow/graph.json & .traceflow/traceflow.d.ts`,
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

  const server = await startServer({
    cwd,
    port: args.port,
    open: args.open,
    refresh: args.refresh,
  });
  log(`TraceFlow UI listening on ${server.url} (port ${server.port})`);
  return { command: "serve", server };
}
