import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, SchemaPlaceholder } from "./schema.js";

describe("@traceflow/core/schema", () => {
  it("parses a valid placeholder payload", () => {
    expect(SchemaPlaceholder.parse({ version: SCHEMA_VERSION })).toEqual({
      version: 1,
    });
  });

  it("rejects an invalid version", () => {
    expect(() => SchemaPlaceholder.parse({ version: 2 })).toThrow();
  });
});
