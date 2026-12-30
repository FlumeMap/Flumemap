import { describe, expect, it } from "vitest";
import type { FileNode } from "@flumemap/core/schema";
import { buildLargePrototypeDataset } from "./__fixtures__/mock-data-large.js";
import { buildPrototypeDataset } from "./__fixtures__/mock-data.js";
import {
  applyFolderFolding,
  assignShortestUniqueLabels,
  buildFolderHierarchy,
  computeFoldedModuleHeight,
  computeMergedDirectHeaderHeight,
  foldModules,
  type ModuleEdgeSummary,
} from "./folder-folding.js";
import type { ModuleSummary } from "./types.js";

function makeFile(modulePath: string, name: string, role = "service"): FileNode {
  return {
    id: `file:${modulePath}/${name}`,
    kind: "file",
    role,
    parentId: `module:${modulePath}`,
  };
}

function makeModule(modulePath: string, fileNames: string[]): ModuleSummary {
  const files = fileNames.map((name) => makeFile(modulePath, name));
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

describe("folder-folding", () => {
  it("preserves all 6 modules on the mock dataset cleanly", () => {
    const dataset = buildPrototypeDataset();
    const result = foldModules(dataset.modules, dataset.moduleEdges);

    expect(result.modules).toHaveLength(6);
    expect(result.moduleEdges).toHaveLength(dataset.moduleEdges.length);
    for (const mod of dataset.modules) {
      expect(result.moduleIdMap[mod.node.id]).toBe(mod.node.id);
    }
  });

  it("merges < 2-file directories from deepest upward and recomputes moduleEdges", () => {
    const modules: ModuleSummary[] = [
      makeModule("src/routes", ["auth.ts", "checkout.ts"]),
      makeModule("src/services/auth/oauth", ["google.ts"]),
      makeModule("src/services/auth/local", ["password.ts"]),
      makeModule("src/services/billing", ["stripe.ts", "invoice.ts"]),
    ];
    const edges: ModuleEdgeSummary[] = [
      {
        fromModule: "module:src/routes",
        toModule: "module:src/services/auth/oauth",
        edgeCount: 2,
        kinds: ["calls"],
      },
      {
        fromModule: "module:src/routes",
        toModule: "module:src/services/auth/local",
        edgeCount: 1,
        kinds: ["imports"],
      },
      {
        fromModule: "module:src/services/auth/oauth",
        toModule: "module:src/services/auth/local",
        edgeCount: 1,
        kinds: ["calls"],
      },
      {
        fromModule: "module:src/services/auth/local",
        toModule: "module:src/services/billing",
        edgeCount: 3,
        kinds: ["calls"],
      },
    ];

    const result = foldModules(modules, edges);
    const ids = result.modules.map((m) => m.node.id);

    // oauth (1 file) and local (1 file) merge into src/services/auth (2 files) and stop there.
    expect(ids).toEqual([
      "module:src/routes",
      "module:src/services/auth",
      "module:src/services/billing",
    ]);

    const mergedAuth = result.modules.find((m) => m.node.id === "module:src/services/auth");
    expect(mergedAuth?.files).toHaveLength(2);
    expect(result.moduleIdMap["module:src/services/auth/oauth"]).toBe("module:src/services/auth");
    expect(result.moduleIdMap["module:src/services/auth/local"]).toBe("module:src/services/auth");

    // Self-edge oauth -> local is dropped; routes -> oauth & routes -> local aggregate to 3.
    expect(result.moduleEdges).toEqual([
      {
        fromModule: "module:src/routes",
        toModule: "module:src/services/auth",
        edgeCount: 3,
        kinds: ["calls", "imports"],
      },
      {
        fromModule: "module:src/services/auth",
        toModule: "module:src/services/billing",
        edgeCount: 3,
        kinds: ["calls"],
      },
    ]);
  });

  it("folds a 45-directory tree down to fewer than 30 nodes without losing files", () => {
    const modules: ModuleSummary[] = [];
    const edges: ModuleEdgeSummary[] = [];

    for (let i = 0; i < 45; i++) {
      const group = `g${Math.floor(i / 5)}`;
      const dirPath = `src/${group}/mod${String(i).padStart(2, "0")}`;
      modules.push(makeModule(dirPath, ["index.ts", "helper.ts"]));
      if (i > 0) {
        const prevGroup = `g${Math.floor((i - 1) / 5)}`;
        const prevPath = `src/${prevGroup}/mod${String(i - 1).padStart(2, "0")}`;
        edges.push({
          fromModule: `module:${prevPath}`,
          toModule: `module:${dirPath}`,
          edgeCount: 1,
          kinds: ["imports"],
        });
      }
    }

    const result = foldModules(modules, edges, 30);

    expect(result.modules.length).toBeLessThan(30);
    expect(result.modules.length).toBeGreaterThan(0);

    const totalFiles = result.modules.reduce((sum, m) => sum + m.files.length, 0);
    expect(totalFiles).toBe(90);

    const validIds = new Set(result.modules.map((m) => m.node.id));
    for (const orig of modules) {
      expect(validIds.has(result.moduleIdMap[orig.node.id])).toBe(true);
    }
    for (const edge of result.moduleEdges) {
      expect(validIds.has(edge.fromModule)).toBe(true);
      expect(validIds.has(edge.toModule)).toBe(true);
      expect(edge.fromModule).not.toBe(edge.toModule);
    }
  });

  it("uses uniform bottom padding on folded and merged cards regardless of inbound fan-in", () => {
    const lowFanIn = computeFoldedModuleHeight(4, 0, false);
    const mediumFanIn = computeFoldedModuleHeight(4, 4, false);
    const highFanIn = computeFoldedModuleHeight(4, 20, false);

    expect(mediumFanIn).toBe(lowFanIn);
    expect(highFanIn).toBe(lowFanIn);
    // Cards with >6 files reserve 24px for the "+N more files" row so it is never clipped.
    expect(computeFoldedModuleHeight(8, 0, false) - computeFoldedModuleHeight(6, 0, false)).toBe(24);
    // Merged direct-files headers keep the same ~12px bottom gap as regular folded cards.
    expect(computeMergedDirectHeaderHeight(5, false)).toBe(182);
    expect(computeMergedDirectHeaderHeight(8, false) - computeMergedDirectHeaderHeight(6, false)).toBe(24);

    // Expanded panel height is bounded in [220, 420].
    expect(computeFoldedModuleHeight(1, 5, true)).toBe(220);
    expect(computeFoldedModuleHeight(30, 5, true)).toBe(420);
  });

  it("folds the 36+ directory large prototype dataset down to < 30 nodes", () => {
    const dataset = buildLargePrototypeDataset();
    expect(dataset.modules.length).toBeGreaterThanOrEqual(36);

    const uiMod = dataset.modules.find((m) => m.node.id === "module:src/components/ui");
    expect(uiMod?.files).toHaveLength(22);

    const result = foldModules(dataset.modules, dataset.moduleEdges, 30);
    expect(result.modules.length).toBeLessThan(30);
    expect(result.modules.length).toBeGreaterThan(0);
    expect(result.modules.some((m) => m.node.id === "module:src/components/ui")).toBe(true);
  });

  it("applyFolderFolding registers synthesized folded modules in allNodesById and updates file.parentId", () => {
    const raw = buildLargePrototypeDataset();
    const folded = applyFolderFolding(raw);

    const mfaMod = folded.modules.find((m) => m.node.id === "module:src/features/auth/mfa");
    expect(mfaMod).toBeDefined();
    expect(folded.allNodesById["module:src/features/auth/mfa"]).toEqual(mfaMod?.node);
    expect(mfaMod?.files.length).toBeGreaterThan(0);

    for (const file of mfaMod?.files ?? []) {
      expect(file.parentId).toBe("module:src/features/auth/mfa");
      expect(folded.allNodesById[file.id]?.parentId).toBe("module:src/features/auth/mfa");
    }

    // Input dataset must remain unmutated.
    expect(raw.allNodesById["module:src/features/auth/mfa"]).toBeUndefined();
  });

  it("assignShortestUniqueLabels shortens unique trailing segments and keeps single-segment & root labels", () => {
    const modules = [
      makeModule(".", ["index.ts"]),
      makeModule("routes", ["health.ts"]),
      makeModule("src/routes/api", ["users.ts"]),
      makeModule("src/services/billing", ["stripe.ts"]),
    ];

    const labeled = assignShortestUniqueLabels(modules);
    expect(labeled.map((m) => m.label)).toEqual(["root", "routes", "api", "billing"]);
    // Input modules remain unmutated.
    expect(modules.map((m) => m.label)).toEqual([
      ".",
      "routes",
      "src/routes/api",
      "src/services/billing",
    ]);
  });

  it("assignShortestUniqueLabels disambiguates colliding last segments and deep multi-level collisions", () => {
    const colliding = [
      makeModule("src/client/utils", ["a.ts", "b.ts"]),
      makeModule("src/server/utils", ["c.ts", "d.ts"]),
      makeModule("a/b/c", ["e.ts", "f.ts"]),
      makeModule("x/b/c", ["g.ts", "h.ts"]),
    ];

    const labeled = assignShortestUniqueLabels(colliding);
    expect(labeled.map((m) => m.label)).toEqual([
      "client/utils",
      "server/utils",
      "a/b/c",
      "x/b/c",
    ]);

    const folded = foldModules(colliding, []);
    expect(folded.modules.map((m) => [m.node.id, m.label])).toEqual([
      ["module:a/b/c", "a/b/c"],
      ["module:src/client/utils", "client/utils"],
      ["module:src/server/utils", "server/utils"],
      ["module:x/b/c", "x/b/c"],
    ]);
  });

  describe("buildFolderHierarchy", () => {
    it("collapses single-child folder chains into one frame and omits repo root wrapper", () => {
      const modules: ModuleSummary[] = [
        makeModule("packages/core/src/security", ["crypto.ts", "jwt.ts"]),
        makeModule("packages/core/src/utils", ["path.ts", "format.ts"]),
        makeModule("apps/web/src", ["app.ts", "main.ts"]),
      ];

      const hierarchy = buildFolderHierarchy(modules, 3);

      // Root (.) is never emitted as a wrapper frame.
      expect(hierarchy.frames.some((f) => f.dirPath === ".")).toBe(false);

      // Single-child chain packages -> core -> src collapses into one frame.
      expect(hierarchy.frames).toEqual([
        {
          id: "frame:packages/core/src",
          dirPath: "packages/core/src",
          label: "packages/core/src",
          parentFrameId: null,
          depth: 1,
          collapsedChain: true,
          fileCount: 4,
          directFileCount: 0,
          groupCount: 2,
        },
      ]);

      // Leaf modules under the collapsed frame point to it with short relative labels.
      const security = hierarchy.modules.find((m) => m.node.id === "module:packages/core/src/security");
      const utils = hierarchy.modules.find((m) => m.node.id === "module:packages/core/src/utils");
      expect(hierarchy.moduleParentFrameId[security!.node.id]).toBe("frame:packages/core/src");
      expect(security?.label).toBe("security");
      expect(hierarchy.moduleParentFrameId[utils!.node.id]).toBe("frame:packages/core/src");
      expect(utils?.label).toBe("utils");

      // A single leaf module chain (apps/web/src) is not wrapped in a redundant frame.
      const web = hierarchy.modules.find((m) => m.node.id === "module:apps/web/src");
      expect(hierarchy.moduleParentFrameId[web!.node.id]).toBeNull();
      expect(web?.label).toBe("apps/web/src");
    });

    it("groups mixed-folder direct files into one merged-header leaf card with the folder name", () => {
      const modules: ModuleSummary[] = [
        makeModule("server", ["index.ts", "env.ts"]),
        makeModule("server/api", ["auth.ts", "guard.ts"]),
        makeModule("server/db", ["users.ts", "audit.ts", "session.ts"]),
      ];

      const hierarchy = buildFolderHierarchy(modules, 3);

      expect(hierarchy.frames).toEqual([
        {
          id: "frame:server",
          dirPath: "server",
          label: "server",
          parentFrameId: null,
          depth: 1,
          collapsedChain: false,
          fileCount: 7,
          directFileCount: 2,
          groupCount: 2,
        },
      ]);

      const directCard = hierarchy.modules.find((m) => m.node.id === "module:server");
      expect(directCard?.label).toBe("server");
      expect(directCard?.isDirectFilesGroup).toBe(true);
      expect(directCard?.files).toHaveLength(2);
      expect(hierarchy.moduleParentFrameId["module:server"]).toBe("frame:server");

      expect(hierarchy.moduleParentFrameId["module:server/api"]).toBe("frame:server");
      expect(hierarchy.modules.find((m) => m.node.id === "module:server/api")?.label).toBe("api");
      expect(hierarchy.moduleParentFrameId["module:server/db"]).toBe("frame:server");
      expect(hierarchy.modules.find((m) => m.node.id === "module:server/db")?.label).toBe("db");
    });

    it("keeps nested mixed-folder direct cards labeled with their relative folder name", () => {
      const modules: ModuleSummary[] = [
        makeModule("src/app", ["layout.tsx", "route.ts"]),
        makeModule("src/app/api", ["health.ts", "users.ts"]),
        makeModule("src/app/dashboard", ["page.tsx", "nav.tsx"]),
      ];

      const hierarchy = buildFolderHierarchy(modules, 3);
      const directCard = hierarchy.modules.find((m) => m.node.id === "module:src/app");
      expect(directCard?.label).toBe("src/app");
      expect(directCard?.isDirectFilesGroup).toBe(true);
      expect(hierarchy.moduleParentFrameId["module:src/app"]).toBe("frame:src/app");
    });

    it("caps frame nesting depth for Flat, 1, 3, and All", () => {
      const modules: ModuleSummary[] = [
        makeModule("a/b/c/d1", ["f1.ts", "f2.ts"]),
        makeModule("a/b/c/d2", ["f3.ts", "f4.ts"]),
        makeModule("a/b/x1", ["f5.ts", "f6.ts"]),
        makeModule("a/y1", ["f7.ts", "f8.ts"]),
        makeModule("z", ["f9.ts", "f10.ts"]),
      ];

      // Flat: zero frames, all modules at root.
      const flat = buildFolderHierarchy(modules, "flat");
      expect(flat.frames).toEqual([]);
      expect(flat.modules.every((m) => flat.moduleParentFrameId[m.node.id] === null)).toBe(true);

      // Depth 1: only top-level frame `a`.
      const d1 = buildFolderHierarchy(modules, 1);
      expect(d1.frames.map((f) => [f.dirPath, f.depth, f.parentFrameId])).toEqual([
        ["a", 1, null],
      ]);
      expect(d1.moduleParentFrameId["module:a/b/c/d1"]).toBe("frame:a");
      expect(d1.modules.find((m) => m.node.id === "module:a/b/c/d1")?.label).toBe("b/c/d1");
      expect(d1.moduleParentFrameId["module:z"]).toBeNull();

      // Depth 3: frames `a` (1), `a/b` (2), `a/b/c` (3).
      const d3 = buildFolderHierarchy(modules, 3);
      expect(d3.frames.map((f) => [f.dirPath, f.depth, f.parentFrameId])).toEqual([
        ["a", 1, null],
        ["a/b", 2, "frame:a"],
        ["a/b/c", 3, "frame:a/b"],
      ]);
      expect(d3.moduleParentFrameId["module:a/b/c/d1"]).toBe("frame:a/b/c");
      expect(d3.modules.find((m) => m.node.id === "module:a/b/c/d1")?.label).toBe("d1");
      expect(d3.moduleParentFrameId["module:a/b/x1"]).toBe("frame:a/b");
      expect(d3.moduleParentFrameId["module:a/y1"]).toBe("frame:a");
      expect(d3.moduleParentFrameId["module:z"]).toBeNull();

      // All: matches full nesting depth for this 3-level tree.
      const all = buildFolderHierarchy(modules, "all");
      expect(all.frames).toEqual(d3.frames);
    });
  });
});
