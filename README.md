<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/final-horizontal-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/final-horizontal.svg" />
  <img alt="TraceFlow" src="docs/assets/final-horizontal.svg" width="320" />
</picture>

# TraceFlow *(working title)*

> **Zero-setup, local-first codebase intelligence & plain-English visual flow explorer—built to pair live with Antigravity CLI.**

Run one command inside any repository:

```bash
npx traceflow
```

It parses your real code deterministically, renders an interactive visual flow where every step has plain-English explanations, and stays live-synced with **Antigravity CLI**—no cloud account, no database setup, and no MCP required.

---

## Documentation
- **[Detailed Idea & Architecture Spec](docs/IDEA_SPEC.md)** — Full breakdown of the problem, product design, deterministic AST parsing, plain-English node summaries, Antigravity CLI live-sync bridge, and phased roadmap.
