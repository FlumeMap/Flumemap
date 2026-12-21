import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const CORE_SRC_DIR = join(ROOT, "packages/core/src");
const ADAPTERS_DIR = join(CORE_SRC_DIR, "adapters");
const ALLOWED_TOP_LEVEL_FILES = new Set(["types.ts", "shared.ts"]);
const FORBIDDEN_PACKAGES = new Set(["oxc-parser", "oxc-resolver"]);

// Same regex + comment stripping as check-browser-imports.mjs (TypeScript 7 lacks ts.preProcessFile).
const IMPORT_RE =
  /(?:^|\s)(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["']([^"']+)["']|(?:^|\s)import\s*\(\s*["']([^"']+)["']\s*\)|(?:^|\s)require\s*\(\s*["']([^"']+)["']\s*\)/gm;

function collectTsFiles(dir, out = []) {
  if (!existsSync(dir)) {
    return out;
  }
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      collectTsFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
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

for (const name of existsSync(ADAPTERS_DIR) ? readdirSync(ADAPTERS_DIR) : []) {
  const full = join(ADAPTERS_DIR, name);
  if (
    !statSync(full).isDirectory() &&
    /\.(ts|tsx)$/.test(name) &&
    !ALLOWED_TOP_LEVEL_FILES.has(name) &&
    !/\.(test|spec)\.(ts|tsx)$/.test(name)
  ) {
    violations.push(
      `${relative(ROOT, full)}: framework adapters must live in packages/core/src/adapters/<framework>/index.ts`,
    );
  }
}

for (const name of existsSync(CORE_SRC_DIR) ? readdirSync(CORE_SRC_DIR) : []) {
  const full = join(CORE_SRC_DIR, name);
  if (!statSync(full).isDirectory() && /-adapter\.(test|spec)\.(ts|tsx)$/.test(name)) {
    violations.push(
      `${relative(ROOT, full)}: colocate adapter tests under packages/core/src/adapters/<framework>/`,
    );
  }
}

for (const filePath of collectTsFiles(ADAPTERS_DIR)) {
  const source = readFileSync(filePath, "utf8");
  for (const spec of extractSpecifiers(source)) {
    const pkg = spec.startsWith("@")
      ? spec.split("/", 2).join("/")
      : spec.split("/", 1)[0];
    if (FORBIDDEN_PACKAGES.has(pkg)) {
      violations.push(
        `${relative(ROOT, filePath)}: forbidden parser/resolver import "${spec}" (adapters must consume normalized ParsedFileFragment facts per ADR-0004)`,
      );
    }
  }
}

if (violations.length > 0) {
  console.error("Adapter boundary import check failed:\n" + violations.join("\n"));
  process.exit(1);
}

console.log("Adapter boundary import check passed.");
