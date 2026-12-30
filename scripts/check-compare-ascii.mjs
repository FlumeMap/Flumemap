import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const CANONICAL_FILE = "packages/core/src/schema.ts";

const LOCAL_DEF_RE = /\bfunction\s+compareAscii\b/;
const INLINE_TERNARY_RE =
  /(\w+)\s*<\s*(\w+)\s*\?\s*-1\s*:\s*\1\s*>\s*\2\s*\?\s*1\s*:\s*0/;

function collectSourceFiles(dir, out = []) {
  if (!existsSync(dir)) {
    return out;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const packageDirs = readdirSync(join(ROOT, "packages"), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => join(ROOT, "packages", d.name, "src"));

const violations = [];
for (const srcDir of packageDirs) {
  for (const filePath of collectSourceFiles(srcDir)) {
    const rel = relative(ROOT, filePath).replaceAll("\\", "/");
    if (rel === CANONICAL_FILE) {
      continue;
    }
    const lines = readFileSync(filePath, "utf8").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (LOCAL_DEF_RE.test(line)) {
        violations.push(
          `${rel}:${i + 1}: duplicate compareAscii definition (import from "@flumemap/core/schema")`,
        );
      } else if (INLINE_TERNARY_RE.test(line)) {
        violations.push(
          `${rel}:${i + 1}: inline ASCII comparator (use compareAscii from "@flumemap/core/schema")`,
        );
      }
    }
  }
}

if (violations.length > 0) {
  console.error("compareAscii check failed:\n" + violations.join("\n"));
  process.exit(1);
}

console.log("compareAscii reuse check passed.");
