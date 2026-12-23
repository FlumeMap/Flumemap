import type { FrameworkAdapter } from "./adapters/types.js";
import type { RawCall } from "./languages/ts-js/parser.js";
import {
  compareAscii,
  extractRelPathFromNodeId,
  type Edge,
  type EntryPointNode,
  type UnresolvedReference,
} from "./schema.js";
import type { LinkableFileRecord } from "./symbol-linker.js";

const PREFIXED_ENTRY_KINDS = ["entry:http:", "entry:page:"] as const;

/** Return the owning repo-relative workspace directory (longest match, or `""` for root) for `relPath`. */
export function resolveWorkspaceForPath(
  relPath: string,
  workspaceDirs: readonly string[],
): string {
  let best = "";
  for (const dir of workspaceDirs) {
    if (!dir) {
      continue;
    }
    if (
      (relPath === dir || relPath.startsWith(`${dir}/`)) &&
      dir.length > best.length
    ) {
      best = dir;
    }
  }
  return best;
}

export interface WorkspaceDetectionResult {
  workspaceDirs: string[];
  activeByWorkspace: Map<string, FrameworkAdapter[]>;
  detectedFrameworks: string[];
  recordsByWorkspace: Map<string, Map<string, LinkableFileRecord>>;
}

/** Run two-layer `FrameworkAdapter.detect` per workspace with only that workspace's `fileRecords`. */
export function detectAdaptersByWorkspace(
  repoRoot: string,
  rawWorkspaceDirs: readonly string[],
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  adapters: readonly FrameworkAdapter[],
): WorkspaceDetectionResult {
  const workspaceDirs =
    rawWorkspaceDirs.length > 0 ? [...rawWorkspaceDirs] : [""];
  const recordsByWorkspace = new Map<string, Map<string, LinkableFileRecord>>();
  for (const wsDir of workspaceDirs) {
    recordsByWorkspace.set(wsDir, new Map());
  }
  for (const [relPath, record] of fileRecords) {
    const wsDir = resolveWorkspaceForPath(relPath, workspaceDirs);
    let bucket = recordsByWorkspace.get(wsDir);
    if (!bucket) {
      bucket = new Map();
      recordsByWorkspace.set(wsDir, bucket);
    }
    bucket.set(relPath, record);
  }

  const activeByWorkspace = new Map<string, FrameworkAdapter[]>();
  const frameworkIds = new Set<string>();

  for (const wsDir of workspaceDirs) {
    const wsRecords = recordsByWorkspace.get(wsDir) ?? new Map();
    const wsActive: FrameworkAdapter[] = [];
    for (const adapter of adapters) {
      if (
        adapter.detect({
          repoRoot,
          fileRecords: wsRecords,
          workspaceDirs: [wsDir],
        })
      ) {
        wsActive.push(adapter);
        frameworkIds.add(adapter.id);
      }
    }
    activeByWorkspace.set(wsDir, wsActive);
  }

  return {
    workspaceDirs,
    activeByWorkspace,
    detectedFrameworks: [...frameworkIds].sort(compareAscii),
    recordsByWorkspace,
  };
}

function prefixEntryPointId(id: string, wsDir: string): string {
  for (const kindPrefix of PREFIXED_ENTRY_KINDS) {
    if (id.startsWith(kindPrefix)) {
      const target = id.slice(kindPrefix.length);
      const wsLabel = wsDir || ".";
      return `${kindPrefix}${wsLabel}:${target}`;
    }
  }
  return id;
}

/**
 * Emit Entry Points per workspace so identical routes in different workspaces never collide,
 * then prefix `entry:http:` and `entry:page:` IDs with `<workspaceRel>:` only when more than
 * one workspace defines Entry Points. `entry:action:` is never double-prefixed.
 */
export function emitWorkspaceEntryPoints(
  detection: WorkspaceDetectionResult,
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  entryPointNodes: Map<string, EntryPointNode>,
  addEdge: (edge: Edge) => void,
  unresolved: UnresolvedReference[],
  claimCall: (relPath: string, call: RawCall) => void,
): void {
  const { workspaceDirs, activeByWorkspace, recordsByWorkspace } = detection;
  const wsEmissions: Array<{
    entries: Array<{ node: EntryPointNode; owningWs: string }>;
    edges: Edge[];
  }> = [];
  const workspacesWithEntries = new Set<string>();

  for (const wsDir of workspaceDirs) {
    const wsActive = activeByWorkspace.get(wsDir) ?? [];
    if (wsActive.length === 0) {
      continue;
    }
    const nodes = new Map<string, EntryPointNode>();
    const edges: Edge[] = [];
    const wsRecords = recordsByWorkspace.get(wsDir) ?? new Map();
    for (const adapter of wsActive) {
      adapter.emit({
        fileRecords: wsRecords,
        allFileRecords: fileRecords,
        entryPointNodes: nodes,
        addEdge: (edge) => edges.push(edge),
        unresolved,
        claimCall,
        workspaceDir: wsDir,
      });
    }
    const entries: Array<{ node: EntryPointNode; owningWs: string }> = [];
    for (const node of nodes.values()) {
      const relPath = node.parentId
        ? extractRelPathFromNodeId(node.parentId)
        : null;
      const owningWs = relPath
        ? resolveWorkspaceForPath(relPath, workspaceDirs)
        : wsDir;
      workspacesWithEntries.add(owningWs);
      entries.push({ node, owningWs });
    }
    wsEmissions.push({ entries, edges });
  }

  const shouldPrefix = workspacesWithEntries.size > 1;
  for (const { entries, edges } of wsEmissions) {
    const idMap = new Map<string, string>();
    for (const { node, owningWs } of entries) {
      const nextId = shouldPrefix
        ? prefixEntryPointId(node.id, owningWs)
        : node.id;
      idMap.set(node.id, nextId);
      if (!entryPointNodes.has(nextId)) {
        entryPointNodes.set(nextId, { ...node, id: nextId });
      }
    }
    for (const edge of edges) {
      const from = idMap.get(edge.from) ?? edge.from;
      const to = idMap.get(edge.to) ?? edge.to;
      addEdge({ ...edge, from, to });
    }
  }
}
