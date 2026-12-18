import { parseRepo } from "./parse.js";
import { startServer, type RunningServer } from "./server.js";

export type CliCommand = "parse" | "serve";

export interface CliArgs {
  command: CliCommand;
  port: number;
  open: boolean;
  refresh: boolean;
}

export interface RunCliOptions {
  cwd?: string;
  log?: (message: string) => void;
}

export interface RunCliResult {
  command: CliCommand;
  server?: RunningServer;
}

function parsePort(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid --port value: ${raw}`);
  }
  const port = Number(raw);
  if (port < 0 || port > 65535) {
    throw new Error(`Invalid --port value (expected 0-65535): ${raw}`);
  }
  return port;
}

/** Parse CLI arguments for `traceflow [parse|serve] [--port <n>] [--no-open] [--refresh]`. */
export function parseCliArgs(argv: readonly string[]): CliArgs {
  let command: CliCommand | undefined;
  let port = 4310;
  let open = true;
  let refresh = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--no-open") {
      open = false;
    } else if (arg === "--refresh") {
      refresh = true;
    } else if (arg === "--port") {
      const next = argv[++i];
      if (next === undefined) {
        throw new Error("Missing value for --port");
      }
      port = parsePort(next);
    } else if (arg.startsWith("--port=")) {
      port = parsePort(arg.slice("--port=".length));
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else if (!command && (arg === "parse" || arg === "serve")) {
      command = arg;
    } else {
      throw new Error(`Unknown command: ${arg}`);
    }
  }

  return {
    command: command ?? "serve",
    port,
    open,
    refresh,
  };
}

/** Execute a TraceFlow CLI command (`parse` or `serve`). */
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

  const server = await startServer({
    cwd,
    port: args.port,
    open: args.open,
    refresh: args.refresh,
  });
  log(`TraceFlow UI listening on ${server.url} (port ${server.port})`);
  return { command: "serve", server };
}
