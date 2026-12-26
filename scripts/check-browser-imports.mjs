import { builtinModules } from "node:module";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = process.cwd();
const BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((mod) => (mod.startsWith("node:") ? mod : `node:${mod}`)),
]);

const corePkg = JSON.parse(
  readFileSync(join(ROOT, "packages/core/package.json"), "utf8"),
);
const coreSubpathTargets = Object.entries(corePkg.exports ?? {})
  .filter(([key]) => key !== ".")
  .map(([, value]) => {
    const importPath = typeof value === "string" ? value : value.import;
    const rel = importPath.replace(/^\.\/dist\//, "packages/core/src/").replace(/\.js$/, ".ts");
    return join(ROOT, rel);
  });

const TARGETS = [...coreSubpathTargets, join(ROOT, "packages/ui/src")];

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

function resolveRelativeTs(fromFile, spec) {
  if (!spec.startsWith("./") && !spec.startsWith("../")) {
    return null;
  }
  const base = resolve(dirname(fromFile), spec).replace(/\.js$/, "");
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

const violations = [];
const visited = new Set();
const queue = [];

for (const target of TARGETS) {
  queue.push(...collectTsFiles(target));
}

while (queue.length > 0) {
  const filePath = queue.pop();
  if (visited.has(filePath)) {
    continue;
  }
  visited.add(filePath);

  const source = readFileSync(filePath, "utf8");
  for (const spec of extractSpecifiers(source)) {
    if (spec.startsWith("node:") || BUILTINS.has(spec)) {
      violations.push(`${relative(ROOT, filePath)}: forbidden Node import "${spec}"`);
      continue;
    }
    const localTarget = resolveRelativeTs(filePath, spec);
    if (localTarget && !visited.has(localTarget)) {
      queue.push(localTarget);
    }
  }
}

if (violations.length > 0) {
  console.error("Browser-safe import check failed:\n" + violations.join("\n"));
  process.exit(1);
}

console.log("Browser-safe import check passed.");
