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

export interface FlowParticle {
  x: number;
  y: number;
  hue: "sky" | "emerald" | "rose";
  speed: number;
  offset: number;
}

export function createFlowParticles(): FlowParticle[] {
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

export function drawFlowField(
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

export function drawContourDrift(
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

export interface BeaconNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rgb: string;
}

export function createBeaconNodes(): BeaconNode[] {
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

export function drawConstellation(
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

export function drawPulseHorizon(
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
