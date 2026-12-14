import { SCHEMA_VERSION, SchemaPlaceholder } from "@traceflow/core/schema";

export function getUiSchemaVersion(): number {
  return SchemaPlaceholder.parse({ version: SCHEMA_VERSION }).version;
}
