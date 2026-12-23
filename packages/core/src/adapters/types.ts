import type {
  ParsedFileFragment,
  RawCall,
} from "../languages/ts-js/parser.js";
import type {
  BuiltInFileRole,
  Edge,
  EntryPointNode,
  UnresolvedReference,
} from "../schema.js";
import type { LinkableFileRecord } from "../symbol-linker.js";

/** Context passed to `FrameworkAdapter.detect` for two-layer (package + file/AST) detection. */
export interface FrameworkDetectionContext {
  repoRoot: string;
  fileRecords: ReadonlyMap<string, LinkableFileRecord>;
  /** Repo-relative workspace directories (POSIX paths, `""` for root) that contain a `package.json`. */
  workspaceDirs?: readonly string[];
}

/** Context passed to `FrameworkAdapter.classifyRole` for per-File architectural role classification. */
export interface FileRoleContext {
  relPath: string;
  fragment: ParsedFileFragment;
  /** Repo-relative workspace directory (POSIX path, `""` for root). */
  workspaceDir?: string;
}

/** Context passed to `FrameworkAdapter.emit` to register Entry Points, `handles` Edges, and Unresolved References. */
export interface FrameworkEmitContext {
  fileRecords: ReadonlyMap<string, LinkableFileRecord>;
  entryPointNodes: Map<string, EntryPointNode>;
  addEdge: (edge: Edge) => void;
  unresolved: UnresolvedReference[];
  /** Mark a `RawCall` as consumed by this adapter so `call-linker` skips emitting an unresolved call. */
  claimCall?: (relPath: string, call: RawCall) => void;
  /** Optional full repo file records for cross-workspace symbol resolution. */
  allFileRecords?: ReadonlyMap<string, LinkableFileRecord>;
  /** Repo-relative workspace directory (POSIX path, `""` for root). */
  workspaceDir?: string;
}

/**
 * Contract implemented by each framework adapter under `adapters/`.
 * Adapters consume normalized language facts from `ParsedFileFragment` rather than raw parser ASTs.
 */
export interface FrameworkAdapter {
  /** Canonical framework ID (e.g. `"express"`, `"next"`, `"fastify"`). */
  readonly id: string;
  /**
   * Two-layer per-workspace detection combining package/config presence with file-path or normalized AST-fact checks.
   * Skip empty workspaces (`ctx.fileRecords.size === 0`) to avoid false positives from hoisted root `package.json` deps;
   * allow signal-only fallback when no `package.json` declares the framework.
   */
  detect(ctx: FrameworkDetectionContext): boolean;
  /** Optional per-File role override returning a built-in or framework-specific role, or `undefined` to fall through. */
  classifyRole?(file: FileRoleContext): string | undefined;
  /** Emit Entry Points, ordered `handles` Edges, and framework-specific Unresolved References. */
  emit(ctx: FrameworkEmitContext): void;
}

/**
 * Resolve a File's role following precedence:
 * (1) user-configured role, (2) active `FrameworkAdapter.classifyRole(file)`, (3) generic `fallback`.
 */
export function resolveFileRole(
  file: FileRoleContext,
  userRole: string | undefined,
  adapters: readonly FrameworkAdapter[],
  fallback: (relPath: string) => BuiltInFileRole,
): string {
  if (userRole) {
    return userRole;
  }
  for (const adapter of adapters) {
    const role = adapter.classifyRole?.(file);
    if (role) {
      return role;
    }
  }
  return fallback(file.relPath);
}
