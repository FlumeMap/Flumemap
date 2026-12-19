import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
// Tooling/CLI binaries invoked via package scripts or config rather than JS/TS imports.
const ALLOWED_TOOLING = new Set(["typescript", "vitest", "@types/node"]);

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
    } else if (/\.(ts|tsx|js|mjs|cjs|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function getDeclaredDeps(pkgJsonPath) {
  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  return [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ];
}

function checkPackage(pkgDir) {
  const pkgJsonPath = join(pkgDir, "package.json");
  if (!existsSync(pkgJsonPath)) {
    return [];
  }
  const deps = getDeclaredDeps(pkgJsonPath).filter(
    (d) => !ALLOWED_TOOLING.has(d) && !d.startsWith("@types/") && !d.startsWith("@traceflow/"),
  );
  if (deps.length === 0) {
    return [];
  }

  const viteConfig = join(pkgDir, "vite.config.ts");
  const files = [
    ...collectSourceFiles(join(pkgDir, "src")),
    ...(existsSync(viteConfig) ? [viteConfig] : []),
    ...(pkgDir === ROOT ? collectSourceFiles(join(ROOT, "scripts")) : []),
  ];
  const combinedSource = files.map((f) => readFileSync(f, "utf8")).join("\n");

  const unused = [];
  for (const dep of deps) {
    const escaped = dep.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const importRe = new RegExp(`["']${escaped}(?:/[^"']*)?["']`);
    if (!importRe.test(combinedSource)) {
      const label = pkgDir === ROOT ? "package.json" : relative(ROOT, pkgJsonPath);
      unused.push(`${label}: unused dependency "${dep}"`);
    }
  }
  return unused;
}

const packageDirs = [
  ROOT,
  ...readdirSync(join(ROOT, "packages"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => join(ROOT, "packages", d.name)),
];

const violations = packageDirs.flatMap(checkPackage);
if (violations.length > 0) {
  console.error("Unused dependency check failed:\n" + violations.join("\n"));
  process.exit(1);
}

console.log("Unused dependency check passed.");
