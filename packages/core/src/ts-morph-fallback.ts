import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LinkableFileRecord } from "./express-linker.js";
import { normalizeSignatureText } from "./parser-metadata.js";
import type {
  Edge,
  FunctionNode,
  NodeId,
  UnresolvedReference,
} from "./schema.js";

function extractRelPathFromNodeId(nodeId: NodeId): string | null {
  if (nodeId.startsWith("file:")) {
    return nodeId.slice("file:".length);
  }
  if (nodeId.startsWith("fn:")) {
    const rest = nodeId.slice("fn:".length);
    const hashIdx = rest.indexOf("#");
    return hashIdx > 0 ? rest.slice(0, hashIdx) : null;
  }
  return null;
}

function matchFnIdInRecord(
  record: LinkableFileRecord,
  line: number,
): `fn:${string}` | null {
  let bestSymbol: string | null = null;
  let bestSpan = Number.POSITIVE_INFINITY;

  for (const fn of record.fnBySymbol.values()) {
    if (fn.startLine === line) {
      return `fn:${record.relPath}#${fn.symbol}`;
    }
    if (fn.startLine <= line && line <= fn.endLine) {
      const span = fn.endLine - fn.startLine;
      if (span < bestSpan) {
        bestSpan = span;
        bestSymbol = fn.symbol;
      }
    }
  }

  return bestSymbol ? `fn:${record.relPath}#${bestSymbol}` : null;
}

function extractTsMorphSignature(text: string, bodyStartOffset?: number): string | undefined {
  const header = bodyStartOffset !== undefined ? text.slice(0, bodyStartOffset) : text;
  return normalizeSignatureText(header, true);
}

/**
 * Resolve ambiguous `call` Unresolved References and enrich missing `FunctionNode`
 * metadata (`signature`, `jsdoc`) using a scoped `ts-morph` Project.
 */
export async function resolveAmbiguousCallsWithTsMorph(
  rootAbs: string,
  absToRel: ReadonlyMap<string, string>,
  fileRecords: ReadonlyMap<string, LinkableFileRecord>,
  unresolved: readonly UnresolvedReference[],
  addEdge: (edge: Edge) => void,
  functionNodes: FunctionNode[] = [],
): Promise<UnresolvedReference[]> {
  const callUnresolved = unresolved.filter((u) => u.kind === "call");
  const fnsNeedingMetadata = functionNodes.filter((fn) => !fn.signature);
  if (callUnresolved.length === 0 && fnsNeedingMetadata.length === 0) {
    return [...unresolved];
  }

  const ambiguousRelPaths = new Set<string>();
  for (const ref of callUnresolved) {
    const rel = extractRelPathFromNodeId(ref.from);
    if (rel && fileRecords.has(rel)) {
      ambiguousRelPaths.add(rel);
    }
  }
  for (const fn of fnsNeedingMetadata) {
    const rel = extractRelPathFromNodeId(fn.id);
    if (rel && fileRecords.has(rel)) {
      ambiguousRelPaths.add(rel);
    }
  }
  if (ambiguousRelPaths.size === 0) {
    return [...unresolved];
  }

  const scopedAbsPaths = new Set<string>();
  for (const rel of ambiguousRelPaths) {
    const record = fileRecords.get(rel);
    if (!record) {
      continue;
    }
    scopedAbsPaths.add(record.absPath);
    for (const dep of record.resolvedImportTargets.values()) {
      if (dep.targetRel) {
        const depRecord = fileRecords.get(dep.targetRel);
        if (depRecord) {
          scopedAbsPaths.add(depRecord.absPath);
        }
      }
    }
  }

  const { Node, Project, SyntaxKind } = await import("ts-morph");
  const tsConfigPath = join(rootAbs, "tsconfig.json");
  const project = new Project(
    existsSync(tsConfigPath)
      ? { tsConfigFilePath: tsConfigPath, skipAddingFilesFromTsConfig: true }
      : {
          skipAddingFilesFromTsConfig: true,
          compilerOptions: { allowJs: true },
        },
  );

  for (const absPath of scopedAbsPaths) {
    project.addSourceFileAtPath(absPath);
  }

  const checker = project.getTypeChecker();

  const resolveNodeToFnId = (
    node: import("ts-morph").Node,
  ): `fn:${string}` | null => {
    const rel = absToRel.get(resolve(node.getSourceFile().getFilePath()));
    const rec = rel ? fileRecords.get(rel) : undefined;
    return rec ? matchFnIdInRecord(rec, node.getStartLineNumber()) : null;
  };

  const resolveDeclToFnIds = (
    decl: import("ts-morph").Node,
  ): `fn:${string}`[] => {
    if (Node.isMethodSignature(decl)) {
      const iface = decl.getFirstAncestorByKind(SyntaxKind.InterfaceDeclaration);
      if (!iface) {
        return [];
      }
      const methodName = decl.getName();
      const results: `fn:${string}`[] = [];
      for (const sf of project.getSourceFiles()) {
        for (const cls of sf.getClasses()) {
          const implementsIface = cls.getImplements().some((impl) => {
            const sym =
              impl.getExpression().getSymbol() ??
              impl.getType().getSymbol();
            return sym?.getDeclarations().includes(iface) ?? false;
          });
          if (!implementsIface) {
            continue;
          }
          const method = cls.getMethod(methodName);
          if (method) {
            const fnId = resolveNodeToFnId(method);
            if (fnId) {
              results.push(fnId);
            }
          }
        }
      }
      return results;
    }

    const fnId = resolveNodeToFnId(decl);
    return fnId ? [fnId] : [];
  };

  const resolvedRefs = new Set<UnresolvedReference>();

  for (const ref of callUnresolved) {
    if (!ref.line) {
      continue;
    }
    const rel = extractRelPathFromNodeId(ref.from);
    const record = rel ? fileRecords.get(rel) : undefined;
    if (!record) {
      continue;
    }
    const sf = project.getSourceFile(record.absPath);
    if (!sf) {
      continue;
    }

    const callsOnLine = sf
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .filter((c) => c.getStartLineNumber() === ref.line);

    const callExpr =
      callsOnLine.find((c) => {
        const firstLine = c.getText().split(/\r?\n/, 1)[0]?.trim() ?? "";
        return firstLine === ref.codeSnippet;
      }) ?? (callsOnLine.length === 1 ? callsOnLine[0] : undefined);

    if (!callExpr) {
      continue;
    }

    const expr = callExpr.getExpression();
    const symbol = expr.getSymbol() ?? checker.getSymbolAtLocation(expr);
    if (!symbol) {
      continue;
    }

    const targetIds = new Set<`fn:${string}`>();
    for (const decl of symbol.getDeclarations()) {
      for (const fnId of resolveDeclToFnIds(decl)) {
        targetIds.add(fnId);
      }
    }

    if (targetIds.size > 0) {
      for (const to of targetIds) {
        addEdge({ kind: "calls", from: ref.from, to });
      }
      resolvedRefs.add(ref);
    }
  }

  for (const fnNode of fnsNeedingMetadata) {
    const rel = extractRelPathFromNodeId(fnNode.id);
    const record = rel ? fileRecords.get(rel) : undefined;
    const sf = record ? project.getSourceFile(record.absPath) : undefined;
    if (!sf || !fnNode.startLine) {
      continue;
    }

    const candidates = [
      ...sf.getDescendantsOfKind(SyntaxKind.FunctionDeclaration),
      ...sf.getDescendantsOfKind(SyntaxKind.MethodDeclaration),
      ...sf.getDescendantsOfKind(SyntaxKind.FunctionExpression),
      ...sf.getDescendantsOfKind(SyntaxKind.ArrowFunction),
    ];
    const matched = candidates.find(
      (c) => c.getStartLineNumber() === fnNode.startLine,
    );
    if (!matched) {
      continue;
    }

    if (!fnNode.signature) {
      const body = matched.getBody();
      const bodyOffset = body ? body.getStart() - matched.getStart() : undefined;
      const sig = extractTsMorphSignature(matched.getText(), bodyOffset);
      if (sig) {
        fnNode.signature = sig;
      }
    }

    if (!fnNode.jsdoc) {
      const jsdocTarget = Node.isJSDocable(matched)
        ? matched
        : matched.getFirstAncestorByKind(SyntaxKind.VariableStatement);
      if (jsdocTarget && Node.isJSDocable(jsdocTarget)) {
        const docs = jsdocTarget
          .getJsDocs()
          .map((d) => d.getInnerText().trim())
          .filter((d) => d.length > 0)
          .join("\n");
        if (docs.length > 0) {
          fnNode.jsdoc = docs;
        }
      }
    }
  }

  return unresolved.filter((ref) => !resolvedRefs.has(ref));
}
