import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type PackageManager = "pnpm" | "yarn" | "bun" | "npm";

const LOCKFILE_MAP: ReadonlyArray<readonly [string, PackageManager]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

function parsePackageManagerField(raw: unknown): PackageManager | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim().split("@")[0]?.toLowerCase();
  if (name === "pnpm" || name === "yarn" || name === "bun" || name === "npm") {
    return name;
  }
  return null;
}

/** Detect the package manager configured for `rootDir`, or `null` when no `package.json` exists. */
export function detectPackageManager(rootDir: string): PackageManager | null {
  const pkgPath = join(rootDir, "package.json");
  if (!existsSync(pkgPath)) return null;

  try {
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      "packageManager" in parsed
    ) {
      const fromField = parsePackageManagerField(
        (parsed as { packageManager?: unknown }).packageManager,
      );
      if (fromField) return fromField;
    }
  } catch {
    // Malformed package.json falls through to lockfile detection.
  }

  for (const [lockfile, pm] of LOCKFILE_MAP) {
    if (existsSync(join(rootDir, lockfile))) return pm;
  }

  return "npm";
}

/** Return a warning message when `package.json` exists at `rootDir` without `node_modules`. */
export function detectMissingNodeModulesWarning(
  rootDir: string,
): string | null {
  const pm = detectPackageManager(rootDir);
  if (!pm) return null;
  if (existsSync(join(rootDir, "node_modules"))) return null;
  return `node_modules not found — resolution may be incomplete. Run "${pm} install" and re-scan.`;
}
