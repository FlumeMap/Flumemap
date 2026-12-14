# Coding Standards

Repo-wide judgement calls for code review. Mechanical checks (TypeScript strictness, browser-safe imports, unused dependencies) are enforced by `pnpm typecheck`, `pnpm lint`, and `pnpm test`.

- **Domain vocabulary:** Use terms from `GLOSSARY.md` (`Entry Point`, `Flow`, `Module`, `File`, `Function`, `Node`, `Edge`, `Unresolved Reference`) consistently in types, function names, and docs.
- **Deterministic output:** Sort emitted graph nodes, edges, and rendered map entries deterministically (ASCII order via `compareAscii`) so outputs never vary across OSes or runs.
- **No silent drops:** Record dynamic, external, or unresolvable imports, calls, and routes as explicit `UnresolvedReference` entries rather than silently omitting them. Standard JS globals (`console`, `Math`, `JSON`, etc.) and built-in prototype methods (`trim`, `map`, `filter`, etc.) are excluded from `call` `UnresolvedReference` noise; imported external packages still emit `reason: "external"`.
- **Browser-safe contract boundary:** Keep `packages/core/src/schema.ts` and `packages/ui/src/**` free of `node:*` imports; isolate filesystem and parser logic in `packages/core/src/` modules outside `schema.ts`.
