import { describe, expect, it } from "vitest";
import {
  LOD_ZOOM_ENTER_LOW,
  LOD_ZOOM_EXIT_LOW,
  nextZoomLod,
} from "./ZoomLodController.js";

describe("nextZoomLod", () => {
  it("keeps hysteresis band strictly ordered", () => {
    expect(LOD_ZOOM_ENTER_LOW).toBe(0.52);
    expect(LOD_ZOOM_EXIT_LOW).toBe(0.58);
    expect(LOD_ZOOM_ENTER_LOW).toBeLessThan(LOD_ZOOM_EXIT_LOW);
  });

  it("switches from full to low below the enter threshold", () => {
    expect(nextZoomLod("full", 0.5)).toBe("low");
    expect(nextZoomLod("full", 0.55)).toBe("full");
    expect(nextZoomLod("full", 0.52)).toBe("full");
  });

  it("switches from low back to full only above the exit threshold", () => {
    expect(nextZoomLod("low", 0.55)).toBe("low");
    expect(nextZoomLod("low", 0.58)).toBe("low");
    expect(nextZoomLod("low", 0.6)).toBe("full");
  });
});
