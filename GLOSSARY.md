# FlumeMap

A local-first codebase intelligence tool that builds a deterministic code graph for both human visual exploration and AI agent navigation.

## Language

**Entry Point**:
A persisted trigger in the codebase where external execution or traffic enters, such as an HTTP route, page route, CLI command, or cron handler.
_Avoid_: Feature, trigger

**Flow**:
A derived subgraph of reachable steps traversed on demand from an Entry Point, rather than a separately stored list in the graph.
_Avoid_: Trace, pipeline

**Module**:
A logical folder or architectural boundary in a repository (such as `lib/ai/` or `packages/api/auth/`) that groups related Files.
_Avoid_: Package (when referring to a folder), directory

**File**:
A source file belonging to a Module, classified by a built-in or user-defined Role (such as `api_endpoint`, `component`, `service`, or custom `UI`).
_Avoid_: Module, script

**Function**:
A callable symbol defined inside a File that participates in step-by-step execution Flows.
_Avoid_: Method (as a separate graph concept)

**Node**:
A typed entity in the code graph—specifically a Module, File, Function, or Entry Point—that may reference a parent Node for containment.
_Avoid_: Vertex, box

**Edge**:
A directed dependency or execution relationship between two Nodes (`imports`, `calls`, or `handles`), excluding parent-child containment.
_Avoid_: Link, arrow

**Unresolved Reference**:
A recorded call site, import, or Entry Point route in a File or Function whose target cannot be deterministically linked to a Node, such as dynamic dispatch or a non-literal route path.
_Avoid_: Missing edge, silent drop, dead link

**Architecture Map**:
The Module-level overview of a codebase showing Modules, Module-to-Module Edges, File Role counts, Hubs, and resolution coverage before drilling into a specific Flow.
_Avoid_: System diagram, full graph

**Hub**:
A File or Function with high inbound or outbound Edge connectivity that acts as a central coordination point in the codebase.
_Avoid_: Hotspot, god file

**Blast Radius**:
The full set of upstream callers and downstream dependencies reachable from a given Node, representing what is affected by a change.
_Avoid_: Impact zone, ripple set

**Framework Adapter**:
A deterministic component that detects a specific application framework's routing or wiring conventions and translates them into Entry Points and Edges.
_Avoid_: Plugin, extractor

**Barrel File**:
An index File that re-exports symbols from other Files so consumers can import from a single Module boundary.
_Avoid_: Re-export hub, aggregator file

**Summary**:
A short, plain-English description of a File or Function that explains what it does, tracked for freshness against the current source code.
_Avoid_: Comment, JSDoc, docstring

**Focus**:
A persisted snapshot identifying one or more targeted Nodes—such as a single Function, a Flow, or a multi-Node selection—used to coordinate what the map highlights and what an agent inspects, with bounded history of prior snapshots.
_Avoid_: Bookmark, selection (when referring to the persisted snapshot)

## Release Versioning

Follows Semantic Versioning (`major.minor.patch`). Bump the `"version"` field in every published `package.json` (`packages/core/package.json` and `packages/cli/package.json`) in sync.

**0.0.1**:
Internal development placeholder before the first public release.
_When to edit_: Move off `0.0.1` once the package is built, tested, and ready for external users to install via `npx flumemap`.

**0.1.0**:
First working public pre-release. Users can install and run it, but CLI flags, output formats, and `@flumemap/core` APIs may still change between `0.x` releases.
_When to edit_: Bump the **patch** (`0.1.1`) for bug fixes and the **minor** (`0.2.0`) for new features or changes before stability is locked.

**1.0.0**:
First stable public release. Promises that CLI flags, config formats, and `@flumemap/core` public APIs will not break without bumping the **major** version (`2.0.0`).
_When to edit_: Bump to `1.0.0` once the CLI contract and core API are settled and ready for long-term team use. Afterward: **patch** (`1.0.1`) for bug fixes, **minor** (`1.1.0`) for backward-compatible features, **major** (`2.0.0`) for breaking changes.

