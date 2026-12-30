import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type Edge, type FileNode, type Graph, type UnresolvedReference } from "@flumemap/core/schema";
import { layoutArchitectureMap, layoutEntryPointFlow } from "./flow-layout.js";
import type { ModuleSummary, PrototypeDataset } from "./types.js";

function buildDataset(
  nodes: Graph["nodes"],
  edges: Edge[],
  unresolved: UnresolvedReference[] = [],
): PrototypeDataset {
  const graph: Graph = {
    metadata: {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: "2026-12-23T14:00:00.000Z",
      frameworks: ["express"],
      resolutionStats: { totalImports: edges.length, resolvedImports: edges.length },
    },
    nodes,
    edges,
    unresolved,
  };

  const allNodesById: PrototypeDataset["allNodesById"] = {};
  for (const node of nodes) {
    allNodesById[node.id] = node;
  }

  return {
    repoName: "test-repo",
    graph,
    modules: [],
    moduleEdges: [],
    functionMeta: {},
    issues: [],
    entryPoints: [],
    allNodesById,
  };
}

describe("layoutEntryPointFlow", () => {
  it("sets isFlowEdge: true on returned flow edges", async () => {
    const dataset = buildDataset(
      [
        { id: "ep:get-users", kind: "entry_point", label: "GET /users" },
        { id: "file:src/a.ts", kind: "file", role: "api_endpoint" },
        { id: "fn:src/a.ts#handle", kind: "function", parentId: "file:src/a.ts" },
      ],
      [{ kind: "handles", from: "ep:get-users", to: "fn:src/a.ts#handle" }],
    );

    const res = await layoutEntryPointFlow({
      dataset,
      entryPointId: "ep:get-users",
      viewMode: "code",
      depthCap: 5,
    });

    expect(res.edges).toHaveLength(1);
    expect((res.edges[0].data as { isFlowEdge?: boolean; isCycle?: boolean }).isFlowEdge).toBe(true);
    expect((res.edges[0].data as { isFlowEdge?: boolean; isCycle?: boolean }).isCycle).toBe(false);
  });

  it("produces zero cycle edges for a diamond DAG", async () => {
    const dataset = buildDataset(
      [
        { id: "ep:root", kind: "entry_point", label: "GET /diamond" },
        { id: "file:src/a.ts", kind: "file", role: "service" },
        { id: "file:src/b.ts", kind: "file", role: "service" },
        { id: "file:src/c.ts", kind: "file", role: "utility" },
        { id: "fn:src/a.ts#a", kind: "function", parentId: "file:src/a.ts" },
        { id: "fn:src/b.ts#b", kind: "function", parentId: "file:src/b.ts" },
        { id: "fn:src/c.ts#c", kind: "function", parentId: "file:src/c.ts" },
      ],
      [
        { kind: "handles", from: "ep:root", to: "fn:src/a.ts#a" },
        { kind: "handles", from: "ep:root", to: "fn:src/b.ts#b" },
        { kind: "calls", from: "fn:src/a.ts#a", to: "fn:src/c.ts#c" },
        { kind: "calls", from: "fn:src/b.ts#b", to: "fn:src/c.ts#c" },
      ],
    );

    const res = await layoutEntryPointFlow({
      dataset,
      entryPointId: "ep:root",
      viewMode: "code",
      depthCap: 5,
    });

    expect(res.edges).toHaveLength(4);
    expect(res.cycleEdgeIds.size).toBe(0);
    expect(res.edges.every((e) => (e.data as { isCycle?: boolean }).isCycle === false)).toBe(true);
  });

  it("marks only the true back-edge as isCycle in a cycle A -> B -> A", async () => {
    const dataset = buildDataset(
      [
        { id: "ep:loop", kind: "entry_point", label: "GET /loop" },
        { id: "file:src/a.ts", kind: "file", role: "service" },
        { id: "file:src/b.ts", kind: "file", role: "service" },
        { id: "fn:src/a.ts#a", kind: "function", parentId: "file:src/a.ts" },
        { id: "fn:src/b.ts#b", kind: "function", parentId: "file:src/b.ts" },
      ],
      [
        { kind: "handles", from: "ep:loop", to: "fn:src/a.ts#a" },
        { kind: "calls", from: "fn:src/a.ts#a", to: "fn:src/b.ts#b" },
        { kind: "calls", from: "fn:src/b.ts#b", to: "fn:src/a.ts#a" },
      ],
    );

    const res = await layoutEntryPointFlow({
      dataset,
      entryPointId: "ep:loop",
      viewMode: "code",
      depthCap: 5,
    });

    const cycleEdges = res.edges.filter((e) => (e.data as { isCycle?: boolean }).isCycle);
    expect(cycleEdges).toHaveLength(1);
    expect(cycleEdges[0].source).toBe("file:src/b.ts");
    expect(cycleEdges[0].target).toBe("file:src/a.ts");
    expect(res.cycleEdgeIds).toEqual(new Set([cycleEdges[0].id]));
  });

  it("counts only unresolvable references in flow function unresolvedCount", async () => {
    const dataset = buildDataset(
      [
        { id: "ep:req", kind: "entry_point", label: "GET /req" },
        { id: "file:src/a.ts", kind: "file", role: "api_endpoint" },
        { id: "fn:src/a.ts#handle", kind: "function", parentId: "file:src/a.ts" },
      ],
      [{ kind: "handles", from: "ep:req", to: "fn:src/a.ts#handle" }],
      [
        {
          from: "fn:src/a.ts#handle",
          codeSnippet: "lodash.merge()",
          kind: "call",
          reason: "external",
          line: 3,
        },
        {
          from: "fn:src/a.ts#handle",
          codeSnippet: "handlers[key]()",
          kind: "call",
          reason: "dynamic",
          line: 4,
        },
        {
          from: "fn:src/a.ts#handle",
          codeSnippet: "missingHelper()",
          kind: "call",
          reason: "unresolvable",
          line: 5,
        },
      ],
    );

    const res = await layoutEntryPointFlow({
      dataset,
      entryPointId: "ep:req",
      viewMode: "code",
      depthCap: 5,
    });

    const fileNode = res.nodes.find((n) => n.id === "file:src/a.ts");
    const functions = (fileNode?.data as { functions?: Array<{ unresolvedCount: number }> })?.functions ?? [];
    expect(functions).toHaveLength(1);
    expect(functions[0].unresolvedCount).toBe(1);
  });
});

function makeModule(modulePath: string, fileNames: string[]): ModuleSummary {
  const files: FileNode[] = fileNames.map((name) => ({
    id: `file:${modulePath}/${name}`,
    kind: "file",
    role: "service",
    parentId: `module:${modulePath}`,
  }));
  return {
    node: { id: `module:${modulePath}`, kind: "module" },
    label: modulePath,
    description: "",
    files,
    entryPoints: [],
    roleCounts: { service: files.length },
    hubs: [],
    unresolvedCount: 0,
    cycleCount: 0,
  };
}

describe("layoutArchitectureMap compound folder frames", () => {
  function buildArchDataset(): PrototypeDataset {
    const modules = [
      makeModule("server", ["index.ts", "env.ts"]),
      makeModule("server/api", ["auth.ts", "guard.ts"]),
      makeModule("server/db", ["users.ts", "audit.ts"]),
      makeModule("packages/core/src/security", ["crypto.ts", "jwt.ts"]),
      makeModule("packages/core/src/utils", ["path.ts", "format.ts"]),
    ];
    const allNodesById: PrototypeDataset["allNodesById"] = {};
    const nodes: Graph["nodes"] = [];
    for (const mod of modules) {
      nodes.push(mod.node);
      allNodesById[mod.node.id] = mod.node;
      for (const file of mod.files) {
        nodes.push(file);
        allNodesById[file.id] = file;
      }
    }
    const edges: Edge[] = [
      { kind: "imports", from: "file:server/api/auth.ts", to: "file:packages/core/src/security/jwt.ts" },
      { kind: "imports", from: "file:server/api/auth.ts", to: "file:server/db/users.ts" },
    ];
    return {
      repoName: "flumemap",
      graph: {
        metadata: {
          schemaVersion: SCHEMA_VERSION,
          generatedAt: "2026-12-30T00:00:00.000Z",
          frameworks: ["express"],
          resolutionStats: { totalImports: edges.length, resolvedImports: edges.length },
        },
        nodes,
        edges,
      },
      modules,
      moduleEdges: [
        {
          fromModule: "module:server/api",
          toModule: "module:packages/core/src/security",
          edgeCount: 1,
          kinds: ["imports"],
        },
        {
          fromModule: "module:server/api",
          toModule: "module:server/db",
          edgeCount: 1,
          kinds: ["imports"],
        },
      ],
      functionMeta: {},
      issues: [],
      entryPoints: [],
      allNodesById,
    };
  }

  it("emits flat module nodes with no frames when folderNestingDepth is 'flat'", async () => {
    const res = await layoutArchitectureMap({
      dataset: buildArchDataset(),
      expandedModuleId: null,
      folderNestingDepth: "flat",
    });

    expect(res.nodes.filter((n) => n.type === "folderFrameNode")).toEqual([]);
    expect(res.nodes.every((n) => n.parentId === undefined)).toBe(true);
    expect(res.nodes).toHaveLength(5);
  });

  it("emits compound folderFrameNodes before children with parentId and merged-header direct files card", async () => {
    const res = await layoutArchitectureMap({
      dataset: buildArchDataset(),
      expandedModuleId: null,
      folderNestingDepth: 3,
    });

    const frames = res.nodes.filter((n) => n.type === "folderFrameNode");
    expect(frames.map((f) => f.id)).toEqual(["frame:packages/core/src", "frame:server"]);

    const indexById = new Map(res.nodes.map((n, i) => [n.id, i]));
    for (const node of res.nodes) {
      if (node.parentId) {
        expect(indexById.get(node.parentId)!).toBeLessThan(indexById.get(node.id)!);
      }
    }

    const directCard = res.nodes.find((n) => n.id === "module:server");
    const serverFrame = res.nodes.find((n) => n.id === "frame:server");
    expect(directCard?.parentId).toBe("frame:server");
    expect(directCard?.position).toEqual({ x: 0, y: 0 });
    expect(directCard?.draggable).toBe(false);
    expect(directCard?.style?.width).toBe(serverFrame?.style?.width);
    expect(Number(serverFrame?.style?.width)).toBeGreaterThanOrEqual(288);

    const directHeight = Number(directCard?.style?.height);
    const siblings = res.nodes.filter(
      (n) => n.parentId === "frame:server" && n.id !== "module:server",
    );
    expect(siblings.length).toBeGreaterThan(0);
    for (const sib of siblings) {
      expect(sib.position.y).toBeGreaterThanOrEqual(directHeight);
      expect(sib.position.y + Number(sib.style?.height)).toBeLessThanOrEqual(
        Number(serverFrame?.style?.height),
      );
    }

    const directMod = (directCard?.data as { module: ModuleSummary }).module;
    expect(directMod.label).toBe("server");
    expect(directMod.isDirectFilesGroup).toBe(true);
    expect(directMod.files).toHaveLength(2);
  });

  it("expands ancestor frames bottom-up when a nested mixed folder grows by directHeight", async () => {
    const modules = [
      makeModule("src/app", ["layout.tsx", "route.ts", "sitemap.ts"]),
      makeModule("src/app/locale", ["page.tsx", "loading.tsx"]),
      makeModule("src/components", ["header.tsx", "footer.tsx"]),
    ];
    const allNodesById: PrototypeDataset["allNodesById"] = {};
    const nodes: Graph["nodes"] = [];
    for (const mod of modules) {
      nodes.push(mod.node);
      allNodesById[mod.node.id] = mod.node;
      for (const file of mod.files) {
        nodes.push(file);
        allNodesById[file.id] = file;
      }
    }
    const dataset: PrototypeDataset = {
      repoName: "next-boilerplate",
      graph: {
        metadata: {
          schemaVersion: SCHEMA_VERSION,
          generatedAt: "2026-12-30T00:00:00.000Z",
          frameworks: ["nextjs"],
          resolutionStats: { totalImports: 1, resolvedImports: 1 },
        },
        nodes,
        edges: [
          { kind: "imports", from: "file:src/app/layout.tsx", to: "file:src/components/header.tsx" },
        ],
      },
      modules,
      moduleEdges: [
        {
          fromModule: "module:src/app",
          toModule: "module:src/components",
          edgeCount: 1,
          kinds: ["imports"],
        },
      ],
      functionMeta: {},
      issues: [],
      entryPoints: [],
      allNodesById,
    };

    const res = await layoutArchitectureMap({
      dataset,
      expandedModuleId: null,
      folderNestingDepth: 3,
    });

    const srcFrame = res.nodes.find((n) => n.id === "frame:src")!;
    const appFrame = res.nodes.find((n) => n.id === "frame:src/app")!;
    const directCard = res.nodes.find((n) => n.id === "module:src/app")!;
    const localeCard = res.nodes.find((n) => n.id === "module:src/app/locale")!;

    expect(directCard.position).toEqual({ x: 0, y: 0 });
    expect(directCard.draggable).toBe(false);
    expect(directCard.style?.width).toBe(appFrame.style?.width);
    expect(localeCard.position.y).toBeGreaterThanOrEqual(Number(directCard.style?.height));
    expect(localeCard.position.y + Number(localeCard.style?.height)).toBeLessThanOrEqual(
      Number(appFrame.style?.height),
    );
    expect(appFrame.position.y + Number(appFrame.style?.height)).toBeLessThanOrEqual(
      Number(srcFrame.style?.height),
    );
    expect(appFrame.position.x + Number(appFrame.style?.width)).toBeLessThanOrEqual(
      Number(srcFrame.style?.width),
    );
  });
});
