# Coding Standards

Repo-wide judgement calls for code review. Mechanical checks (TypeScript strictness, browser-safe imports, unused dependencies) are enforced by `pnpm typecheck`, `pnpm lint`, and `pnpm test`.

- **Domain vocabulary:** Use terms from `GLOSSARY.md` consistently in types, function names, and docs.
- **Deterministic output:** Sort emitted graph nodes, edges, and rendered map entries deterministically (ASCII order via `compareAscii`) so outputs never vary across OSes or runs.
- **No silent drops:** Record dynamic, external, or unresolvable imports, calls, and routes as explicit `UnresolvedReference` entries rather than silently omitting them. Standard JS globals (`console`, `Math`, `JSON`, etc.) and built-in prototype methods (`trim`, `map`, `filter`, etc.) are excluded from `call` `UnresolvedReference` noise; imported external packages still emit `reason: "external"`. Resolved non-parser targets (outside `.d.ts`/`.d.mts`/`.d.cts`) are skipped generically without creating `File` nodes or `UnresolvedReference` entries, while `UNPARSED_ASSET_EXTENSIONS` covers unresolved asset/SFC specifiers (per #24 and #27).
- **Browser-safe contract boundary:** Keep filesystem and parser logic isolated from `@flumemap/core` subpath exports checked by `scripts/check-browser-imports.mjs`.
- **Core module layout:** Keep shared JS/TS parsing and resolution under `packages/core/src/languages/ts-js/` and framework adapter logic under `packages/core/src/adapters/<framework>/`. Reuse shared helpers in `adapters/shared.ts` rather than duplicating handler resolution, path joining, or `package.json` dependency scans. Place new AST extraction or linking logic in sibling `parser-*.ts` or `*-linker.ts` modules rather than bloating `parser.ts` or `build-graph.ts`.
- **Wrapped export resolution:** When resolving an exported symbol that may be wrapped in a framework helper (e.g., `fp(...)`), check `callInits` before `fnBySymbol` so wrapper metadata is not lost.
