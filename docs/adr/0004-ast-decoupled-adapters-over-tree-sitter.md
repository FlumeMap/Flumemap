---
status: accepted
---

# AST-decoupled `FrameworkAdapter` contract and per-language adapters over `tree-sitter`

Although `docs/IDEA_SPEC.md` originally envisioned `tree-sitter` for multi-language support, `tree-sitter` provides raw concrete syntax trees without module, `tsconfig`, or package resolution and requires native builds. We decided to keep `oxc-parser` + `oxc-resolver` for JS/TS (using separate ESM and CJS resolver instances per `tsconfig.json`), decouple `FrameworkAdapter` and `buildGraph` from raw `oxc-parser` AST types via normalized `ParsedFile` outputs, and use dedicated native parser + resolver adapters per language (such as `go/parser` + `go list` for Go or `ast` + package resolution for Python) in future phases instead of `tree-sitter`.

## Consequences

- **Two-axis layout:** Keep **languages** (`languages/`, e.g., `ts-js/` now and `go/` / `python/` later) separate from **frameworks** (`adapters/`, one folder per framework such as `express/index.ts`, `nextjs-app-router/index.ts`, `fastify/index.ts`). Multiple frameworks in the same language share the language layer 100%.
- **No framework-specific fields in `ParsedFile`:** Language parsers emit generic language facts only (symbols, imports, exports, re-exports, calls, directives like `"use server"`, literals, decorators later)—never framework-specific fields such as `expressRoutes`, `fastifyPlugins`, or `nextActions`.
- **Phase 3 (`FrameworkAdapter`):** Adapters consume normalized language facts rather than `oxc-parser` AST nodes, making `buildGraph` and `graph-math` language- and framework-agnostic.
- **Phase 7 (Multi-language):** Adding Go or Python means implementing a new parser + resolver adapter under `languages/` against the same normalized contract rather than introducing a `tree-sitter` runtime dependency.
