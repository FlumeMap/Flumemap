import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, posix, relative, resolve, sep } from "node:path";
import ignore, { type Ignore } from "ignore";
import { ResolverFactory } from "oxc-resolver";
import { OxcLanguageParser, type LanguageParser } from "./parser.js";
import {
  compareAscii,
  parseGraph,
  SCHEMA_VERSION,
  type BuiltInFileRole,
  type Edge,
  type FileNode,
  type Graph,
  type ModuleNode,
  type NodeId,
  type UnresolvedReason,
  type UnresolvedReference,
} from "./schema.js";

export interface BuildGraphOptions {
  includeTests?: boolean;
  parsers?: LanguageParser[];
}

const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "out",
  ".next",
  ".git",
  ".traceflow",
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
  hasRouteSignals: boolean,
): BuiltInFileRole {
  const normalized = toPosixPath(relPath);
  if (
    hasRouteSignals ||
    /(^|\/)(routes?|controllers?|endpoints?|api)\//i.test(normalized) ||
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

function isTestFile(relPath: string): boolean {
  return (
    /(^|\/)__tests__\//.test(relPath) ||
    /\.(test|spec)\.[^./]+$/i.test(relPath)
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

function discoverSourceFiles(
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

      if (!entry.isFile() || entry.name.endsWith(".d.ts")) {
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

function classifyUnresolvedImportReason(
  specifier: string,
  resolvedPath: string | undefined,
  isBuiltin: boolean,
): UnresolvedReason {
  if (
    isBuiltin ||
    (resolvedPath && resolvedPath.includes(`${sep}node_modules${sep}`)) ||
    (!specifier.startsWith("./") &&
      !specifier.startsWith("../") &&
      !specifier.startsWith("/"))
  ) {
    if (
      !isBuiltin &&
      !resolvedPath &&
      (specifier.startsWith("@/") || specifier.startsWith("~/"))
    ) {
      return "unresolvable";
    }
    return "external";
  }
  return "unresolvable";
}

/** Build a validated v1 TraceFlow Graph for a repository (Modules, Files, imports). */
export async function buildGraph(
  repoRoot: string,
  options: BuildGraphOptions = {},
): Promise<Graph> {
  const rootAbs = resolve(repoRoot);
  const parsers = options.parsers ?? [new OxcLanguageParser()];
  const parserByExt = new Map<string, LanguageParser>();
  for (const parser of parsers) {
    for (const ext of parser.extensions) {
      parserByExt.set(ext, parser);
    }
  }

  const relFiles = discoverSourceFiles(
    rootAbs,
    new Set(parserByExt.keys()),
    options.includeTests ?? false,
  );

  const absToRel = new Map<string, string>();
  for (const rel of relFiles) {
    absToRel.set(resolve(rootAbs, rel), rel);
  }

  const resolver = new ResolverFactory({
    tsconfig: "auto",
    builtinModules: true,
    extensions: [...parserByExt.keys(), ".jsx", ".mjs", ".cjs", ".json"],
    extensionAlias: {
      ".js": [".ts", ".tsx", ".js"],
      ".jsx": [".tsx", ".jsx"],
      ".mjs": [".mts", ".mjs"],
      ".cjs": [".cts", ".cjs"],
    },
  });

  const moduleNodes = new Map<string, ModuleNode>();
  const fileNodes: FileNode[] = [];
  const edgeKeys = new Set<string>();
  const edges: Edge[] = [];
  const unresolved: UnresolvedReference[] = [];

  let totalImports = 0;
  let resolvedImports = 0;

  for (const relPath of relFiles) {
    const absPath = resolve(rootAbs, relPath);
    const source = readFileSync(absPath, "utf8");
    const hash = createHash("sha256").update(source).digest("hex");
    const parser = parserByExt.get(extname(relPath));
    if (!parser) {
      continue;
    }

    const fragment = parser.parseFile(absPath, source);
    const moduleId = resolveModuleId(relPath);
    if (!moduleNodes.has(moduleId)) {
      moduleNodes.set(moduleId, { id: moduleId, kind: "module" });
    }

    const fileId: NodeId = `file:${relPath}`;
    fileNodes.push({
      id: fileId,
      kind: "file",
      role: classifyFileRole(relPath, fragment.hasRouteSignals),
      parentId: moduleId,
      hash,
    });

    for (const imp of fragment.imports) {
      totalImports++;
      if (imp.isDynamic || imp.specifier === null) {
        unresolved.push({
          kind: "import",
          from: fileId,
          codeSnippet: imp.codeSnippet,
          reason: "dynamic",
          line: imp.line,
        });
        continue;
      }

      const res = resolver.resolveFileSync(absPath, imp.specifier);
      const targetRel = res.path ? absToRel.get(res.path) : undefined;
      if (targetRel) {
        resolvedImports++;
        const toId: NodeId = `file:${targetRel}`;
        const key = `${fileId}->${toId}`;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          edges.push({ kind: "imports", from: fileId, to: toId });
        }
      } else {
        unresolved.push({
          kind: "import",
          from: fileId,
          codeSnippet: imp.codeSnippet,
          reason: classifyUnresolvedImportReason(
            imp.specifier,
            res.path,
            Boolean(res.builtin),
          ),
          line: imp.line,
        });
      }
    }
  }

  const sortedModules = [...moduleNodes.values()].sort((a, b) =>
    compareAscii(a.id, b.id),
  );
  const sortedFiles = fileNodes.sort((a, b) => compareAscii(a.id, b.id));
  const sortedEdges = edges.sort(
    (a, b) => compareAscii(a.from, b.from) || compareAscii(a.to, b.to),
  );

  return parseGraph({
    metadata: {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      resolutionStats: {
        totalImports,
        resolvedImports,
      },
    },
    nodes: [...sortedModules, ...sortedFiles],
    edges: sortedEdges,
    unresolved,
  });
}
