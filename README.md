<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="packages/ui/public/final-symbol-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="packages/ui/public/final-symbol-light.svg">
    <img alt="FlumeMap" src="packages/ui/public/final-symbol-light.svg" width="96">
  </picture>
</p>

<h1 align="center">FlumeMap</h1>

<p align="center">
  <strong>See how your code actually runs — for you and your AI.</strong><br>
  Zero-setup, local-first visual flow explorer built on deterministic AST parsing, plain-English step summaries, and live agent sync.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/flumemap"><img alt="npm version" src="https://img.shields.io/npm/v/flumemap"></a>
  <a href="https://github.com/FlumeMap/Flumemap/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/FlumeMap/Flumemap/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Node >=24" src="https://img.shields.io/badge/node-%3E%3D24-339933">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
</p>

<!-- Uncomment once docs/assets/demo.gif is recorded:
<p align="center">
  <img alt="FlumeMap interactive flow explorer demo" src="docs/assets/demo.gif" width="760">
</p>
-->

## Why FlumeMap?

AI coding agents write code faster than humans can read it. Existing tools leave a gap:

- **Raw dependency graphs** dump hundreds of tangled file boxes on screen.
- **AI-only MCP graphs** help the agent, not the human reading the code.
- **LLM-generated maps** guess from filenames—and a map that is 90% right is worse than no map.

**FlumeMap gives both you and your AI one shared, deterministic map.**

- **Deterministic structure** — Every route, caller, and edge comes from AST parsing (`oxc-parser`, `ts-morph`) and framework adapters, never LLM guesses.
- **Flow-first, not hairball-first** — Opens with **Entry Points** and loads only the **Flow** you pick, keeping large repos readable.
- **Plain-English Summaries** — Each File and Function gets a short, hash-cached explanation (optional local Ollama via `--model` or agent-authored via `--set` / `--apply`).
- **Local-first & zero setup** — Runs on your machine. No account, no database, no MCP server, no code leaving your repo.
- **Agent-agnostic** — Pairs with Antigravity CLI, Claude Code, Codex, Cursor, or any terminal agent.

## Quick Start

> Requires **Node.js >= 24**

Run one command inside any repository:

```bash
npx flumemap
```

1. **Parse** — FlumeMap scans your repo and writes `.flumemap/graph.json` and `flumemap.d.ts`.
2. **Explore** — Open the local UI (`http://localhost:4310`), pick an **Entry Point**, and inspect the real call chain.
3. **Query** — Run type-checked graph queries from your terminal or agent with `flumemap exec`.

## CLI Commands

| Command | Purpose | Example |
| :--- | :--- | :--- |
| `serve` | Start the local UI server and open the browser (default) | `npx flumemap serve --port 4310 --no-open` |
| `parse` | Parse the repo into `.flumemap/graph.json` + `flumemap.d.ts` | `npx flumemap parse --dry-run` |
| `exec` | Run a TypeScript query against `g` in a sandbox | `npx flumemap exec -e "g.entries()"` |
| `summarize` | Check missing/stale Summaries, apply agent entries, or run local Ollama | `npx flumemap summarize --missing` |

<details>
<summary>Common recipes</summary>

```bash
# Re-parse instead of reusing cached .flumemap/graph.json
npx flumemap --refresh

# List all hubs without truncating output
echo "g.hubs()" | npx flumemap exec --full

# Save an agent-authored Summary for a node
npx flumemap summarize --set file:src/index.ts --hash abc123 --text "Exports app entry."

# Generate missing/stale Summaries locally with Ollama
npx flumemap summarize --model qwen2.5-coder:7b
```
</details>

## Language & Framework Support

| Language | Framework / Runtime | Status |
| :--- | :--- | :--- |
| TypeScript / JS | Express, Fastify, Next.js App Router, Next.js Pages Router | ✅ |
| Rust | Axum, Actix-web | ⏳ |
| Python | FastAPI, Django | — |

<sub>Plain TS/JS files, imports, and calls work without a framework adapter.</sub>

## Agent Support

| Agent | Status |
| :--- | :--- |
| Antigravity CLI | ⏳ |
| Claude Code | ⏳ |
| Codex | ⏳ |
| Cursor | ⏳ |
| Windsurf / Cline / OpenCode / Copilot | — |

<sub>Every terminal agent can read `.flumemap/` and run `npx flumemap exec` or `summarize`.</sub>

## Packages

| Package | Description |
| :--- | :--- |
| [`flumemap`](packages/cli) | Zero-setup CLI and bundled local visual flow explorer UI |
| [`@flumemap/core`](packages/core) | Deterministic AST parser, flow traversal, graph math, and summary engine |
| `packages/desktop` | Optional Tauri desktop wrapper |

## Development

```bash
pnpm install
pnpm build       # Build TS packages + bundle UI into packages/cli/dist/ui
pnpm typecheck
pnpm lint
pnpm test
pnpm desktop:build # Optional: build Tauri desktop app
pnpm desktop:test  # Optional: run Rust tests for desktop app
```

- [Glossary](GLOSSARY.md)
- [Issues & Roadmap](https://github.com/FlumeMap/Flumemap/issues)

## License

[Apache-2.0](LICENSE)
