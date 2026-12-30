import { ts } from "ts-morph";
import {
  compareAscii,
  type ScopeBindings,
  type ScopeImportBinding,
} from "../../schema.js";

/** Pre-parsed single-file AST and module-level bindings for fast repeated slice lookups. */
export interface ParsedScopeFile {
  sourceFile: ts.SourceFile;
  lineCount: number;
  lineStarts: readonly number[];
  sourceLength: number;
  importMap: ReadonlyMap<string, string>;
  moduleVars: ReadonlySet<string>;
}

const IGNORED_GLOBAL_NAMES = new Set(["arguments", "undefined"]);

function scriptKindForPath(filePath: string): ts.ScriptKind {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (
    lower.endsWith(".js") ||
    lower.endsWith(".mjs") ||
    lower.endsWith(".cjs")
  ) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function collectBindingNames(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
    return;
  }
  for (const el of name.elements) {
    if (ts.isBindingElement(el)) {
      collectBindingNames(el.name, out);
    }
  }
}

function collectStatementDeclarations(
  statements: readonly ts.Statement[],
  out: Set<string>,
): void {
  for (const stmt of statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingNames(decl.name, out);
      }
    } else if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt)) &&
      stmt.name
    ) {
      out.add(stmt.name.text);
    }
  }
}

function collectModuleScope(sourceFile: ts.SourceFile): {
  importMap: Map<string, string>;
  moduleVars: Set<string>;
} {
  const importMap = new Map<string, string>();
  const moduleVars = new Set<string>();

  for (const stmt of sourceFile.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const clause = stmt.importClause;
      if (!clause || clause.isTypeOnly) continue;
      const specifier = stmt.moduleSpecifier.text;
      if (clause.name) {
        importMap.set(clause.name.text, specifier);
      }
      const bindings = clause.namedBindings;
      if (!bindings) continue;
      if (ts.isNamespaceImport(bindings)) {
        importMap.set(bindings.name.text, specifier);
      } else {
        for (const el of bindings.elements) {
          if (!el.isTypeOnly) {
            importMap.set(el.name.text, specifier);
          }
        }
      }
      continue;
    }

    collectStatementDeclarations([stmt], moduleVars);
  }

  return { importMap, moduleVars };
}

function isNonReferenceIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return false;

  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return true;
  }
  if (ts.isPropertyAssignment(parent) && parent.name === node) {
    return true;
  }
  if (
    ts.isShorthandPropertyAssignment(parent) &&
    parent.objectAssignmentInitializer === node
  ) {
    return false;
  }
  if (
    ts.isBindingElement(parent) &&
    (parent.name === node || parent.propertyName === node)
  ) {
    return true;
  }
  if (
    ts.isVariableDeclaration(parent) ||
    ts.isParameter(parent) ||
    ts.isFunctionDeclaration(parent) ||
    ts.isFunctionExpression(parent) ||
    ts.isClassDeclaration(parent) ||
    ts.isClassExpression(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent) ||
    ts.isEnumDeclaration(parent) ||
    ts.isEnumMember(parent) ||
    ts.isLabeledStatement(parent) ||
    ts.isBreakStatement(parent) ||
    ts.isContinueStatement(parent) ||
    ts.isMetaProperty(parent) ||
    ts.isImportClause(parent) ||
    ts.isImportSpecifier(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isJsxAttribute(parent)
  ) {
    if ("name" in parent && parent.name === node) return true;
    if ("label" in parent && parent.label === node) return true;
    if ("propertyName" in parent && parent.propertyName === node) return true;
  }
  if (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent)) {
    // Lowercase JSX tags (<div>, <span>) are intrinsic DOM elements, not JS bindings.
    const first = node.text[0];
    if (first && first === first.toLowerCase() && first !== first.toUpperCase()) {
      return true;
    }
  }
  if (ts.isJsxClosingElement(parent)) {
    return true;
  }
  return false;
}

function extendScopeForNode(
  node: ts.Node,
  current: ReadonlySet<string>,
): ReadonlySet<string> {
  let added: Set<string> | undefined;
  const ensure = () => (added ??= new Set(current));

  if (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  ) {
    for (const param of node.parameters) {
      collectBindingNames(param.name, ensure());
    }
    if (
      (ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) &&
      node.name
    ) {
      ensure().add(node.name.text);
    }
  } else if (ts.isBlock(node)) {
    collectStatementDeclarations(node.statements, ensure());
  } else if (ts.isCatchClause(node) && node.variableDeclaration) {
    collectBindingNames(node.variableDeclaration.name, ensure());
  } else if (
    (ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node)) &&
    node.initializer &&
    ts.isVariableDeclarationList(node.initializer)
  ) {
    for (const decl of node.initializer.declarations) {
      collectBindingNames(decl.name, ensure());
    }
  } else if (ts.isSwitchStatement(node)) {
    for (const clause of node.caseBlock.clauses) {
      collectStatementDeclarations(clause.statements, ensure());
    }
  }

  return added ?? current;
}

/** Parse a single source file (without type-checking) for reuse across slice queries. */
export function parseScopeFile(
  source: string,
  filePath: string,
): ParsedScopeFile {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForPath(filePath),
  );
  const lineStarts = sourceFile.getLineStarts();
  const { importMap, moduleVars } = collectModuleScope(sourceFile);
  return {
    sourceFile,
    lineCount: lineStarts.length,
    lineStarts,
    sourceLength: source.length,
    importMap,
    moduleVars,
  };
}

/** Extract referenced imports, module variables, and globals within `startLine..endLine` (1-indexed). */
export function extractScopeBindingsFromParsed(
  parsed: ParsedScopeFile,
  startLine: number,
  endLine: number,
): ScopeBindings {
  const { sourceFile, lineCount, lineStarts, sourceLength, importMap, moduleVars } = parsed;
  if (lineCount === 0) {
    return { imports: [], moduleVars: [], globals: [] };
  }

  const clampedStart = Math.max(1, Math.min(startLine, lineCount));
  const clampedEnd = Math.max(clampedStart, Math.min(endLine, lineCount));
  const sliceStart = lineStarts[clampedStart - 1] ?? 0;
  const sliceEnd = clampedEnd < lineCount ? (lineStarts[clampedEnd] ?? sourceLength) : sourceLength;

  const usedImports = new Map<string, string>();
  const usedModuleVars = new Set<string>();
  const usedGlobals = new Set<string>();

  const visit = (node: ts.Node, localScope: ReadonlySet<string>): void => {
    if (
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeNode(node) ||
      ts.isTypeParameterDeclaration(node) ||
      ts.isTypeQueryNode(node)
    ) {
      return;
    }

    const nodeStart = node.getStart(sourceFile);
    if (node.end < sliceStart || nodeStart > sliceEnd) {
      return;
    }

    if (ts.isIdentifier(node)) {
      if (nodeStart >= sliceStart && nodeStart < sliceEnd && !isNonReferenceIdentifier(node)) {
        const name = node.text;
        if (localScope.has(name)) return;
        const specifier = importMap.get(name);
        if (specifier !== undefined) {
          usedImports.set(name, specifier);
        } else if (moduleVars.has(name)) {
          usedModuleVars.add(name);
        } else if (!IGNORED_GLOBAL_NAMES.has(name)) {
          usedGlobals.add(name);
        }
      }
      return;
    }

    const nextScope = extendScopeForNode(node, localScope);
    ts.forEachChild(node, (child) => visit(child, nextScope));
  };

  visit(sourceFile, new Set<string>());

  const imports: ScopeImportBinding[] = [...usedImports.entries()]
    .map(([name, specifier]) => ({ name, specifier }))
    .sort((a, b) => compareAscii(a.name, b.name) || compareAscii(a.specifier, b.specifier));

  return {
    imports,
    moduleVars: [...usedModuleVars].sort(compareAscii),
    globals: [...usedGlobals].sort(compareAscii),
  };
}

/** Parse a single file with `ts.createSourceFile` and return bindings referenced inside `startLine..endLine`. */
export function extractScopeBindings(
  source: string,
  filePath: string,
  startLine: number,
  endLine: number,
): ScopeBindings {
  return extractScopeBindingsFromParsed(
    parseScopeFile(source, filePath),
    startLine,
    endLine,
  );
}
