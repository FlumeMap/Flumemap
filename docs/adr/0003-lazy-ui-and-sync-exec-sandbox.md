# Lazy UI endpoints and synchronous `exec` sandbox

Serving the entire `.traceflow/graph.json` to the browser or running arbitrary TypeScript with async/host access would stall large repositories and create unsafe or non-terminating agent queries. We decided to split the Phase 2 `node:http` surface into lazy read endpoints (`GET /api/overview`, `GET /api/entries`, `GET /api/flow?entry=...`) paired with `elkjs` compound layout (Functions grouped inside File containers), and to constrain `npx traceflow exec` to a two-stage pipeline: a virtual `ts.CompilerHost` type-check against `.traceflow/traceflow.d.ts` followed by a read-only `node:vm` sandbox exposing 8 strictly synchronous `g.*` methods (`entries`, `find`, `callers`, `deps`, `paths`, `cycles`, `blastRadius`, `hubs`). Keeping `g.*` 100% synchronous is a deliberate trade-off so `node:vm`'s post-load `2000ms` CPU timeout reliably interrupts infinite loops without async callback leaks, while capping `stdout` at `4000` chars by default (`--full` to override).

## Consequences

- **No standalone JSON-dump command:** `packages/cli` serves `/api/overview`, `/api/entries`, and `/api/flow` directly from `packages/core` / `.traceflow/graph.json` rather than adding a separate temporary JSON export command.
- **Static UI bundle path:** `pnpm --filter @traceflow/ui build:app` emits the static bundle to `packages/ui/dist`, which `packages/cli` serves directly.
- **Programmatic TS compiler via `ts-morph`:** Root `typescript@7.0.2` is `tsgo` (CLI-only with no JS compiler API); programmatic type-checking and transpilation in `packages/cli/src/exec.ts` use `ts-morph`'s `Project({ useInMemoryFileSystem: true })` / `ts` export (TypeScript 6.0.2) with `lib: ["lib.es2022.d.ts"]`.
- **Fail-soft coverage visibility before Phase 3 adapters:** `GET /api/overview` surfaces `resolutionStats` and `unresolved` counts (and file-level parse/skip visibility once added to `core`) so repositories using barrel re-exports (`index.ts`) or framework conventions like Next.js App Router parse without crashing and never silently drop files.

