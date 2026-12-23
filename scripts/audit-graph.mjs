#!/usr/bin/env node
/**
 * Summarize a repo's FlumeMap graph (entry points, handles, collisions, unresolved).
 *
 * Usage:
 *   node scripts/audit-graph.mjs <repoPath> [--from-cache] [--fail-on-collisions]
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const repoArg = args.find((a) => !a.startsWith("--"));

if (!repoArg) {
  console.error(
    "Usage: node scripts/audit-graph.mjs <repoPath> [--from-cache] [--fail-on-collisions]",
  );
  process.exit(1);
}

const repoPath = resolve(repoArg);
let graph;

if (flags.has("--from-cache")) {
  graph = JSON.parse(
    readFileSync(join(repoPath, ".flumemap", "graph.json"), "utf8"),
  );
} else {
  const { buildGraph } = await import("../packages/core/dist/index.js");
  graph = await buildGraph(repoPath, { useCache: false });
}

const entryPoints = graph.nodes.filter((n) => n.kind === "entry_point");
const handles = graph.edges.filter((e) => e.kind === "handles");
const unresolved = graph.unresolved ?? [];

const rootHandlersByEntry = new Map();
for (const edge of handles) {
  if ((edge.order ?? 0) !== 0 || !edge.from.startsWith("entry:http:")) {
    continue;
  }
  const list = rootHandlersByEntry.get(edge.from) ?? [];
  list.push(edge.to);
  rootHandlersByEntry.set(edge.from, list);
}
const collisions = [...rootHandlersByEntry.entries()].filter(
  ([, targets]) => targets.length > 1,
);

const unresolvedCounts = new Map();
for (const ref of unresolved) {
  const key = `${ref.kind}:${ref.reason}`;
  unresolvedCounts.set(key, (unresolvedCounts.get(key) ?? 0) + 1);
}

console.log(`repo: ${repoPath}`);
console.log(
  `frameworks: ${(graph.metadata?.frameworks ?? []).join(", ") || "(none)"}`,
);
console.log(`filesParsed: ${graph.metadata?.filesParsed ?? "?"}`);
console.log(`entry_points: ${entryPoints.length}`);
console.log(`handles: ${handles.length}`);
console.log(`collisions (duplicate order:0 on entry:http): ${collisions.length}`);
for (const [entryId, targets] of collisions) {
  console.log(`  ${entryId} -> ${targets.join(", ")}`);
}

console.log(`unresolved: ${unresolved.length}`);
for (const [key, count] of [...unresolvedCounts.entries()].sort()) {
  console.log(`  ${key}: ${count}`);
}

if (flags.has("--fail-on-collisions") && collisions.length > 0) {
  process.exit(1);
}
