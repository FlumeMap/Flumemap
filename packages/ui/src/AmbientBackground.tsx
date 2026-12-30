import { useEffect, useRef } from "react";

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

/** Deterministic PRNG (Mulberry32) so presets never flicker or depend on Math.random. */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

interface FlowParticle {
  x: number;
  y: number;
  hue: "sky" | "emerald" | "rose";
  speed: number;
  offset: number;
}

function createFlowParticles(): FlowParticle[] {
  const rng = createSeededRng(4207);
  const hues: FlowParticle["hue"][] = ["sky", "sky", "emerald", "emerald", "rose"];
  const particles: FlowParticle[] = [];
  for (let i = 0; i < 44; i++) {
    particles.push({
      x: rng(),
      y: rng(),
      hue: hues[i % hues.length] ?? "sky",
      speed: 0.7 + rng() * 0.6,
      offset: rng() * Math.PI * 2,
    });
  }
  return particles;
}

function drawFlowField(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  particles: FlowParticle[],
) {
  const phase = t * 0.00028;
  const steps = 16;
  const stepLen = 10;

  ctx.lineWidth = 1.1;
  ctx.lineCap = "round";

  for (const p of particles) {
    const driftX = (p.x + phase * 0.08 * p.speed + Math.sin(phase + p.offset) * 0.04) % 1;
    const driftY = (p.y + Math.cos(phase * 0.8 + p.offset) * 0.04 + 1) % 1;
    let px = driftX * w;
    let py = driftY * h;

    const rgb =
      p.hue === "emerald"
        ? "52, 211, 153"
        : p.hue === "rose"
          ? "251, 113, 133"
          : "56, 189, 248";

    const baseAlpha = p.hue === "rose" ? 0.075 : 0.1;
    ctx.strokeStyle = `rgba(${rgb}, ${baseAlpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(px, py);

    for (let s = 0; s < steps; s++) {
      const nx = px * 0.0032;
      const ny = py * 0.0032;
      const angle =
        Math.sin(nx + phase) * Math.PI +
        Math.cos(ny - phase * 0.8) * Math.PI * 0.65;
      px += Math.cos(angle) * stepLen;
      py += Math.sin(angle) * stepLen;
      ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
}

function sampleHeightmap(x: number, y: number, phase: number): number {
  return (
    Math.sin(x * 0.0055 + phase) * 0.5 +
    Math.cos(y * 0.0065 - phase * 0.75) * 0.45 +
    Math.sin((x - y) * 0.0038 + phase * 0.45) * 0.35
  );
}

function drawContourDrift(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
) {
  const cell = 26;
  const cols = Math.ceil(w / cell) + 1;
  const rows = Math.ceil(h / cell) + 1;
  const phase = t * 0.00032;

  const field = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      field[r * cols + c] = sampleHeightmap(c * cell, r * cell, phase);
    }
  }

  const levels = [
    { threshold: -0.55, color: "rgba(56, 189, 248, 0.07)" },
    { threshold: -0.15, color: "rgba(56, 189, 248, 0.09)" },
    { threshold: 0.25, color: "rgba(52, 211, 153, 0.095)" },
    { threshold: 0.65, color: "rgba(245, 158, 11, 0.07)" },
  ];

  ctx.lineWidth = 1;

  for (const level of levels) {
    ctx.strokeStyle = level.color;
    ctx.beginPath();

    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const x0 = c * cell;
        const y0 = r * cell;
        const v0 = field[r * cols + c] ?? 0;
        const v1 = field[r * cols + (c + 1)] ?? 0;
        const v2 = field[(r + 1) * cols + (c + 1)] ?? 0;
        const v3 = field[(r + 1) * cols + c] ?? 0;

        const pts: [number, number][] = [];
        const th = level.threshold;

        if ((v0 < th) !== (v1 < th)) {
          const mu = (th - v0) / (v1 - v0 || 1e-6);
          pts.push([x0 + mu * cell, y0]);
        }
        if ((v1 < th) !== (v2 < th)) {
          const mu = (th - v1) / (v2 - v1 || 1e-6);
          pts.push([x0 + cell, y0 + mu * cell]);
        }
        if ((v2 < th) !== (v3 < th)) {
          const mu = (th - v3) / (v2 - v3 || 1e-6);
          pts.push([x0 + mu * cell, y0 + cell]);
        }
        if ((v3 < th) !== (v0 < th)) {
          const mu = (th - v0) / (v3 - v0 || 1e-6);
          pts.push([x0, y0 + mu * cell]);
        }

        if (pts.length >= 2 && pts[0] && pts[1]) {
          ctx.moveTo(pts[0][0], pts[0][1]);
          ctx.lineTo(pts[1][0], pts[1][1]);
        }
        if (pts.length === 4 && pts[2] && pts[3]) {
          ctx.moveTo(pts[2][0], pts[2][1]);
          ctx.lineTo(pts[3][0], pts[3][1]);
        }
      }
    }
    ctx.stroke();
  }
}

interface BeaconNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rgb: string;
}

function createBeaconNodes(): BeaconNode[] {
  const rng = createSeededRng(9181);
  const palette = [
    "56, 189, 248", // Sky
    "52, 211, 153", // Emerald
    "251, 113, 133", // Rose
    "245, 158, 11", // Amber
  ];
  const nodes: BeaconNode[] = [];
  for (let i = 0; i < 30; i++) {
    nodes.push({
      x: rng(),
      y: rng(),
      vx: (rng() - 0.5) * 0.000018,
      vy: (rng() - 0.5) * 0.000018,
      rgb: palette[i % palette.length] ?? "56, 189, 248",
    });
  }
  return nodes;
}

function drawConstellation(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  nodes: BeaconNode[],
) {
  const maxDist = Math.min(200, Math.max(120, Math.min(w, h) * 0.28));
  const coords = nodes.map((n) => {
    const px = (((n.x + n.vx * t) % 1) + 1) % 1;
    const py = (((n.y + n.vy * t) % 1) + 1) % 1;
    return { x: px * w, y: py * h, rgb: n.rgb };
  });

  ctx.lineWidth = 0.85;
  for (let i = 0; i < coords.length; i++) {
    const a = coords[i];
    if (!a) continue;
    for (let j = i + 1; j < coords.length; j++) {
      const b = coords[j];
      if (!b) continue;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const dist = Math.hypot(dx, dy);
      if (dist < maxDist) {
        const alpha = (1 - dist / maxDist) * 0.11;
        ctx.strokeStyle = `rgba(148, 163, 184, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
  }

  for (const pt of coords) {
    ctx.fillStyle = `rgba(${pt.rgb}, 0.24)`;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 1.8, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawPulseHorizon(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
) {
  const anchors = [
    { x: w * 0.2, y: h * 0.3, rgb: "251, 113, 133", speed: 0.00018 },
    { x: w * 0.54, y: h * 0.56, rgb: "56, 189, 248", speed: 0.00014 },
    { x: w * 0.82, y: h * 0.34, rgb: "52, 211, 153", speed: 0.00016 },
  ];

  const maxRadius = Math.max(w, h) * 0.65;
  const ringCount = 5;

  ctx.lineWidth = 1;
  for (const anchor of anchors) {
    for (let i = 0; i < ringCount; i++) {
      const progress = ((t * anchor.speed + i / ringCount) % 1 + 1) % 1;
      const radius = 18 + progress * maxRadius;
      const fade = Math.sin(progress * Math.PI);
      const alpha = fade * 0.095;

      ctx.strokeStyle = `rgba(${anchor.rgb}, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(anchor.x, anchor.y, radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = `rgba(${anchor.rgb}, 0.2)`;
    ctx.beginPath();
    ctx.arc(anchor.x, anchor.y, 2.4, 0, Math.PI * 2);
    ctx.fill();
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
