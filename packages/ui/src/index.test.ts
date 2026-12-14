import { describe, expect, it } from "vitest";
import { getUiSchemaVersion } from "./index.js";

describe("@traceflow/ui", () => {
  it("reads schema version from @traceflow/core/schema", () => {
    expect(getUiSchemaVersion()).toBe(1);
  });
});
