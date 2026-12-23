// The first mate's calm listening (docs/renderer.md, "The character"): some
// people feel unwell watching it spin, so while it listens the rings stand
// still in their rest pose and only their light moves, in a slow breath.
// Every other state moves as it always has. The painter (./firstmatePainter)
// draws the rings at CALM_REST and lights them from here:
//
// - The rings' light rises from off to full in no less than riseS and falls
//   back in no less than fallS, so nothing flashes however fast a key arrives.
// - The slow breath: the rings' light rises to breathMax and back once every
//   breathS seconds, counted from when listening began.
//
// The phone draws the same rules (ios/Infinitary/InfinitaryApp/CharacterCalm.swift),
// from the same numbers.

export const CALM = {
  /** Seconds the rings' light takes, at least, from off to full. */
  riseS: 1.2,
  /** Seconds the rings' light takes, at least, from full to off. */
  fallS: 2.4,
  /** The slow breath: one breath every this many seconds... */
  breathS: 6,
  /** ...at most this much ring light. */
  breathMax: 0.35,
} as const;

/** The rings' rest angles while listening (outer, inner): outer point up, inner flat side up. */
export const CALM_REST: readonly [number, number] = [0, Math.PI / 6];

/** The inner ring takes this share of the outer ring's light. */
const INNER_SHARE = 0.85;

/** One frame's step of a light toward where it is going, bounded by the fade rates. */
export function fadeToward(from: number, target: number, dt: number): number {
  const step = target - from;
  return from + Math.max(-dt / CALM.fallS, Math.min(dt / CALM.riseS, step));
}

/** The slow breath's ring light, `sinceS` seconds after listening began. */
export function breathTarget(sinceS: number): number {
  return CALM.breathMax * (0.5 - 0.5 * Math.cos((sinceS / CALM.breathS) * 2 * Math.PI));
}

/** The rings' light while listening. */
export type CalmLights = {
  /** The rings' own light, 0..1. */
  ring: number;
  /** When listening began, ms on the stage clock, and whether it was listening last frame. */
  listenAt: number;
  wasListening: boolean;
};

export function createCalmLights(): CalmLights {
  return { ring: 0, listenAt: 0, wasListening: false };
}

/** Step the rings' light once a frame: `now` in ms on the stage clock, `dt` in seconds. */
export function stepCalmLights(c: CalmLights, listening: boolean, dt: number, now: number): void {
  if (listening && !c.wasListening) c.listenAt = now;
  c.wasListening = listening;
  c.ring = fadeToward(c.ring, listening ? breathTarget((now - c.listenAt) / 1000) : 0, dt);
}

/** The light on ring `ri` (0 outer, 1 inner). */
export function ringLight(c: CalmLights, ri: number): number {
  return c.ring * (ri === 0 ? 1 : INNER_SHARE);
}

type Rgb = readonly [number, number, number] | readonly number[];

/** The lit rings: a soft wide stroke under a bright thin one, by each ring's light and the flat morph `f`. */
export function drawRingLight(
  ctx: CanvasRenderingContext2D,
  c: CalmLights,
  rings: readonly (readonly number[])[],
  pts: readonly (readonly number[])[],
  f: number,
  wide: Rgb,
  core: Rgb,
  scale: number,
): void {
  const rgba = (col: Rgb, a: number) =>
    `rgba(${Math.round(col[0] as number)},${Math.round(col[1] as number)},${Math.round(col[2] as number)},${a})`;
  ctx.save();
  ctx.lineJoin = "round";
  rings.forEach((ring, ri) => {
    const L = Math.min(1, ringLight(c, ri)) * f;
    if (L < 0.02) return;
    const path = () => {
      ctx.beginPath();
      ring.forEach((v, k) => {
        const p = pts[v] as readonly number[];
        if (k === 0) ctx.moveTo(p[0] as number, p[1] as number);
        else ctx.lineTo(p[0] as number, p[1] as number);
      });
      ctx.closePath();
    };
    for (const [width, col, a] of [
      [7, wide, 0.2 * L],
      [3.2, wide, 0.34 * L],
      [1.5, core, Math.min(1, 0.95 * L)],
    ] as const) {
      ctx.lineWidth = width * scale;
      ctx.strokeStyle = rgba(col, a);
      path();
      ctx.stroke();
    }
  });
  ctx.restore();
}
