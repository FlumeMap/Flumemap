import { builtinModules } from "node:module";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((mod) => (mod.startsWith("node:") ? mod : `node:${mod}`)),
]);

const TARGETS = [
  join(ROOT, "packages/core/src/schema.ts"),
  join(ROOT, "packages/ui/src"),
];

// Regex + comment stripping instead of ts.preProcessFile, which TypeScript 7 (tsgo) does not expose.
const IMPORT_RE =
  /(?:^|\s)(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["']([^"']+)["']|(?:^|\s)import\s*\(\s*["']([^"']+)["']\s*\)|(?:^|\s)require\s*\(\s*["']([^"']+)["']\s*\)/gm;

function collectTsFiles(entry) {
  const stat = statSync(entry);
  if (stat.isFile()) {
    return entry.endsWith(".ts") || entry.endsWith(".tsx") ? [entry] : [];
  }
  const files = [];
  for (const name of readdirSync(entry)) {
    files.push(...collectTsFiles(join(entry, name)));
  }
  return files;
}

function extractSpecifiers(source) {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  const specifiers = [];
  for (const match of withoutComments.matchAll(IMPORT_RE)) {
    const spec = match[1] ?? match[2] ?? match[3];
    if (spec) {
      specifiers.push(spec);
    }
  }
  return specifiers;
}

const violations = [];

for (const target of TARGETS) {
  for (const filePath of collectTsFiles(target)) {
    const source = readFileSync(filePath, "utf8");
    for (const spec of extractSpecifiers(source)) {
      if (spec.startsWith("node:") || BUILTINS.has(spec)) {
        violations.push(`${relative(ROOT, filePath)}: forbidden Node import "${spec}"`);
      }
    }
  }
}

if (violations.length > 0) {
  console.error("Browser-safe import check failed:\n" + violations.join("\n"));
  process.exit(1);
}

console.log("Browser-safe import check passed.");
