#!/usr/bin/env node
import { runCli } from "./cli.js";

try {
  const result = await runCli(process.argv.slice(2));
  if (result.server) {
    const shutdown = () => {
      void result.server?.close().then(() => process.exit(0));
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
