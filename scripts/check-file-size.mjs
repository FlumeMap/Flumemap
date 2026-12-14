import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const MAX_LINES = 550;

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
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)
    ) {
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
    const lineCount = readFileSync(filePath, "utf8").split("\n").length;
    if (lineCount > MAX_LINES) {
      violations.push(
        `${relative(ROOT, filePath)}: ${lineCount} lines (max ${MAX_LINES})`,
      );
    }
  }
}

if (violations.length > 0) {
  console.error("File size check failed:\n" + violations.join("\n"));
  process.exit(1);
}

console.log(`File size check passed (max ${MAX_LINES} lines).`);
