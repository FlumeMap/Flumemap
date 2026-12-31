<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/final-horizontal-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/final-horizontal.svg">
    <img alt="FlumeMap" src="docs/assets/final-horizontal.svg" width="320">
  </picture>
</p>

<p align="center">
  <strong>See how your code actually runs — for you and your AI.</strong><br>
  Zero-setup, local-first visual flow explorer built on deterministic AST parsing and plain-English step summaries.
</p>

<hr>

<p align="center">
  <a href="https://www.npmjs.com/package/flumemap"><img alt="npm version" src="https://img.shields.io/npm/v/flumemap?style=for-the-badge&color=0891b2"></a>
  <a href="https://github.com/FlumeMap/Flumemap/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/FlumeMap/Flumemap/ci.yml?branch=main&style=for-the-badge&label=CI"></a>
  <img alt="Node 24+" src="https://img.shields.io/badge/node-24%2B-339933?style=for-the-badge">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-0e7490?style=for-the-badge"></a>
</p>

<br>

<!-- Add docs/assets/overview.png screenshot here once captured (swap for GIF/video later) -->

## Why FlumeMap?

AI coding agents write code faster than humans can read it. Existing tools leave a gap:

- **Raw dependency graphs** dump hundreds of tangled file boxes on screen.
- **AI-only MCP graphs** help the agent, not the human reading the code.
- **LLM-generated maps** guess from filenames — and a map that is 90% right is worse than no map.

**FlumeMap gives both you and your AI one shared, deterministic map.**

- **Deterministic structure** — Every route, caller, and edge comes from AST parsing (`oxc-parser`, `ts-morph`) and framework adapters, never LLM guesses.
- **Flow-first, not hairball-first** — Opens with **Entry Points** and loads only the **Flow** you pick, keeping large repos readable.
- **Plain-English Summaries** — Each File and Function gets a short, hash-cached explanation (optional local Ollama via `--model` or agent-authored via `--set` / `--apply`).
- **Local-first & zero setup** — Runs on your machine. No account, no database, no MCP server, no code leaving your repo.
- **Agent-agnostic** — Any terminal agent can read `.flumemap/` and run `npx flumemap exec` or `summarize`.

## Quick Start

> Requires **Node.js >= 24**

Run one command inside any repository:

```bash
npx flumemap
```

1. **Parse** — Scans your repo and writes `.flumemap/graph.json` and `flumemap.d.ts`.
2. **Explore** — Opens the local UI (`http://localhost:4310`), where you pick an **Entry Point** and inspect the real call chain.
3. **Query** — Runs type-checked graph queries from your terminal or coding agent with `flumemap exec`.

See the [CLI README](packages/cli/README.md) for all commands, flags, and recipes.

## CLI Commands

| Command | Purpose |
| :--- | :--- |
| `serve` | Start the local UI server and open the browser (default) |
| `parse` | Parse the repo into `.flumemap/graph.json` + `flumemap.d.ts` |
| `exec` | Run a TypeScript query against `g` in a sandbox |
| `summarize` | Check missing/stale Summaries, apply agent entries, or run local Ollama |

## Language & Framework Support

| Language | Framework / Runtime | Status |
| :--- | :--- | :--- |
| TypeScript / JS | Express, Fastify, Next.js App Router, Next.js Pages Router | ✅ |
| Rust | Axum, Actix-web | ⏳ |
| Python | FastAPI, Django | — |

<sub>Plain TS/JS files, imports, and calls work without a framework adapter.</sub>

## Packages

| Package | Description |
| :--- | :--- |
| [`flumemap`](packages/cli) | Zero-setup CLI and bundled local visual flow explorer UI |
| [`@flumemap/core`](packages/core) | Deterministic AST parser, flow traversal, graph math, and summary engine |
| [`packages/desktop`](packages/desktop) | Optional Tauri v2 desktop wrapper with an embedded terminal panel |

## Development

```bash
pnpm install
pnpm build          # Build TS packages + bundle UI into packages/cli/dist/ui
pnpm typecheck
pnpm lint
pnpm test
pnpm desktop:build  # Optional: build Tauri desktop app
pnpm desktop:test   # Optional: run Rust tests for desktop app
```

## Links

- [CLI Reference (`flumemap`)](packages/cli/README.md)
- [Core API (`@flumemap/core`)](packages/core/README.md)
- [Glossary](GLOSSARY.md)
- [Issues & Roadmap](https://github.com/FlumeMap/Flumemap/issues)

## License

[Apache-2.0](LICENSE)
