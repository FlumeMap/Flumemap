## Agent skills

### Issue tracker

GitHub issues via `gh` (`FlumeMap/Flumemap`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context (`GLOSSARY.md` + `docs/adr/` at repo root). See `docs/agents/domain.md`.

### Coding standards

Repo-wide review rules (read during `/code-review`). See `CODING_STANDARDS.md`.

### Benchmark repos

Local real-world test repos (when present) live under `.scratch/tmp/<framework>/<repo>`. Summarize a repo's graph with `node scripts/audit-graph.mjs <repoPath>`.

### Git worktrees

In a new worktree, run `pnpm install --offline --prefer-offline` (never symlink `node_modules` from the main clone, so workspace packages like `@flumemap/core` resolve to the worktree copy).
