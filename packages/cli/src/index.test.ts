import { describe, expect, it } from "vitest";
import { getCliSchemaVersion } from "./index.js";

describe("@traceflow/cli", () => {
  it("reads schema version from @traceflow/core/schema", () => {
    expect(getCliSchemaVersion()).toBe(1);
  });
});
