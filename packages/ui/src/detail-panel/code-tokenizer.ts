export type CodeTokenKind =
  | "plain"
  | "keyword"
  | "string"
  | "comment"
  | "number"
  | "call";

export interface CodeToken {
  kind: CodeTokenKind;
  text: string;
  targetId?: string;
}

const JS_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "of",
  "package",
  "private",
  "protected",
  "public",
  "readonly",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

function isIdentStart(ch: string): boolean {
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    ch === "_" ||
    ch === "$"
  );
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function pushToken(tokens: CodeToken[], token: CodeToken): void {
  if (!token.text) return;
  const prev = tokens[tokens.length - 1];
  if (prev && prev.kind === "plain" && token.kind === "plain") {
    prev.text += token.text;
    return;
  }
  tokens.push(token);
}

function isFollowedByCallParen(line: string, index: number): boolean {
  let j = index;
  while (j < line.length && (line[j] === " " || line[j] === "\t")) j += 1;
  return line[j] === "(";
}

function isCallSite(line: string, start: number, end: number): boolean {
  if (!isFollowedByCallParen(line, end)) return false;
  let prev = start - 1;
  while (prev >= 0 && (line[prev] === " " || line[prev] === "\t")) prev -= 1;
  if (prev >= 0 && line[prev] === ".") return false;
  // Skip `function foo(` declarations so they are not tagged as outgoing calls.
  if (prev >= 7 && line.slice(prev - 7, prev + 1) === "function") {
    const beforeKw = line[prev - 8];
    if (beforeKw === undefined || !isIdentPart(beforeKw)) return false;
  }
  return true;
}

/**
 * Tokenize source code into safe per-line spans with zero runtime dependencies.
 * Optionally tags identifier tokens matching `callTargets` when followed by `(`.
 */
export function tokenizeCode(
  source: string,
  callTargets?: ReadonlyMap<string, string>,
): CodeToken[][] {
  const rawLines = source.split(/\r?\n/);
  const result: CodeToken[][] = [];
  let inBlockComment = false;

  for (const line of rawLines) {
    const tokens: CodeToken[] = [];
    let i = 0;

    while (i < line.length) {
      if (inBlockComment) {
        const endIdx = line.indexOf("*/", i);
        if (endIdx === -1) {
          pushToken(tokens, { kind: "comment", text: line.slice(i) });
          i = line.length;
        } else {
          pushToken(tokens, { kind: "comment", text: line.slice(i, endIdx + 2) });
          i = endIdx + 2;
          inBlockComment = false;
        }
        continue;
      }

      const ch = line[i]!;
      const next = line[i + 1];

      if (ch === "/" && next === "/") {
        pushToken(tokens, { kind: "comment", text: line.slice(i) });
        break;
      }

      if (ch === "/" && next === "*") {
        const endIdx = line.indexOf("*/", i + 2);
        if (endIdx === -1) {
          pushToken(tokens, { kind: "comment", text: line.slice(i) });
          inBlockComment = true;
          break;
        }
        pushToken(tokens, { kind: "comment", text: line.slice(i, endIdx + 2) });
        i = endIdx + 2;
        continue;
      }

      if (ch === '"' || ch === "'" || ch === "`") {
        let j = i + 1;
        while (j < line.length) {
          if (line[j] === "\\") {
            j += 2;
            continue;
          }
          if (line[j] === ch) {
            j += 1;
            break;
          }
          j += 1;
        }
        pushToken(tokens, { kind: "string", text: line.slice(i, j) });
        i = j;
        continue;
      }

      if (isDigit(ch)) {
        let j = i + 1;
        while (j < line.length && (isIdentPart(line[j]!) || line[j] === ".")) j += 1;
        pushToken(tokens, { kind: "number", text: line.slice(i, j) });
        i = j;
        continue;
      }

      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < line.length && isIdentPart(line[j]!)) j += 1;
        const word = line.slice(i, j);
        if (JS_KEYWORDS.has(word)) {
          pushToken(tokens, { kind: "keyword", text: word });
        } else {
          const targetId =
            callTargets && isCallSite(line, i, j)
              ? callTargets.get(word)
              : undefined;
          if (targetId) {
            pushToken(tokens, { kind: "call", text: word, targetId });
          } else {
            pushToken(tokens, { kind: "plain", text: word });
          }
        }
        i = j;
        continue;
      }

      pushToken(tokens, { kind: "plain", text: ch });
      i += 1;
    }

    result.push(tokens);
  }

  return result;
}
