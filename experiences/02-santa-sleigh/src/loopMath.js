// Pure loop maths (no three.js import, unit-testable in node).
// With ?loop=T every animation repeats exactly every T seconds: rates are snapped to whole
// cycles per loop and the simulation runs on fixed 1/60 s steps, so one period is an exact
// number of steps (T = 20 s -> 1200 steps).

export const STEP = 1 / 60;
export const TAU = Math.PI * 2;

/** ?loop -> period in seconds (0 = off). Bare ?loop = 20 s; clamped to 12-120 s; whole steps. */
export function parseLoop(search) {
  const q = new URLSearchParams(search);
  if (!q.has('loop')) return 0;
  const v = Number(q.get('loop'));
  const s = Number.isFinite(v) && v > 0 ? v : 20;
  return Math.round(Math.min(120, Math.max(12, s)) / STEP) * STEP;
}

/** Angular rate (rad/s, as in sin(t * w)) snapped to the nearest whole number (>= 1) of cycles per T. */
export function snapRad(w, T) {
  if (!T) return w;
  const W = TAU / T;
  return Math.max(1, Math.round(w / W)) * W;
}

/** Cycle rate (cycles/s, as in fract(t * r)) snapped to a whole number (>= 1) of cycles per T. */
export function snapCycles(r, T) {
  if (!T) return r;
  return Math.max(1, Math.round(r * T)) / T;
}

/** Same, but to an even number (>= 2) of cycles per T (alternating accents stay periodic). */
export function snapCyclesEven(r, T) {
  if (!T) return r;
  return Math.max(2, 2 * Math.round((r * T) / 2)) / T;
}

/** Audio frequency (Hz) snapped to the 1/T grid so a sustained oscillator is phase-periodic. */
export function snapHz(f, T) {
  if (!T) return f;
  return Math.max(1, Math.round(f * T)) / T;
}

/** Step index (any integer) folded into [0, steps). */
export function wrapStep(k, steps) {
  return ((k % steps) + steps) % steps;
}

/**
 * Offset of a noise sample that "scrolls" at velocity v (units/s). Off: v * t (unchanged).
 * Loop: the sample travels a closed circle of radius |v| / W (same speed and heading at t = 0),
 * so the noise returns exactly to its start after T.
 */
export function driftBasis(v, T) {
  const s = Math.hypot(v[0], v[1], v[2]);
  if (!T || s < 1e-12) return null;
  const W = TAU / T;
  const d = v.map((x) => x / s);
  // perpendicular: horizontal if possible
  let p = [d[2], 0, -d[0]];
  let pl = Math.hypot(...p);
  if (pl < 1e-6) { p = [1, 0, 0]; pl = 1; }
  p = p.map((x) => x / pl);
  return { W, R: s / W, d, p };
}

export function driftAt(v, T, t) {
  const b = driftBasis(v, T);
  if (!b) return v.map((x) => x * t);
  const a = Math.sin(b.W * t) * b.R, c = (1 - Math.cos(b.W * t)) * b.R;
  return [0, 1, 2].map((i) => b.d[i] * a + b.p[i] * c);
}
