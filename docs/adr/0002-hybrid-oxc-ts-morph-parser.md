---
status: accepted
---

# Hybrid `oxc-parser` primary pass with scoped `ts-morph` fallback

Parsing large TypeScript and JavaScript repositories with a full type-checker (`ts-morph`) is too slow and memory-heavy for fast local workflows, whereas syntax-only parsing (`oxc-parser` + `oxc-resolver`) cannot resolve dynamic dispatch or interface-typed method calls. Pending a time-boxed Phase 1 benchmark spike, we decided to use `oxc-parser` (+ `oxc-resolver`) as the fast primary pass, record unresolvable sites as explicit Unresolved References, and provide an opt-in scoped `ts-morph` fallback (`skipAddingFilesFromTsConfig: true`) that loads only ambiguous files and their direct dependencies.

## Benchmark Spike Results (2026-12-14)

Measured `oxc-parser` + `oxc-resolver` against `ts-morph` (`skipAddingFilesFromTsConfig: true`) on two real Express/TypeScript repositories and a synthetic 500-file TS fixture with `tsconfig` path aliases:

- **`/tmp/node-express-prisma-v1-official-app` (29 files, 61 imports):**
  - `oxc-parser` + `oxc-resolver`: `3.96 ms`, `+0.94 MB` heap delta, `44/61` local imports resolved (`17` external/non-source).
  - `ts-morph` (20% scoped, 6 seed → 20 loaded): `116.01 ms`, `+16.90 MB` heap delta, `30/38` local imports resolved.
  - `ts-morph` (100% full): `62.84 ms`, `+3.18 MB` heap delta, `45/61` local imports resolved.
- **`/tmp/bulletproof-nodejs` (28 files, 83–85 imports):**
  - `oxc-parser` + `oxc-resolver`: `2.52 ms`, `+0.61 MB` heap delta, `41/83` local imports resolved.
  - `ts-morph` (20% scoped, 6 seed → 16 loaded): `47.77 ms`, `+15.82 MB` heap delta, `23/42` local imports resolved.
  - `ts-morph` (100% full): `41.50 ms`, `48/85` local imports resolved.
- **Synthetic 500-file TS repo (500 files, 1,000 imports incl. `@mod/*` aliases):**
  - `oxc-parser` + `oxc-resolver`: `20.92 ms`, `+2.73 MB` heap delta, `500/500` local imports resolved (`500` external).
  - `ts-morph` (20% scoped, 100 seed → 120 loaded): `225.87 ms`, `+33.40 MB` heap delta, `120/240` local imports resolved.
  - `ts-morph` (100% full): `235.17 ms`, `+48.25 MB` heap delta, `500/500` local imports resolved.

Result: `oxc-parser` + `oxc-resolver` is 11–29x faster with ~18x lower heap growth at 500 files, confirming the hybrid architecture.
