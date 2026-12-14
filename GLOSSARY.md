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

