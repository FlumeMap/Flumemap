/// <reference types="vite/client" />

declare module "elkjs/lib/elk.bundled.js" {
  import type { ELK } from "elkjs";
  const ElkConstructor: {
    new (options?: { algorithms?: string[] }): ELK;
  };
  export default ElkConstructor;
}
