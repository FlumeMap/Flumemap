<p align="center">
  <img alt="FlumeMap" src="https://raw.githubusercontent.com/FlumeMap/Flumemap/main/packages/ui/public/final-symbol-light.svg" width="80">
</p>

<h1 align="center">@flumemap/core</h1>

<p align="center">
  <strong>Deterministic code graph parser, flow traversal, graph math, and summary engine for FlumeMap.</strong>
</p>

## Requirements

- **Node.js >= 24**

## Install

```bash
npm install @flumemap/core
```

For the zero-setup CLI and visual flow explorer UI, use [`flumemap`](https://www.npmjs.com/package/flumemap) instead.

## Exports

| Subpath | Purpose |
| :--- | :--- |
| `@flumemap/core` | Main graph builder, parsing API, and built-in framework adapters |
| `@flumemap/core/schema` | Zod schemas and types for the code graph |
| `@flumemap/core/summary` | Plain-English Summary storage and freshness helpers |
| `@flumemap/core/graph-math` | Flow traversal, Hub scoring, and Blast Radius math |

## Framework Adapters

- Express
- Fastify
- Next.js App Router
- Next.js Pages Router

## Links

- Source & Docs: https://github.com/FlumeMap/Flumemap
- Issues: https://github.com/FlumeMap/Flumemap/issues
- CLI package: https://www.npmjs.com/package/flumemap

## License

Apache-2.0
