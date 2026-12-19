# TraceFlow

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

