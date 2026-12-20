import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, sep } from "node:path";
import type { UnresolvedReason } from "./schema.js";

const UNPARSED_ASSET_EXTENSIONS = new Set([
  // Single-file components
  ".vue",
  ".svelte",
  ".astro",
  // Stylesheets
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".styl",
  ".pcss",
  // Data / config / text
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".csv",
  ".graphql",
  ".gql",
  ".sql",
  ".md",
  ".mdx",
  ".txt",
  ".wasm",
  // Images / media / fonts
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".ico",
  ".bmp",
  ".tiff",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".mp4",
  ".webm",
  ".mp3",
  ".wav",
  ".ogg",
  ".pdf",
]);

function stripQueryAndHash(specifier: string): string {
  const qIdx = specifier.indexOf("?");
  const hIdx = specifier.indexOf("#");
  let end = specifier.length;
  if (qIdx !== -1 && qIdx < end) {
    end = qIdx;
  }
  if (hIdx !== -1 && hIdx < end) {
    end = hIdx;
  }
  return specifier.slice(0, end);
}

/** Return true when `specifier` targets a known non-JS/TS asset or SFC extension with no registered parser. */
export function isUnparsedAssetSpecifier(
  specifier: string,
  parsedExtensions: ReadonlyMap<string, unknown>,
): boolean {
  const clean = stripQueryAndHash(specifier);
  const ext = extname(clean).toLowerCase();
  return (
    ext.length > 0 &&
    !parsedExtensions.has(ext) &&
    UNPARSED_ASSET_EXTENSIONS.has(ext)
  );
}

function toTypesPackageName(pkgName: string): string {
  if (pkgName.startsWith("@")) {
    return `@types/${pkgName.slice(1).replace("/", "__")}`;
  }
  return `@types/${pkgName}`;
}

const DEP_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

function extractPackageName(specifier: string): string {
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    return parts.length >= 2 && parts[1] ? `${parts[0]}/${parts[1]}` : specifier;
  }
  const slashIdx = specifier.indexOf("/");
  return slashIdx === -1 ? specifier : specifier.slice(0, slashIdx);
}

function matchesTsconfigPathAlias(
  specifier: string,
  patterns: readonly string[],
): boolean {
  for (const pattern of patterns) {
    const starIdx = pattern.indexOf("*");
    if (starIdx === -1) {
      if (specifier === pattern) {
        return true;
      }
      continue;
    }
    const prefix = pattern.slice(0, starIdx);
    const suffix = pattern.slice(starIdx + 1);
    if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
      return true;
    }
  }
  return false;
}

function isWorkspaceSpec(spec: string): boolean {
  return spec.startsWith("workspace:");
}

/**
 * Create a cached classifier for unresolved import specifiers that checks
 * `package.json` dependency fields and `tsconfig.json` path aliases up to `rootAbs`.
 */
export function createImportReasonClassifier(rootAbs: string) {
  const pkgDepsCache = new Map<string, Map<string, string> | null>();
  const tsconfigPathsCache = new Map<string, string[]>();

  const readPkgDeps = (dir: string): Map<string, string> | null => {
    const cached = pkgDepsCache.get(dir);
    if (cached !== undefined) {
      return cached;
    }
    const pkgPath = join(dir, "package.json");
    if (!existsSync(pkgPath)) {
      pkgDepsCache.set(dir, null);
      return null;
    }
    try {
      const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null) {
        pkgDepsCache.set(dir, null);
        return null;
      }
      const record = parsed as Record<string, unknown>;
      const deps = new Map<string, string>();
      for (const field of DEP_FIELDS) {
        const section = record[field];
        if (typeof section === "object" && section !== null) {
          for (const [key, value] of Object.entries(section)) {
            if (!deps.has(key) || isWorkspaceSpec(String(value))) {
              deps.set(key, typeof value === "string" ? value : "");
            }
          }
        }
      }
      pkgDepsCache.set(dir, deps);
      return deps;
    } catch {
      pkgDepsCache.set(dir, null);
      return null;
    }
  };

  const readTsconfigPaths = (dir: string): string[] => {
    const cached = tsconfigPathsCache.get(dir);
    if (cached !== undefined) {
      return cached;
    }
    const tsconfigPath = join(dir, "tsconfig.json");
    if (!existsSync(tsconfigPath)) {
      tsconfigPathsCache.set(dir, []);
      return [];
    }
    try {
      const raw = readFileSync(tsconfigPath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== "object" || parsed === null) {
        tsconfigPathsCache.set(dir, []);
        return [];
      }
      const compilerOptions = (parsed as { compilerOptions?: unknown })
        .compilerOptions;
      if (typeof compilerOptions !== "object" || compilerOptions === null) {
        tsconfigPathsCache.set(dir, []);
        return [];
      }
      const paths = (compilerOptions as { paths?: unknown }).paths;
      if (typeof paths !== "object" || paths === null) {
        tsconfigPathsCache.set(dir, []);
        return [];
      }
      const keys = Object.keys(paths);
      tsconfigPathsCache.set(dir, keys);
      return keys;
    } catch {
      tsconfigPathsCache.set(dir, []);
      return [];
    }
  };

  return (
    importingAbsPath: string,
    specifier: string,
    resolvedPath: string | undefined,
    isBuiltin: boolean,
    isTypeOnly = false,
  ): UnresolvedReason => {
    if (
      isBuiltin ||
      (resolvedPath && resolvedPath.includes(`${sep}node_modules${sep}`))
    ) {
      return "external";
    }
    if (
      specifier.startsWith("./") ||
      specifier.startsWith("../") ||
      specifier.startsWith("/") ||
      specifier.startsWith("@/") ||
      specifier.startsWith("~/")
    ) {
      return "unresolvable";
    }

    const pkgName = extractPackageName(specifier);
    const typesPkgName = isTypeOnly ? toTypesPackageName(pkgName) : undefined;
    let foundAnyPkg = false;
    let declaredInPkg = false;
    let declaredAsWorkspace = false;
    let hasNodeModulesTypes = false;
    let dir = dirname(importingAbsPath);

    while (true) {
      const tsconfigPatterns = readTsconfigPaths(dir);
      if (matchesTsconfigPathAlias(specifier, tsconfigPatterns)) {
        return "unresolvable";
      }
      const deps = readPkgDeps(dir);
      if (deps !== null) {
        foundAnyPkg = true;
        const spec = deps.get(pkgName);
        if (spec !== undefined) {
          declaredInPkg = true;
          if (isWorkspaceSpec(spec)) {
            declaredAsWorkspace = true;
          }
        }
        if (typesPkgName) {
          const typesSpec = deps.get(typesPkgName);
          if (typesSpec !== undefined && !isWorkspaceSpec(typesSpec)) {
            declaredInPkg = true;
          }
        }
      }
      if (typesPkgName && !hasNodeModulesTypes) {
        if (
          existsSync(join(dir, "node_modules", pkgName)) ||
          existsSync(join(dir, "node_modules", typesPkgName))
        ) {
          hasNodeModulesTypes = true;
        }
      }
      if (dir === rootAbs) {
        break;
      }
      const parent = dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }

    // Fall back to external for standalone script folders without any package.json.
    if (!foundAnyPkg) {
      return "external";
    }
    if (declaredAsWorkspace) {
      return "unresolvable";
    }
    return declaredInPkg || hasNodeModulesTypes ? "external" : "unresolvable";
  };
}
