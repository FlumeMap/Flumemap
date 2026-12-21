import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_ITEMS_PER_FILE,
  getModuleMapRelPath,
  MapRenderOptionsSchema,
  ModuleMapSchema,
  renderModuleMap,
  renderRootMap,
  RootMapSchema,
} from "./schema.js";

describe("@traceflow/core/schema map contract", () => {
  it("resolves collision-free nested relative paths for Modules and rejects unsafe paths", () => {
    expect(DEFAULT_MAX_ITEMS_PER_FILE).toBe(25);

    expect(getModuleMapRelPath("packages/api/auth")).toBe(
      "maps/packages/api/auth.md",
    );
    expect(getModuleMapRelPath("apps/web/auth/")).toBe(
      "maps/apps/web/auth.md",
    );
    expect(getModuleMapRelPath(".")).toBe("maps/_root.md");
    expect(getModuleMapRelPath("root")).toBe("maps/root.md");

    expect(() => getModuleMapRelPath("./packages/api/auth")).toThrow();
    expect(() => getModuleMapRelPath("/etc/passwd")).toThrow();
    expect(() => getModuleMapRelPath("../secret")).toThrow();
    expect(() => getModuleMapRelPath("packages\\api\\auth")).toThrow();
    expect(() => getModuleMapRelPath("")).toThrow();
  });

  it("validates RootMap, ModuleMap, and MapRenderOptions schemas", () => {
    expect(MapRenderOptionsSchema.parse({})).toEqual({
      maxItemsPerFile: 25,
    });
    expect(MapRenderOptionsSchema.safeParse({ maxItemsPerFile: 0 }).success).toBe(
      false,
    );

    const rootMap = RootMapSchema.parse({
      frameworks: ["express", "next"],
      modules: [
        {
          modulePath: "packages/api/auth",
          fileCount: 4,
          entryPointCount: 2,
          mainHub: "packages/api/auth/service.ts",
          cycleCount: 1,
        },
      ],
    });
    expect(rootMap.frameworks).toEqual(["express", "next"]);
    expect(rootMap.modules).toHaveLength(1);
    expect(
      RootMapSchema.safeParse({
        frameworks: [],
        modules: [],
      }).success,
    ).toBe(false);

    const moduleMap = ModuleMapSchema.parse({
      modulePath: "packages/api/auth",
      fileCount: 4,
      entryPoints: [{ id: "entry:http:POST /login", label: "POST /login" }],
      hubs: [
        {
          path: "packages/api/auth/service.ts",
          role: "service",
          edgeCount: 7,
        },
      ],
      cycles: ["service.ts -> repo.ts -> service.ts"],
    });
    expect(moduleMap.entryPoints).toHaveLength(1);
  });

  it("renders a deterministic root MAP.md with Module TOC lines, counts, hubs, cycles, and collision-free links", () => {
    const a = renderRootMap({
      frameworks: ["next", "fastify", "next"],
      modules: [
        {
          modulePath: "packages/api/auth",
          fileCount: 5,
          entryPointCount: 2,
          mainHub: "packages/api/auth/service.ts",
          cycleCount: 1,
        },
        {
          modulePath: "apps/web/auth",
          fileCount: 3,
          entryPointCount: 1,
        },
      ],
    });

    const b = renderRootMap({
      frameworks: ["fastify", "next"],
      modules: [
        {
          modulePath: "apps/web/auth",
          fileCount: 3,
          entryPointCount: 1,
        },
        {
          modulePath: "packages/api/auth",
          fileCount: 5,
          entryPointCount: 2,
          mainHub: "packages/api/auth/service.ts",
          cycleCount: 1,
        },
      ],
    });

    expect(a).toBe(b);
    expect(a).toContain("Frameworks: fastify, next");
    expect(a).toContain(
      "- [apps/web/auth](maps/apps/web/auth.md) — 3 files, 1 entry points",
    );
    expect(a).toContain(
      "- [packages/api/auth](maps/packages/api/auth.md) — 5 files, 2 entry points | hub: packages/api/auth/service.ts | cycles: 1",
    );
    expect(a).not.toContain("npx traceflow exec");
  });

  it("bounds renderRootMap to maxItemsPerFile (default 25) and emits a 1-line npx traceflow exec fallback", () => {
    const modules = Array.from({ length: 30 }, (_, index) => ({
      modulePath: `packages/mod-${String(index).padStart(2, "0")}`,
      fileCount: 1,
      entryPointCount: 0,
    }));

    const defaultRendered = renderRootMap({ modules });
    const defaultModuleLines = defaultRendered
      .split("\n")
      .filter((line) => line.startsWith("- ["));
    expect(defaultModuleLines).toHaveLength(25);
    const fallbackLine = defaultRendered
      .split("\n")
      .find((line) => line.includes("npx traceflow exec"));
    expect(fallbackLine).toBeDefined();
    expect(fallbackLine).toContain("25 of 30");

    const customRendered = renderRootMap({ modules }, { maxItemsPerFile: 3 });
    const customModuleLines = customRendered
      .split("\n")
      .filter((line) => line.startsWith("- ["));
    expect(customModuleLines).toHaveLength(3);
    expect(customRendered).toContain("3 of 30");
    expect(customRendered).toContain("npx traceflow exec");
  });

  it("renders a deterministic per-Module map with Entry Points, hubs, and cycles", () => {
    const a = renderModuleMap({
      modulePath: "packages/api/auth",
      fileCount: 4,
      entryPoints: [
        { id: "entry:http:POST /logout", label: "POST /logout" },
        { id: "entry:http:POST /login", label: "POST /login" },
      ],
      hubs: [
        {
          path: "packages/api/auth/repo.ts",
          role: "repository",
          edgeCount: 3,
        },
        {
          path: "packages/api/auth/service.ts",
          role: "service",
          edgeCount: 7,
        },
      ],
      cycles: ["service.ts -> repo.ts -> service.ts"],
    });

    const b = renderModuleMap({
      modulePath: "packages/api/auth",
      fileCount: 4,
      entryPoints: [
        { id: "entry:http:POST /login", label: "POST /login" },
        { id: "entry:http:POST /logout", label: "POST /logout" },
      ],
      hubs: [
        {
          path: "packages/api/auth/service.ts",
          role: "service",
          edgeCount: 7,
        },
        {
          path: "packages/api/auth/repo.ts",
          role: "repository",
          edgeCount: 3,
        },
      ],
      cycles: ["service.ts -> repo.ts -> service.ts"],
    });

    expect(a).toBe(b);
    expect(a).toContain("# Module: packages/api/auth");
    expect(a).toContain("- `entry:http:POST /login` — POST /login");
    expect(a).toContain(
      "- `packages/api/auth/service.ts` (service, 7 edges)",
    );
    expect(a).toContain("- service.ts -> repo.ts -> service.ts");
    expect(a).not.toContain("npx traceflow exec");
  });

  it("bounds renderModuleMap to maxItemsPerFile (default 25) across items and emits a 1-line fallback", () => {
    const entryPoints = Array.from({ length: 15 }, (_, index) => ({
      id: `entry:http:GET /r${String(index).padStart(2, "0")}`,
      label: `GET /r${String(index).padStart(2, "0")}`,
    }));
    const hubs = Array.from({ length: 15 }, (_, index) => ({
      path: `packages/api/auth/file-${String(index).padStart(2, "0")}.ts`,
      role: "service",
      edgeCount: 15 - index,
    }));

    const defaultRendered = renderModuleMap({
      modulePath: "packages/api/auth",
      fileCount: 15,
      entryPoints,
      hubs,
    });
    const defaultItemLines = defaultRendered
      .split("\n")
      .filter((line) => line.startsWith("- `"));
    expect(defaultItemLines).toHaveLength(25);
    const fallbackLine = defaultRendered
      .split("\n")
      .find((line) => line.includes("npx traceflow exec"));
    expect(fallbackLine).toBeDefined();
    expect(fallbackLine).toContain("25 of 30");

    const customRendered = renderModuleMap(
      {
        modulePath: "packages/api/auth",
        fileCount: 15,
        entryPoints,
        hubs,
      },
      { maxItemsPerFile: 4 },
    );
    const customItemLines = customRendered
      .split("\n")
      .filter((line) => line.startsWith("- `"));
    expect(customItemLines).toHaveLength(4);
    expect(customRendered).toContain("4 of 30");
    expect(customRendered).toContain("npx traceflow exec");
  });
});
