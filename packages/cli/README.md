<p align="center">
  <img alt="FlumeMap" src="https://raw.githubusercontent.com/FlumeMap/Flumemap/main/packages/ui/public/final-symbol-light.svg" width="88">
</p>

<h1 align="center">flumemap</h1>

<p align="center">
  <strong>Zero-setup, local-first visual flow explorer and codebase intelligence CLI.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/flumemap"><img alt="npm version" src="https://img.shields.io/npm/v/flumemap"></a>
  <img alt="Node >=24" src="https://img.shields.io/badge/node-%3E%3D24-339933">
  <a href="https://github.com/FlumeMap/Flumemap/blob/main/LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
</p>

## Quick Start

Requires **Node.js >= 24**. Run inside any TypeScript or JavaScript repository:

```bash
npx flumemap
```

No account, no database, and no MCP server required. Everything runs locally and writes `.flumemap/graph.json` plus `flumemap.d.ts` — no code leaves your machine.

## Commands

| Command | Purpose |
| :--- | :--- |
| `flumemap serve` | Start the local UI server and open the browser (default, port `4310`) |
| `flumemap parse` | Parse the repo and write `.flumemap/graph.json` + `flumemap.d.ts` |
| `flumemap exec` | Run a TypeScript query against the graph (`g`) in a sandbox |
| `flumemap summarize` | Inspect missing/stale Summaries, apply JSON entries, or run local Ollama |

## Common Options & Recipes

### `serve`

```bash
npx flumemap serve --port 4310 --no-open
npx flumemap --refresh   # Re-parse instead of reusing .flumemap/graph.json
```

### `parse`

```bash
npx flumemap parse --dry-run   # Parse in memory and print timing without writing files
```

### `exec`

Query the graph from your terminal or any coding agent:

```bash
npx flumemap exec -e "g.entries()"
echo "g.hubs()" | npx flumemap exec --full
```

Key flags: `-e <code>`, `--timeout <ms>` (default `2000`), `--max-output <n>` (default `4000`), `--full`, `--refresh`.

### `summarize`

```bash
# List missing and stale File/Function nodes as JSON (read-only)
npx flumemap summarize --missing

# Save an agent-authored Summary for a single node
npx flumemap summarize --set file:src/index.ts --hash abc123 --text "Exports app entry."

# Generate missing/stale Summaries locally with Ollama
npx flumemap summarize --model qwen2.5-coder:7b
```

Key flags: `--missing`, `--apply --file <path>`, `--set <nodeId> --hash <hash> --text <summary>`, `--model <name>`, `--base-url <url>`, `--concurrency <n>`, `--refresh-model`, `--force`, `--dry-run`, `--refresh`.

## Framework Support

- **TypeScript / JavaScript:** Express, Fastify, Next.js App Router, Next.js Pages Router (plus plain imports and calls with no adapter).

## Links

- Source & Docs: https://github.com/FlumeMap/Flumemap
- Issues & Roadmap: https://github.com/FlumeMap/Flumemap/issues
- Core library: https://www.npmjs.com/package/@flumemap/core

## License

Apache-2.0
