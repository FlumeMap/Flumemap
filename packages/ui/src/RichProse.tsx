import { Fragment, useMemo, type ReactNode } from "react";
import type { PrototypeDataset } from "./types.js";

export type InlineSegment =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "file"; path: string; fileId: string }
  | { type: "bold"; children: InlineSegment[] };

export type ProseBlock =
  | { type: "paragraph"; text: string }
  | { type: "list"; items: string[] };

interface RichProseProps {
  text: string;
  dataset: PrototypeDataset;
  onSelectNode: (nodeId: string) => void;
  className?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds a lookup map from normalized repo-relative file path (e.g. `src/a.ts`)
 * to its graph node ID (`file:src/a.ts`).
 */
export function buildRepoFilePathLookup(
  dataset: PrototypeDataset,
): Map<string, string> {
  const lookup = new Map<string, string>();
  for (const node of dataset.graph.nodes) {
    if (node.kind !== "file") continue;
    const relPath = node.id.replace(/^file:/, "");
    if (relPath) {
      lookup.set(relPath, node.id);
    }
  }
  return lookup;
}

function compilePathRegex(pathLookup: Map<string, string>): RegExp | null {
  if (pathLookup.size === 0) return null;
  // Longest paths first so more specific paths match before shorter prefixes.
  const sorted = Array.from(pathLookup.keys()).sort(
    (a, b) => b.length - a.length,
  );
  const alternation = sorted.map(escapeRegExp).join("|");
  // Avoid matching inside larger identifiers/paths while still allowing trailing sentence punctuation.
  return new RegExp(
    `(?<![A-Za-z0-9_./-])(${alternation})(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9_-])`,
    "g",
  );
}

function splitPlainTextWithPaths(
  text: string,
  pathLookup: Map<string, string>,
  pathRegex: RegExp | null,
): InlineSegment[] {
  if (!text) return [];
  if (!pathRegex) return [{ type: "text", text }];

  pathRegex.lastIndex = 0;
  const segments: InlineSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pathRegex.exec(text)) !== null) {
    const matchedPath = match[1];
    if (!matchedPath) continue;
    const fileId = pathLookup.get(matchedPath);
    if (!fileId) continue;

    if (match.index > lastIndex) {
      segments.push({ type: "text", text: text.slice(lastIndex, match.index) });
    }
    segments.push({ type: "file", path: matchedPath, fileId });
    lastIndex = match.index + matchedPath.length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: "text", text: text.slice(lastIndex) });
  }

  return segments;
}

/**
 * Parses inline `code`, `**bold**`, and known repo file paths into structured segments.
 */
export function parseInlineSegments(
  text: string,
  pathLookup: Map<string, string>,
  compiledRegex?: RegExp | null,
): InlineSegment[] {
  if (!text) return [];
  const pathRegex =
    compiledRegex !== undefined ? compiledRegex : compilePathRegex(pathLookup);
  const tokenRegex = /(`[^`\n]+`|\*\*(?:(?!\*\*).)+\*\*)/g;
  const segments: InlineSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push(
        ...splitPlainTextWithPaths(
          text.slice(lastIndex, match.index),
          pathLookup,
          pathRegex,
        ),
      );
    }

    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      const inner = token.slice(1, -1);
      const fileId = pathLookup.get(inner.trim());
      if (fileId) {
        segments.push({ type: "file", path: inner.trim(), fileId });
      } else {
        segments.push({ type: "code", text: inner });
      }
    } else if (token.startsWith("**") && token.endsWith("**")) {
      const inner = token.slice(2, -2);
      segments.push({
        type: "bold",
        children: splitPlainTextWithPaths(inner, pathLookup, pathRegex),
      });
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    segments.push(
      ...splitPlainTextWithPaths(text.slice(lastIndex), pathLookup, pathRegex),
    );
  }

  return segments;
}

/**
 * Splits prose into paragraph and bullet-list blocks (headings are intentionally not parsed).
 */
export function parseProseBlocks(text: string): ProseBlock[] {
  const lines = text.split(/\r?\n/);
  const blocks: ProseBlock[] = [];
  let paragraphLines: string[] = [];
  let listItems: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length > 0) {
      blocks.push({ type: "paragraph", text: paragraphLines.join(" ") });
      paragraphLines = [];
    }
  };

  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push({ type: "list", items: listItems });
      listItems = [];
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    const bulletMatch = /^\s*[-*]\s+(.*)$/.exec(rawLine);
    if (bulletMatch) {
      flushParagraph();
      listItems.push(bulletMatch[1]!.trim());
    } else {
      flushList();
      paragraphLines.push(trimmed);
    }
  }

  flushParagraph();
  flushList();

  return blocks;
}

function renderSegments(
  segments: InlineSegment[],
  onSelectNode: (nodeId: string) => void,
  keyPrefix: string,
): ReactNode[] {
  return segments.map((seg, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (seg.type) {
      case "text":
        return <Fragment key={key}>{seg.text}</Fragment>;
      case "code":
        return (
          <code
            key={key}
            className="rounded border border-white/10 bg-white/[0.06] px-1 py-0.5 font-mono text-[11px] text-zinc-200"
          >
            {seg.text}
          </code>
        );
      case "file":
        return (
          <button
            key={key}
            type="button"
            onClick={() => onSelectNode(seg.fileId)}
            title={`Inspect ${seg.path}`}
            className="inline-flex items-baseline rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 transition-colors hover:border-emerald-400/60 hover:bg-emerald-500/20 hover:text-emerald-200"
          >
            {seg.path}
          </button>
        );
      case "bold":
        return (
          <strong key={key} className="font-semibold text-zinc-100">
            {renderSegments(seg.children, onSelectNode, key)}
          </strong>
        );
    }
  });
}

export function RichProse({
  text,
  dataset,
  onSelectNode,
  className = "leading-relaxed text-zinc-200",
}: RichProseProps) {
  const pathLookup = useMemo(
    () => buildRepoFilePathLookup(dataset),
    [dataset],
  );
  const pathRegex = useMemo(() => compilePathRegex(pathLookup), [pathLookup]);
  const blocks = useMemo(() => parseProseBlocks(text), [text]);

  if (blocks.length === 0) {
    return null;
  }

  return (
    <div className={`space-y-2 ${className}`}>
      {blocks.map((block, bIdx) => {
        if (block.type === "paragraph") {
          const segments = parseInlineSegments(
            block.text,
            pathLookup,
            pathRegex,
          );
          return (
            <p key={`p-${bIdx}`}>
              {renderSegments(segments, onSelectNode, `p-${bIdx}`)}
            </p>
          );
        }

        return (
          <ul
            key={`ul-${bIdx}`}
            className="list-disc space-y-1 pl-4 text-zinc-300"
          >
            {block.items.map((item, iIdx) => {
              const segments = parseInlineSegments(item, pathLookup, pathRegex);
              return (
                <li key={`li-${bIdx}-${iIdx}`}>
                  {renderSegments(segments, onSelectNode, `li-${bIdx}-${iIdx}`)}
                </li>
              );
            })}
          </ul>
        );
      })}
    </div>
  );
}
