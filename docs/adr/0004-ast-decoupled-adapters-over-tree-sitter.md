---
status: accepted
---

# AST-decoupled `FrameworkAdapter` contract and per-language adapters over `tree-sitter`

Although `docs/IDEA_SPEC.md` originally envisioned `tree-sitter` for multi-language support, `tree-sitter` provides raw concrete syntax trees without module, `tsconfig`, or package resolution and requires native builds. We decided to keep `oxc-parser` + `oxc-resolver` for JS/TS (using separate ESM and CJS resolver instances per `tsconfig.json`), decouple `FrameworkAdapter` and `buildGraph` from raw `oxc-parser` AST types via normalized `ParsedFile` outputs, and use dedicated native parser + resolver adapters per language (such as `go/parser` + `go list` for Go or `ast` + package resolution for Python) in future phases instead of `tree-sitter`.

## Consequences

- **Phase 3 (`FrameworkAdapter`):** Adapters consume normalized symbols, calls, imports, and route fragments rather than `oxc-parser` AST nodes, making the graph builder language-agnostic.
- **Phase 7 (Multi-language):** Adding Go or Python means implementing a new parser + resolver adapter against the same normalized contract rather than introducing a `tree-sitter` runtime dependency.
