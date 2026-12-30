import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const TARGET_DIR = join(ROOT, "packages/ui/src/detail-panel");
// Only semantic health/review status badges in primitives.tsx may use emerald in detail-panel.
const ALLOWED_FILES = new Set(["packages/ui/src/detail-panel/primitives.tsx"]);
const EMERALD_RE = /\bemerald-\d{2,3}\b/;

const violations = [];
if (existsSync(TARGET_DIR)) {
  for (const entry of readdirSync(TARGET_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(ts|tsx)$/.test(entry.name) || /\.test\./.test(entry.name)) {
      continue;
    }
    const full = join(TARGET_DIR, entry.name);
    const rel = relative(ROOT, full).replaceAll("\\", "/");
    if (ALLOWED_FILES.has(rel)) continue;
    const lines = readFileSync(full, "utf8").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (EMERALD_RE.test(lines[i])) {
        violations.push(
          `${rel}:${i + 1}: emerald color reserved for semantic healthy/reviewed states (CODING_STANDARDS.md)`,
        );
      }
    }
  }
}

if (violations.length > 0) {
  console.error("Detail-panel color check failed:\n" + violations.join("\n"));
  process.exit(1);
}

console.log("Detail-panel color check passed.");
