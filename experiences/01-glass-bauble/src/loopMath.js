// Pure loop math (no three.js import, unit-testable in node).
// With ?loop=T every animation must repeat exactly every T seconds. Rates are snapped
// to whole cycles per loop, and the simulation runs on fixed 1/60 s steps so that
// "one period" is an exact number of steps.

export const STEP = 1 / 60;
const TAU = Math.PI * 2;

/** ?loop -> period in seconds (0 = off). Bare ?loop = 10 s; clamped to 2-120 s; whole steps. */
export function parseLoop(search) {
  const q = new URLSearchParams(search);
  if (!q.has('loop')) return 0;
  const v = Number(q.get('loop'));
  const s = Number.isFinite(v) && v > 0 ? v : 10;
  return Math.round(Math.min(120, Math.max(2, s)) / STEP) * STEP;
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

/** Step index (may be negative during pre-roll) folded into [0, steps). */
export function wrapStep(k, steps) {
  return ((k % steps) + steps) % steps;
}
