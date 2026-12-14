---
status: proposed
---

# Hybrid `oxc-parser` primary pass with scoped `ts-morph` fallback

Parsing large TypeScript and JavaScript repositories with a full type-checker (`ts-morph`) is too slow and memory-heavy for fast local workflows, whereas syntax-only parsing (`oxc-parser` + `oxc-resolver`) cannot resolve dynamic dispatch or interface-typed method calls. Pending a time-boxed Phase 1 benchmark spike, we decided to use `oxc-parser` (+ `oxc-resolver`) as the fast primary pass, record unresolvable sites as explicit Unresolved References, and provide an opt-in scoped `ts-morph` fallback (`skipAddingFilesFromTsConfig: true`) that loads only ambiguous files and their direct dependencies.
