import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const uiIndexHtml = fileURLToPath(new URL("./packages/ui/dist/index.html", import.meta.url));

/** Ensure the built UI bundle exists in fresh worktrees so CLI server tests do not return 503. */
export default function setup(): void {
  if (!existsSync(uiIndexHtml)) {
    execSync("pnpm --filter @traceflow/ui build:app", { stdio: "inherit" });
  }
}
