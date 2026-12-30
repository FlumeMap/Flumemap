import { useEffect, useRef } from "react";
import {
  createBeaconNodes,
  createFlowParticles,
  drawConstellation,
  drawContourDrift,
  drawFlowField,
  drawPulseHorizon,
} from "./ambient-presets.js";

export type AmbientPresetId =
  | "signal-lattice"
  | "flow-field"
  | "contour-drift"
  | "constellation"
  | "pulse-horizon";

export interface AmbientPresetMeta {
  id: AmbientPresetId;
  name: string;
  subtitle: string;
  algorithm: string;
  recommended?: boolean;
}

export const AMBIENT_PRESETS: AmbientPresetMeta[] = [
  {
    id: "signal-lattice",
    name: "Signal Lattice",
    subtitle: "Quiet telemetry matrix with travelling wave crests",
    algorithm: "Dual-axis sine interference over a 28px dot lattice",
    recommended: true,
  },
  {
    id: "flow-field",
    name: "Flow Field",
    subtitle: "Drifting streamline filaments along a curl-like vector field",
    algorithm: "Trigonometric curl field with seeded particle trails",
  },
  {
    id: "contour-drift",
    name: "Contour Drift",
    subtitle: "Topographic isolines over a slowly shifting heightmap",
    algorithm: "Marching-squares scalar field contour extraction",
  },
  {
    id: "constellation",
    name: "Constellation",
    subtitle: "Sparse proximity mesh of drifting service beacons",
    algorithm: "Deterministic spatial graph with distance-faded edges",
  },
  {
    id: "pulse-horizon",
    name: "Pulse Horizon",
    subtitle: "Concentric radar ripples from quiet architectural anchors",
    algorithm: "Multi-source radial wave interference & harmonic rings",
  },
];

export type SignalLatticePalette = "flumemap-cyan" | "sky-emerald" | "emerald-rose" | "mono-zinc";

export interface SignalLatticeConfig {
  speed: number;
  opacity: number;
  spacing: number;
  dotSize: number;
  waveScale: number;
  crestThreshold: number;
  crosshairThreshold: number;
  palette: SignalLatticePalette;
  randomness: number;
}

export const DEFAULT_SIGNAL_LATTICE_CONFIG: SignalLatticeConfig = {
  speed: 2,
  opacity: 1,
  spacing: 20,
  dotSize: 1.45,
  waveScale: 0.85,
  crestThreshold: 0.25,
  crosshairThreshold: 0.75,
  palette: "flumemap-cyan",
  randomness: 0.65,
};

export const LATTICE_PALETTES: Record<SignalLatticePalette, { base: string; crest: string }> = {
  "flumemap-cyan": { base: "6, 182, 212", crest: "34, 211, 238" },
  "sky-emerald": { base: "56, 189, 248", crest: "52, 211, 153" },
  "emerald-rose": { base: "52, 211, 153", crest: "251, 113, 133" },
  "mono-zinc": { base: "148, 163, 184", crest: "226, 232, 240" },
};

// ~22fps cap protects React Flow pan/zoom frame budget.
const FRAME_INTERVAL_MS = 45;

/** Deterministic spatial hash in [0, 1) for per-cell organic variation without flicker. */
function hashCell(col: number, row: number): number {
  let h =
    Math.imul(col + 374761393, 668265263) ^
    Math.imul(row + 1274126177, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function drawSignalLattice(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  config: SignalLatticeConfig,
) {
  const spacing = Math.max(12, config.spacing);
  const phase = t * 0.0005 * config.speed;
  const freqA = 0.013 * config.waveScale;
  const freqB = 0.008 * config.waveScale;
  const colors = LATTICE_PALETTES[config.palette];
  const randomness = Math.max(0, Math.min(1, config.randomness));

  let col = 0;
  for (let x = spacing * 0.5; x < w; x += spacing, col++) {
    let row = 0;
    for (let y = spacing * 0.5; y < h; y += spacing, row++) {
      let jitterPhase = 0;
      let organicDrift = 0;
      if (randomness > 0) {
        const seedA = hashCell(col, row);
        const seedB = hashCell(col * 3 + 17, row * 5 + 31);
        jitterPhase = (seedA - 0.5) * Math.PI * 2 * randomness;
        // Irrational frequency ratios (1.618 / 0.718) prevent short-cycle repetition.
        organicDrift =
          Math.sin(phase * 1.618 + seedA * Math.PI * 2) *
          Math.cos(phase * 0.718 + seedB * Math.PI * 2) *
          0.45 *
          randomness;
      }

      const waveA =
        Math.sin(x * freqA + phase + jitterPhase * 0.5) *
        Math.cos(y * freqA - phase * 0.7 + jitterPhase * 0.35);
      const waveB = Math.sin((x + y) * freqB - phase * 0.55 + jitterPhase * 0.25);
      const energy = Math.max(0, waveA * 0.65 + waveB * 0.35 + organicDrift);

      const alpha = Math.min(0.65, (0.038 + energy * 0.11) * config.opacity);
      const radius = (0.95 + energy * 0.65) * config.dotSize;
      const isCrest = energy > config.crestThreshold;
      ctx.fillStyle = isCrest
        ? `rgba(${colors.crest}, ${alpha.toFixed(3)})`
        : `rgba(${colors.base}, ${(alpha * 0.85).toFixed(3)})`;

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();

      if (
        config.crosshairThreshold < 1 &&
        energy > config.crosshairThreshold
      ) {
        const tickAlpha = Math.min(
          0.5,
          (energy - config.crosshairThreshold) * 0.22 * config.opacity,
        );
        ctx.strokeStyle = `rgba(${colors.crest}, ${tickAlpha.toFixed(3)})`;
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.moveTo(x - 4, y);
        ctx.lineTo(x + 4, y);
        ctx.moveTo(x, y - 4);
        ctx.lineTo(x, y + 4);
        ctx.stroke();
      }
    }
  }
}

interface AmbientBackgroundProps {
  enabled: boolean;
  preset?: AmbientPresetId;
  latticeConfig?: SignalLatticeConfig;
  pausedRef?: { readonly current: boolean };
}

/**
 * Low-opacity algorithmic-art canvas rendered behind React Flow.
 * Respects prefers-reduced-motion and caps frame rate at ~22fps to protect graph FPS.
 */
export function AmbientBackground({ enabled, preset = "signal-lattice", latticeConfig, pausedRef }: AmbientBackgroundProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const prefersReduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    const flowParticles = preset === "flow-field" ? createFlowParticles() : [];
    const beaconNodes = preset === "constellation" ? createBeaconNodes() : [];

    let animId = 0;
    let lastDraw = 0;
    let pausedAt: number | null = null;
    let totalPausedMs = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      canvas.height = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const renderFrame = (time: number) => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) return;

      ctx.clearRect(0, 0, w, h);
      // Freeze at a calm static phase when reduced motion is requested.
      const t = prefersReduced ? 12000 : time;

      switch (preset) {
        case "signal-lattice":
          drawSignalLattice(ctx, w, h, t, latticeConfig ?? DEFAULT_SIGNAL_LATTICE_CONFIG);
          break;
        case "flow-field":
          drawFlowField(ctx, w, h, t, flowParticles);
          break;
        case "contour-drift":
          drawContourDrift(ctx, w, h, t);
          break;
        case "constellation":
          drawConstellation(ctx, w, h, t, beaconNodes);
          break;
        case "pulse-horizon":
          drawPulseHorizon(ctx, w, h, t);
          break;
      }
    };

    const observer = new ResizeObserver(() => {
      resize();
      if (prefersReduced) renderFrame(0);
    });
    observer.observe(canvas);
    resize();

    const loop = (time: number) => {
      if (pausedRef?.current) {
        if (pausedAt === null) pausedAt = time;
        animId = requestAnimationFrame(loop);
        return;
      }
      if (pausedAt !== null) { totalPausedMs += time - pausedAt; pausedAt = null; }
      const effectiveTime = time - totalPausedMs;
      if (!prefersReduced && effectiveTime - lastDraw < FRAME_INTERVAL_MS) {
        animId = requestAnimationFrame(loop);
        return;
      }
      lastDraw = effectiveTime;
      renderFrame(effectiveTime);
      if (!prefersReduced) animId = requestAnimationFrame(loop);
    };

    animId = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(animId);
      observer.disconnect();
    };
  }, [enabled, preset, latticeConfig]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}
