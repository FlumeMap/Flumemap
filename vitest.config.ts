import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fromRoot = (relPath: string) =>
  fileURLToPath(new URL(relPath, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@flumemap/core/schema": fromRoot("./packages/core/src/schema.ts"),
      "@flumemap/core/summary": fromRoot("./packages/core/src/summary.ts"),
      "@flumemap/core/graph-math": fromRoot("./packages/core/src/graph-math.ts"),
      "@flumemap/core": fromRoot("./packages/core/src/index.ts"),
    },
  },
  test: {
    globalSetup: ["./vitest.global-setup.ts"],
    include: ["packages/*/src/**/*.test.ts", "packages/*/src/**/*.test.tsx"],
  },
});
