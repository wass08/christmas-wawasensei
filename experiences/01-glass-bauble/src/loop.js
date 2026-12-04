// Seamless-loop support (?loop=T). Every time-driven expression in the scene goes through
// these helpers. With the loop off they are the identity, so the normal page is unchanged.
import { float, floor, max, sin, cos, vec3 } from 'three/tsl';
import { parseLoop, snapRad, snapCycles, STEP } from './loopMath.js';

export { STEP };
export const LOOP = typeof location === 'undefined' ? 0 : parseLoop(location.search);
export const STEPS = LOOP ? Math.round(LOOP / STEP) : 0;
const TAU = Math.PI * 2;
const W = LOOP ? TAU / LOOP : 0;

/** Angular rate for sin(t * w): snapped to whole cycles per loop. */
export const rad = (w) => snapRad(w, LOOP);
/** Cycle rate for fract(t * r): snapped to whole cycles per loop. */
export const cyc = (r) => snapCycles(r, LOOP);
/** TSL angular-rate node (e.g. a per-instance random rate), snapped on the GPU. */
export const radNode = (w) => (LOOP ? max(float(1), floor(w.div(W).add(0.5))).mul(W) : w);

/**
 * Noise-space drift. Normally a straight line (axis * t * speed). In loop mode the same speed
 * follows a circle in the (axis, side) plane, so noise sampled along it returns to its start.
 */
export function drift(t, speed, axis = 'y', side = 'x') {
  const unit = (k) => vec3(k === 'x' ? 1 : 0, k === 'y' ? 1 : 0, k === 'z' ? 1 : 0);
  if (!LOOP) return unit(axis).mul(t.mul(speed));
  const R = speed / W, th = t.mul(W);
  return unit(axis).mul(sin(th).mul(R)).add(unit(side).mul(float(1).sub(cos(th)).mul(R)));
}

/**
 * Fairy-light show programs (chase / twinkle / rise / alternate) normally cross-fade on a 28 s
 * cycle. In short loops that would mean a program change every 2.5 s, so the loop holds one
 * program (default twinkle). &lights=cycle forces the full show compressed into the loop;
 * &lights=chase|twinkle|rise|alternate picks a held program.
 */
const PROGRAMS = { chase: 0.5, twinkle: 1.5, rise: 2.5, alternate: 3.5 };
const lightsParam = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('lights');
export const LIGHT_HOLD = !LOOP ? null
  : lightsParam === 'cycle' ? null
  : PROGRAMS[lightsParam] ?? (LOOP >= 20 ? null : PROGRAMS.twinkle);
export const LIGHT_CYCLE_RATE = cyc(1 / 28);

/**
 * &pull=S (loop mode only): a scripted, deterministic pull of the globe every loop, starting
 * S seconds into the period: 0.55 s eased drag down-left, 0.35 s hold, release. The flurry it
 * triggers is analytic (each flake flies a closed path back to its own resting spot before
 * the period ends), and the springs are pre-rolled through many pulls, so the loop stays exact.
 */
const pullParam = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('pull');
export const PULL_IN = 0.55, PULL_HOLD = 0.35;
export const PULL = LOOP && pullParam !== null ? (((Number(pullParam) || 0) % LOOP) + LOOP) % LOOP : null;
export const PULL_RELEASE = PULL === null ? null : (PULL + PULL_IN + PULL_HOLD) % LOOP;
/** Pull offset from rest (world units, ribbon-rig frame): down-left and slightly toward camera. */
export const PULL_TARGET = [-0.42, -0.47, 0.2];
