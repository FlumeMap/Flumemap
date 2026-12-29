<p align="center">
  <img alt="FlumeMap" src="https://raw.githubusercontent.com/FlumeMap/Flumemap/main/packages/ui/public/final-symbol-light.svg" width="88">
</p>

<h1 align="center">FlumeMap</h1>

<p align="center">
  <strong>Zero-setup, local-first codebase intelligence & visual flow explorer — built from deterministic AST parsing.</strong>
</p>

## Quick Start

> Requires **Node.js >= 24**

```bash
npx flumemap
```

No cloud account, no database, and no MCP server required. Everything runs locally on your machine.

## Commands

| Command | Purpose |
| :--- | :--- |
| `flumemap serve` | Start the local UI server and open the browser (default, port `4310`) |
| `flumemap parse` | Parse the repo and write `.flumemap/graph.json` + `flumemap.d.ts` |
| `flumemap exec` | Run a TypeScript query against the graph (`g`) in a sandbox |
| `flumemap summarize` | List missing/stale Summaries, apply JSON entries, or run a local Ollama model |

```bash
npx flumemap serve --port 4310 --no-open
npx flumemap parse --dry-run
npx flumemap exec -e "g.entries()"
npx flumemap summarize --missing
```

## Framework Support

- **TypeScript / JavaScript:** Express, Fastify, Next.js App Router, Next.js Pages Router (plus plain imports/calls with no adapter).

## Links

- Source & Docs: https://github.com/FlumeMap/Flumemap
- Issues: https://github.com/FlumeMap/Flumemap/issues
- Core library: https://www.npmjs.com/package/@flumemap/core

## License

Apache-2.0
