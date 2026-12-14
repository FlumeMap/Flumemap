import { SCHEMA_VERSION, SchemaPlaceholder } from "@traceflow/core/schema";

export function getCliSchemaVersion(): number {
  return SchemaPlaceholder.parse({ version: SCHEMA_VERSION }).version;
}
