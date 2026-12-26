import { DEFAULT_OLLAMA_BASE_URL } from "./summarize-ollama.js";

/** Format the FlumeMap CLI usage text, optionally with ANSI colors. */
export function formatHelp(useColor: boolean): string {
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
  summarize          Inspect missing/stale Summaries or save agent-authored entries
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

Options (summarize):
  --missing          List missing and stale File/Function nodes as JSON (read-only)
  --apply            Validate and merge JSON entries from --file or stdin
  --file <path>      Input JSON file for --apply (never deleted)
  --set <nodeId>     Save a single source="agent" entry (requires --hash, --text)
  --hash <hash>      Content hash for --set
  --text <summary>   Plain-English summary text for --set
  --model <name>     Generate missing/stale Summaries using a local Ollama model
  --base-url <url>   Ollama server base URL (default: ${DEFAULT_OLLAMA_BASE_URL})
  --concurrency <n>  Parallel Ollama requests (positive integer, default: 1)
  --refresh-model    Re-summarize fresh entries whose saved model differs from --model
  --force            Re-summarize all File and Function nodes
  --dry-run          Report target counts without writing .flumemap/summaries.json
  --refresh          Re-parse the graph in memory before checking freshness

General:
  -h, --help         Show this help message

Examples:
  flumemap
  flumemap serve --port 4310 --no-open
  flumemap parse --dry-run
  flumemap exec -e "g.entries()"
  echo "g.hubs()" | flumemap exec --full
  flumemap summarize --missing
  flumemap summarize --apply --file summaries.input.json
  flumemap summarize --set file:src/index.ts --hash abc123 --text "Exports app entry."`;
}
