import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { compareAscii } from "../../schema.js";

const SKIPPED_SCAN_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "out",
  ".next",
  ".git",
  ".traceflow",
]);

const SOURCE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
] as const;

const OUTPUT_TO_SRC_RE = /^\.?\/?(?:dist|build|out)\/(.+)$/;

const EXPORT_CONDITIONS = ["import", "default", "require", "types"] as const;

interface WorkspaceManifest {
  name: string;
  main?: string;
  module?: string;
  exports?: unknown;
}

interface WorkspacePackage {
  name: string;
  dir: string;
  manifest: WorkspaceManifest;
}

export interface WorkspaceResolver {
  /** Repo-relative POSIX paths (or `""` for root) of directories containing a `package.json`. */
  readonly workspaceDirs: readonly string[];
  /**
   * Resolve a bare import specifier targeting a sibling workspace package
   * to a discovered repo-relative source File path, or `undefined` if unmatched.
   */
  resolveImport(
    specifier: string,
    absToRel: ReadonlyMap<string, string>,
  ): string | undefined;
}

function splitPackageSpecifier(
  specifier: string,
): { pkgName: string; subpath: string } | undefined {
  if (
    !specifier ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#") ||
    specifier.startsWith("node:")
  ) {
    return undefined;
  }
  if (specifier.startsWith("@")) {
    const firstSlash = specifier.indexOf("/");
    if (firstSlash === -1) {
      return undefined;
    }
    const secondSlash = specifier.indexOf("/", firstSlash + 1);
    if (secondSlash === -1) {
      return { pkgName: specifier, subpath: "" };
    }
    return {
      pkgName: specifier.slice(0, secondSlash),
      subpath: specifier.slice(secondSlash + 1),
    };
  }
  const slashIdx = specifier.indexOf("/");
  if (slashIdx === -1) {
    return { pkgName: specifier, subpath: "" };
  }
  return {
    pkgName: specifier.slice(0, slashIdx),
    subpath: specifier.slice(slashIdx + 1),
  };
}

function readWorkspaceManifest(pkgPath: string): WorkspaceManifest | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) {
      return undefined;
    }
    const record = parsed as Record<string, unknown>;
    if (typeof record.name !== "string" || record.name.length === 0) {
      return undefined;
    }
    return {
      name: record.name,
      main: typeof record.main === "string" ? record.main : undefined,
      module: typeof record.module === "string" ? record.module : undefined,
      exports: record.exports,
    };
  } catch {
    return undefined;
  }
}

function discoverWorkspacePackages(
  rootAbs: string,
): Map<string, WorkspacePackage> {
  const packages = new Map<string, WorkspacePackage>();

  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => compareAscii(a.name, b.name));

    if (dir !== rootAbs) {
      const pkgPath = join(dir, "package.json");
      if (existsSync(pkgPath)) {
        const manifest = readWorkspaceManifest(pkgPath);
        if (manifest && !packages.has(manifest.name)) {
          packages.set(manifest.name, { name: manifest.name, dir, manifest });
        }
      }
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (SKIPPED_SCAN_DIRS.has(entry.name)) {
        continue;
      }
      walk(join(dir, entry.name));
    }
  };

  walk(rootAbs);
  return packages;
}

function unwrapExportTarget(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  for (const condition of EXPORT_CONDITIONS) {
    if (condition in record) {
      const resolved = unwrapExportTarget(record[condition]);
      if (resolved) {
        return resolved;
      }
    }
  }
  return undefined;
}

function extractExportTarget(
  exportsField: unknown,
  exportKey: string,
): string | undefined {
  if (typeof exportsField === "string") {
    return exportKey === "." ? exportsField : undefined;
  }
  if (
    typeof exportsField !== "object" ||
    exportsField === null ||
    Array.isArray(exportsField)
  ) {
    return undefined;
  }
  const record = exportsField as Record<string, unknown>;
  if (exportKey in record) {
    return unwrapExportTarget(record[exportKey]);
  }
  if (exportKey === ".") {
    return unwrapExportTarget(record);
  }
  for (const [pattern, target] of Object.entries(record)) {
    const starIdx = pattern.indexOf("*");
    if (starIdx === -1) {
      continue;
    }
    const prefix = pattern.slice(0, starIdx);
    const suffix = pattern.slice(starIdx + 1);
    if (exportKey.startsWith(prefix) && exportKey.endsWith(suffix)) {
      const matched = exportKey.slice(
        prefix.length,
        suffix.length > 0 ? exportKey.length - suffix.length : exportKey.length,
      );
      const unwrapped = unwrapExportTarget(target);
      if (unwrapped && unwrapped.includes("*")) {
        return unwrapped.replace("*", matched);
      }
    }
  }
  return undefined;
}

function matchSourceCandidate(
  pkgDir: string,
  relCandidate: string,
  absToRel: ReadonlyMap<string, string>,
): string | undefined {
  const baseAbs = resolve(pkgDir, relCandidate);
  const direct = absToRel.get(baseAbs);
  if (direct) {
    return direct;
  }

  // Try swapping JS / declaration output extensions back to TypeScript source extensions.
  const withoutDts = baseAbs.replace(/\.d\.(ts|mts|cts)$/, "");
  const ext = extname(baseAbs);
  const stem = withoutDts !== baseAbs ? withoutDts : ext ? baseAbs.slice(0, -ext.length) : baseAbs;

  if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs" || withoutDts !== baseAbs) {
    for (const srcExt of SOURCE_EXTENSIONS) {
      const hit = absToRel.get(`${stem}${srcExt}`);
      if (hit) {
        return hit;
      }
    }
  }

  for (const srcExt of SOURCE_EXTENSIONS) {
    const hit = absToRel.get(`${baseAbs}${srcExt}`);
    if (hit) {
      return hit;
    }
  }

  for (const srcExt of SOURCE_EXTENSIONS) {
    const hit = absToRel.get(join(baseAbs, `index${srcExt}`));
    if (hit) {
      return hit;
    }
  }

  return undefined;
}

function resolveWithDistFallback(
  pkgDir: string,
  relTarget: string,
  absToRel: ReadonlyMap<string, string>,
): string | undefined {
  const direct = matchSourceCandidate(pkgDir, relTarget, absToRel);
  if (direct) {
    return direct;
  }
  const outputMatch = OUTPUT_TO_SRC_RE.exec(relTarget);
  if (outputMatch && outputMatch[1]) {
    // Try `src/<rest>` first for standard layouts, then `<rest>` for packages without a `src/` folder.
    return (
      matchSourceCandidate(pkgDir, `src/${outputMatch[1]}`, absToRel) ??
      matchSourceCandidate(pkgDir, outputMatch[1], absToRel)
    );
  }
  return undefined;
}

/**
 * Scan workspace `package.json` manifests inside `rootAbs` (skipping `node_modules`/`.git`
 * and build output directories) and create a resolver that maps internal package and subpath
 * imports to discovered source Files, falling back from `dist/` to `src/` and package root.
 */
export function createWorkspaceResolver(rootAbs: string): WorkspaceResolver {
  const packages = discoverWorkspacePackages(rootAbs);
  const workspaceDirs = [
    ...(existsSync(join(rootAbs, "package.json")) ? [""] : []),
    ...[...packages.values()]
      .map((pkg) => pkg.dir.slice(rootAbs.length + 1).replace(/\\/g, "/"))
      .sort(compareAscii),
  ];

  return {
    workspaceDirs,
    resolveImport(
      specifier: string,
      absToRel: ReadonlyMap<string, string>,
    ): string | undefined {
      const parsed = splitPackageSpecifier(specifier);
      if (!parsed) {
        return undefined;
      }
      const pkg = packages.get(parsed.pkgName);
      if (!pkg) {
        return undefined;
      }

      const { manifest, dir } = pkg;
      const exportKey = parsed.subpath ? `./${parsed.subpath}` : ".";

      const exportTarget = extractExportTarget(manifest.exports, exportKey);
      if (exportTarget) {
        const hit = resolveWithDistFallback(dir, exportTarget, absToRel);
        if (hit) {
          return hit;
        }
      }

      if (!parsed.subpath) {
        for (const field of [manifest.module, manifest.main]) {
          if (field) {
            const hit = resolveWithDistFallback(dir, field, absToRel);
            if (hit) {
              return hit;
            }
          }
        }
        return (
          matchSourceCandidate(dir, "src/index", absToRel) ??
          matchSourceCandidate(dir, "index", absToRel)
        );
      }

      const strippedSubpath = OUTPUT_TO_SRC_RE.exec(parsed.subpath)?.[1];
      if (strippedSubpath) {
        const hit = matchSourceCandidate(dir, `src/${strippedSubpath}`, absToRel);
        if (hit) {
          return hit;
        }
      }

      return (
        matchSourceCandidate(dir, `src/${parsed.subpath}`, absToRel) ??
        matchSourceCandidate(dir, parsed.subpath, absToRel)
      );
    },
  };
}
