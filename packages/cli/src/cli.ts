import { buildGraph } from "@flumemap/core";
import { runExec } from "./exec.js";
import { parseRepo } from "./parse.js";
import { startServer, type RunningServer } from "./server.js";

export type CliCommand = "parse" | "serve" | "exec" | "help";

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

/** Parse CLI arguments for `flumemap [parse|serve|exec|help] ...`. */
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
    } else if (!command && (arg === "parse" || arg === "serve" || arg === "exec" || arg === "help")) {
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
  if (dryRun && resolvedCommand !== "parse") {
    throw new Error("--dry-run is only valid with `flumemap parse`");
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

  return {
    command: resolvedCommand,
    port,
    open,
    refresh,
  };
}

function formatHelp(useColor: boolean): string {
  const rose = (s: string) => (useColor ? `\x1b[38;2;225;29;72m${s}\x1b[0m` : s);
  const emerald = (s: string) => (useColor ? `\x1b[38;2;16;185;129m${s}\x1b[0m` : s);
  const bold = (s: string) => (useColor ? `\x1b[1m${s}\x1b[0m` : s);
  const dim = (s: string) => (useColor ? `\x1b[2m${s}\x1b[0m` : s);

  const logo = [
    `    ╭─────╮`,
    `${rose("●──")} │ ${emerald("01")}  │${emerald("──▶")}  ${bold("FlumeMap")}`,
    `    │ ${rose("10")}  │     ${dim("Local-first codebase flow explorer")}`,
    `    ╰───╲─╯`,
  ].join("\n");

  return `${logo}

Usage:
  flumemap [command] [options]

Commands:
  serve              Start the local UI server and open the browser (default)
  parse              Parse the repo and write .flumemap/graph.json + flumemap.d.ts
  exec               Run a TypeScript query against the graph (\`g\`) in a sandbox
  help               Show this help message

Options (serve):
  --port <n>         Port to listen on (default: 4310, 0 for random)
  --no-open          Do not open the browser automatically
  --refresh          Re-parse the repo instead of reusing .flumemap/graph.json

Options (parse):
  --dry-run          Parse in memory and report timing without writing .flumemap/

Options (exec):
  -e <code>          Inline TypeScript to execute (otherwise reads from stdin)
  --timeout <ms>     Execution timeout in ms (default: 2000)
  --max-output <n>   Max output characters before truncation (default: 4000)
  --full             Disable output truncation
  --refresh          Re-parse the repo before executing

General:
  -h, --help         Show this help message

Examples:
  flumemap
  flumemap serve --port 4310 --no-open
  flumemap parse --dry-run
  flumemap exec -e "g.entries()"
  echo "g.hubs()" | flumemap exec --full`;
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

  const server = await startServer({
    cwd,
    port: args.port,
    open: args.open,
    refresh: args.refresh,
  });
  log(`FlumeMap UI listening on ${server.url} (port ${server.port})`);
  return { command: "serve", server };
}
