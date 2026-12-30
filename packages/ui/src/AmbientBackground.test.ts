import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIGNAL_LATTICE_CONFIG,
  LATTICE_PALETTES,
} from "./AmbientBackground.js";

describe("AmbientBackground default palette", () => {
  it("defaults Signal Lattice to FlumeMap cyan RGB values", () => {
    const defaultPalette = LATTICE_PALETTES[DEFAULT_SIGNAL_LATTICE_CONFIG.palette];

    expect(DEFAULT_SIGNAL_LATTICE_CONFIG.palette).toBe("flumemap-cyan");
    expect(defaultPalette).toEqual({
      base: "6, 182, 212",
      crest: "34, 211, 238",
    });
  });
});
