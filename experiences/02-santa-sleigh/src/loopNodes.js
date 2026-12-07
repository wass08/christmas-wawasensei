// Loop-aware time helpers shared by every animated site (JS and TSL).
// When ?loop is absent they are the identity, so the live experience is unchanged.
//   rad(w)   : angular rate for sin(t * w)       (number or TSL node)
//   cyc(r)   : cycle rate for fract(t * r)        (number or TSL node)
//   drift(uTime, [vx, vy, vz]) : noise scroll offset (vec3 node), a closed circle in loop mode
import { float, max, round, sin, cos, vec3 } from 'three/tsl';
import { parseLoop, snapRad, snapCycles, driftBasis, TAU } from './loopMath.js';

export const LOOP_T = typeof location !== 'undefined' ? parseLoop(location.search) : 0;

export function rad(w) {
  if (!LOOP_T) return w;
  if (typeof w === 'number') return snapRad(w, LOOP_T);
  return max(round(w.mul(LOOP_T / TAU)), 1.0).mul(TAU / LOOP_T);
}

export function cyc(r) {
  if (!LOOP_T) return r;
  if (typeof r === 'number') return snapCycles(r, LOOP_T);
  return max(round(r.mul(LOOP_T)), 1.0).div(LOOP_T);
}

export function drift(uTime, v) {
  const b = driftBasis(v, LOOP_T);
  if (!b) return vec3(uTime.mul(v[0]), uTime.mul(v[1]), uTime.mul(v[2]));
  const a = sin(uTime.mul(b.W)).mul(b.R);
  const c = float(1).sub(cos(uTime.mul(b.W))).mul(b.R);
  return vec3(...b.d).mul(a).add(vec3(...b.p).mul(c));
}
