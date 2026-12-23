import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, posix, relative, sep } from "node:path";
import ignore, { type Ignore } from "ignore";
import { compareAscii, type BuiltInFileRole } from "./schema.js";

const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "out",
  ".next",
  ".git",
  ".flumemap",
]);

function toPosixPath(pathStr: string): string {
  return sep === "/" ? pathStr : pathStr.split(sep).join("/");
}

/** Group a repo-relative File path into its immediate-parent Module ID. */
export function resolveModuleId(relFilePath: string): `module:${string}` {
  const normalized = toPosixPath(relFilePath).replace(/^\.\//, "");
  const dir = posix.dirname(normalized);
  return dir === "." ? "module:." : `module:${dir}`;
}

/** Classify a File's architectural role using path/filename patterns and AST signals. */
export function classifyFileRole(
  relPath: string,
  hasRouteSignals = false,
): BuiltInFileRole {
  const normalized = toPosixPath(relPath);
  if (
    hasRouteSignals ||
    /(^|\/)(routes?|controllers?|endpoints?)\//i.test(normalized) ||
    // Restrict `api/` to framework-conventional directories so a top-level `api/` workspace folder does not mask real roles.
    /(^|\/)(pages|app|src)\/api\//i.test(normalized) ||
    /\.(route|routes|controller)\.(ts|tsx|js)$/i.test(normalized)
  ) {
    return "api_endpoint";
  }
  if (
    /(^|\/)pages?\//i.test(normalized) ||
    /(^|\/)page\.(tsx|ts|js)$/i.test(normalized)
  ) {
    return "page_route";
  }
  if (
    normalized.endsWith(".tsx") ||
    /(^|\/)components?\//i.test(normalized)
  ) {
    return "component";
  }
  if (
    /(^|\/)services?\//i.test(normalized) ||
    /\.service\.(ts|js)$/i.test(normalized)
  ) {
    return "service";
  }
  if (
    /(^|\/)(repositor(y|ies)|repos?)\//i.test(normalized) ||
    /\.(repository|repo)\.(ts|js)$/i.test(normalized)
  ) {
    return "repository";
  }
  if (
    /(^|\/)(models?|entities|schemas?)\//i.test(normalized) ||
    /\.(model|entity|schema)\.(ts|js)$/i.test(normalized)
  ) {
    return "model";
  }
  if (
    /(^|\/)(utils?|utilities|helpers?|lib)\//i.test(normalized) ||
    /\.(util|utils|helper)\.(ts|js)$/i.test(normalized)
  ) {
    return "utility";
  }
  if (
    /(^|\/)config\//i.test(normalized) ||
    /(^|\/|\.)config\.(ts|js)$/i.test(normalized)
  ) {
    return "config";
  }
  return "unknown";
}

export function isTestFile(relPath: string): boolean {
  return (
    /(^|\/)(__tests__|__fixtures__|__setup__|__mocks__|tests|test|e2e)\//i.test(
      relPath,
    ) || /\.(test|spec)(-[^./]+)?\.[^./]+$/i.test(relPath)
  );
}

interface IgnoreContext {
  baseRel: string;
  matcher: Ignore;
}

function isIgnoredByGitignore(
  relPath: string,
  isDir: boolean,
  contexts: readonly IgnoreContext[],
): boolean {
  for (let i = contexts.length - 1; i >= 0; i--) {
    const ctx = contexts[i];
    if (!ctx) {
      continue;
    }
    const subPath =
      ctx.baseRel === ""
        ? relPath
        : relPath.startsWith(`${ctx.baseRel}/`)
          ? relPath.slice(ctx.baseRel.length + 1)
          : null;
    if (!subPath) {
      continue;
    }
    const target = isDir ? `${subPath}/` : subPath;
    if (ctx.matcher.ignores(target)) {
      return true;
    }
  }
  return false;
}

/** Discover source files under `repoRoot`, respecting `.gitignore` and test-file exclusions. */
export function discoverSourceFiles(
  repoRoot: string,
  supportedExtensions: ReadonlySet<string>,
  includeTests: boolean,
): string[] {
  const results: string[] = [];

  function walk(dir: string, contexts: IgnoreContext[]): void {
    const gitignorePath = join(dir, ".gitignore");
    let nextContexts = contexts;
    if (existsSync(gitignorePath)) {
      const matcher = ignore().add(readFileSync(gitignorePath, "utf8"));
      const baseRel = toPosixPath(relative(repoRoot, dir));
      nextContexts = [...contexts, { baseRel, matcher }];
    }

    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      compareAscii(a.name, b.name),
    );

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) {
          continue;
        }
        const fullDir = join(dir, entry.name);
        const relDir = toPosixPath(relative(repoRoot, fullDir));
        if (isIgnoredByGitignore(relDir, true, nextContexts)) {
          continue;
        }
        walk(fullDir, nextContexts);
        continue;
      }

      if (
        !entry.isFile() ||
        entry.name.endsWith(".d.ts") ||
        entry.name.endsWith(".d.mts") ||
        entry.name.endsWith(".d.cts")
      ) {
        continue;
      }

      const ext = extname(entry.name);
      if (!supportedExtensions.has(ext)) {
        continue;
      }

      const fullFile = join(dir, entry.name);
      const relFile = toPosixPath(relative(repoRoot, fullFile));
      if (isIgnoredByGitignore(relFile, false, nextContexts)) {
        continue;
      }
      if (!includeTests && isTestFile(relFile)) {
        continue;
      }
      results.push(relFile);
    }
  }

  walk(repoRoot, []);
  return results.sort(compareAscii);
}
