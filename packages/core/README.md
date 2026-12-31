<p align="center">
  <img alt="FlumeMap" src="https://raw.githubusercontent.com/FlumeMap/Flumemap/main/packages/ui/public/final-symbol-light.svg" width="80">
</p>

<h1 align="center">@flumemap/core</h1>

<p align="center">
  <strong>Deterministic code graph parser, flow traversal, graph math, and summary engine for FlumeMap.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@flumemap/core"><img alt="npm version" src="https://img.shields.io/npm/v/@flumemap/core"></a>
  <img alt="Node >=24" src="https://img.shields.io/badge/node-%3E%3D24-339933">
  <a href="https://github.com/FlumeMap/Flumemap/blob/main/LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
</p>

> Looking for the zero-setup CLI and visual flow explorer UI? Use [`flumemap`](https://www.npmjs.com/package/flumemap) instead.

## Requirements

- **Node.js >= 24**
- **ESM only** (`"type": "module"`)

## Install

```bash
npm install @flumemap/core
```

## Quick Example

```ts
import { buildGraph } from "@flumemap/core";

const graph = await buildGraph(process.cwd(), {
  includeTests: false,
  useCache: true,
});

console.log(graph.nodes.length, graph.edges.length);
```

## Subpath Exports

| Subpath | Purpose |
| :--- | :--- |
| `@flumemap/core` | Main graph builder (`buildGraph`), parsing API, and built-in framework adapters |
| `@flumemap/core/schema` | Zod schemas and TypeScript types for the code graph |
| `@flumemap/core/summary` | Plain-English Summary storage and freshness helpers |
| `@flumemap/core/graph-math` | Flow traversal, Hub scoring, and Blast Radius math |

## Framework Adapters

- Express
- Fastify
- Next.js App Router
- Next.js Pages Router

## Stability

`@flumemap/core` is pre-`1.0.0`. Public APIs and graph schemas may change between minor `0.x` releases until `1.0.0`.

## Links

- Source & Docs: https://github.com/FlumeMap/Flumemap
- Issues: https://github.com/FlumeMap/Flumemap/issues
- CLI package: https://www.npmjs.com/package/flumemap

## License

Apache-2.0
