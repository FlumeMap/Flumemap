## Agent skills

### Issue tracker

GitLab issues via `glab` (`FlumeMap/flumemap`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context (`GLOSSARY.md` + `docs/adr/` at repo root). See `docs/agents/domain.md`.

### Coding standards

Repo-wide review rules (read during `/code-review`). See `CODING_STANDARDS.md`.

### Benchmark repos

Local real-world test repos (when present) live under `.scratch/tmp/<framework>/<repo>`. Summarize a repo's graph with `node scripts/audit-graph.mjs <repoPath>`.
