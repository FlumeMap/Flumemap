import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fromRoot = (relPath: string) =>
  fileURLToPath(new URL(relPath, import.meta.url));

// Derive aliases from packages/core/package.json so new subpaths never drift from Vitest.
const corePkg = JSON.parse(
  readFileSync(fromRoot("./packages/core/package.json"), "utf8"),
) as {
  name: string;
  exports?: Record<string, string | { import: string }>;
};

const coreAliases = Object.entries(corePkg.exports ?? {})
  .sort(([a], [b]) => (a === "." ? 1 : b === "." ? -1 : a.localeCompare(b)))
  .map(([subpath, target]) => {
    const importPath = typeof target === "string" ? target : target.import;
    const srcRel = importPath
      .replace(/^\.\/dist\//, "./packages/core/src/")
      .replace(/\.js$/, ".ts");
    const find =
      subpath === "." ? corePkg.name : `${corePkg.name}${subpath.slice(1)}`;
    return { find, replacement: fromRoot(srcRel) };
  });

export default defineConfig({
  resolve: {
    alias: coreAliases,
  },
  test: {
    globalSetup: ["./vitest.global-setup.ts"],
    include: ["packages/*/src/**/*.test.ts", "packages/*/src/**/*.test.tsx"],
  },
});
