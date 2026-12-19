import type { FileNode } from "@traceflow/core/schema";
import { computeFileInOut } from "../arch-layout-helpers.js";
import { walkFileGraph } from "../graph-walk.js";
import type { PrototypeDataset } from "../types.js";

const SUBJECTIVE_QUALITY_PATTERNS = [
  /\bis (?:this|the|my) code (?:any )?good\b/i,
  /\bany good\b/i,
  /\bcode quality\b/i,
  /\brate (?:this|the|my)\b/i,
  /\bscore (?:this|the|my)\b/i,
  /\bgrade (?:this|the|my)\b/i,
  /\bclean code\b/i,
  /\bbad code\b/i,
  /\bbest practices?\b/i,
  /\bspaghetti\b/i,
  /\bwell[- ]written\b/i,
];

export function isSubjectiveQualityQuestion(query: string): boolean {
  return SUBJECTIVE_QUALITY_PATTERNS.some((pattern) => pattern.test(query));
}

export function answerFromDataset(
  query: string,
  dataset: PrototypeDataset,
  selectedNodeId: string | null,
): { text: string; fileIds: string[] } {
  if (isSubjectiveQualityQuestion(query)) {
    return {
      text: [
        `I can't grade or rate code quality from the dependency graph—that requires subjective judgment beyond structural analysis.`,
        `I can answer structural questions about ${dataset.repoName} grounded in the deterministic graph:`,
        `- **Entry points**: where execution starts and which routes or handlers are exposed`,
        `- **Blast radius**: which files have the most inbound dependents or transitive callers`,
        `- **Dependency chains**: direct callers and outbound imports for a selected file`,
        `- **Cycles & unresolved imports**: circular dependencies and unresolved import/call warnings`,
      ].join("\n"),
      fileIds: [],
    };
  }

  const q = query.toLowerCase();
  const files = dataset.graph.nodes.filter(
    (n): n is FileNode => n.kind === "file",
  );
  const fileInOut = computeFileInOut(dataset.graph.edges, dataset.allNodesById);

  const selectedFile =
    selectedNodeId && dataset.allNodesById[selectedNodeId]?.kind === "file"
      ? (dataset.allNodesById[selectedNodeId] as FileNode)
      : undefined;

  if (
    selectedFile &&
    (q.includes("selected") ||
      q.includes("this file") ||
      q.includes(selectedFile.id.replace(/^file:/, "").toLowerCase()))
  ) {
    const inbound = walkFileGraph({
      dataset,
      startFileId: selectedFile.id,
      direction: "inbound",
      maxDepth: 2,
    });
    const outbound = walkFileGraph({
      dataset,
      startFileId: selectedFile.id,
      direction: "outbound",
      maxDepth: 2,
    });
    const rel = selectedFile.id.replace(/^file:/, "");
    const related = [
      selectedFile.id,
      ...inbound.step1.slice(0, 2).map((e) => e.fileId),
      ...outbound.step1.slice(0, 2).map((e) => e.fileId),
    ];
    return {
      text: `${rel} (${selectedFile.role}) has ${inbound.step1.length} direct callers and ${outbound.step1.length} direct imports, with ${inbound.step2.length + inbound.furtherOutCount} transitive dependents.`,
      fileIds: Array.from(new Set(related)),
    };
  }

  if (q.includes("start") || q.includes("entry") || q.includes("route")) {
    const entryFiles = dataset.entryPoints
      .map((ep) => ep.parentId)
      .filter((id): id is string => Boolean(id && id.startsWith("file:")));
    const uniqueFiles = Array.from(new Set(entryFiles)).slice(0, 5);
    const routesSummary = dataset.entryPoints
      .slice(0, 3)
      .map((ep) => `${ep.method} ${ep.path}`)
      .join(", ");
    return {
      text: `${dataset.repoName} exposes ${dataset.entryPoints.length} entry points (${routesSummary}${dataset.entryPoints.length > 3 ? ", …" : ""}). Execution enters through these route handlers:`,
      fileIds: uniqueFiles,
    };
  }

  if (q.includes("blast") || q.includes("depend") || q.includes("hub") || q.includes("risk")) {
    const topHubs = [...files]
      .sort(
        (a, b) =>
          (fileInOut[b.id]?.inCount ?? 0) - (fileInOut[a.id]?.inCount ?? 0),
      )
      .slice(0, 4);
    const top = topHubs[0];
    const topIn = top ? fileInOut[top.id]?.inCount ?? 0 : 0;
    return {
      text: `Highest blast-radius files in ${dataset.repoName} by inbound dependents (led by ${top?.id.replace(/^file:/, "") ?? "none"} with ${topIn} inbound edges):`,
      fileIds: topHubs.map((f) => f.id),
    };
  }

  if (q.includes("cycle") || q.includes("unresolved") || q.includes("issue") || q.includes("warn")) {
    const cycles = dataset.issues.filter((i) => i.kind === "cycle");
    const unresolved = dataset.issues.filter((i) => i.kind === "unresolved");
    const issueFiles = Array.from(
      new Set(dataset.issues.map((i) => i.fileId).filter(Boolean)),
    ).slice(0, 5);
    return {
      text: `Found ${cycles.length} cycle${cycles.length === 1 ? "" : "s"} and ${unresolved.length} unresolved import/call warning${unresolved.length === 1 ? "" : "s"} in ${dataset.repoName}. Affected files:`,
      fileIds: issueFiles,
    };
  }

  const topFiles = [...files]
    .sort(
      (a, b) =>
        (fileInOut[b.id]?.inCount ?? 0) +
        (fileInOut[b.id]?.outCount ?? 0) -
        ((fileInOut[a.id]?.inCount ?? 0) + (fileInOut[a.id]?.outCount ?? 0)),
    )
    .slice(0, 4);

  return {
    text: `${dataset.repoName} has ${files.length} files across ${dataset.modules.length} modules and ${dataset.entryPoints.length} entry points. Key connected files to inspect:`,
    fileIds: topFiles.map((f) => f.id),
  };
}
