// One continuous shot for ?loop (pure maths, no three.js; unit-tested in node).
//
// No cuts: the camera follows a closed C2 path (periodic cubic spline through a few poses, phase
// u = t / T), so position, look target and FOV have continuous velocity and acceleration
// everywhere, including across the wrap. The team flies ONE pass along HERO_PATH: out of the
// distant fog behind the right-hand hills, a dive that skims the star of the big tree, then a
// banking turn toward the camera and out past the left edge. Frame 0 is the empty village.

/** Path of Rudolph (world metres, designed at 16:9). x spreads about the tree for other aspects. */
export const TREE_X = 5;
export const HERO_PATH = [
  [88, 30, -58],        // beyond the right edge of the frame (the line behind it stays off-frame)
  [52, 27.5, -50],
  [26, 22.2, -41],
  [5.5, 18.6, -30.4],   // skims the star of the big tree (star top ~ y 18.4 at x 5, z -30)
  [-5, 19.5, -20],
  [-11, 17, -6],
  [-15, 17.5, 6],
  [-26, 19, 15],
  [-44, 21, 19],
];
export const heroPoints = (w) => HERO_PATH.map(([x, y, z]) => [TREE_X + (x - TREE_X) * w, y, z]);
/** Index in HERO_PATH of the point that skims the star. */
export const SKIM = 3;

/**
 * Camera poses on the loop phase u in [0, 1). Interpolated by a periodic C2 cubic spline, so the
 * last frame flows into frame 0 exactly like any other pair of frames.
 */
export const CAM_KEYS = [
  { u: 0.00, pos: [7.0, 23.5, 40.0], look: [4.0, 11.5, -30], fov: 40.0 },   // establishing: village + tree
  { u: 0.20, pos: [7.5, 23.0, 38.0], look: [10.0, 15.0, -34], fov: 33.0 },  // lean + zoom toward the entry
  { u: 0.42, pos: [5.0, 22.0, 34.0], look: [4.5, 17.0, -29], fov: 28.0 },   // hero: tight on the star as they skim it
  { u: 0.60, pos: [2.0, 20.0, 32.0], look: [-1.0, 15.5, -16], fov: 36.0 },  // widen as they come at us and bank
  { u: 0.78, pos: [1.0, 20.5, 34.0], look: [-2.0, 14.0, -18], fov: 41.0 },  // wide as they leave, then home
];

/**
 * Vertical lens for the loop on narrow frames. responsiveFov keeps the full 16:9 width (a 75 deg
 * vertical lens at 9:16, the village tiny under a sky); the loop keeps sqrt(aspect / 1.6) of it
 * instead, so 4:5 and 9:16 cuts get a closer, taller frame (54 / 63 deg for a 40 deg base lens).
 */
export function loopFov(baseFov, aspect) {
  const a = Math.max(0.4, aspect || 16 / 9);
  if (a >= 1.6) return baseFov;
  const th = Math.tan((baseFov * Math.PI) / 360) * 1.6 * Math.sqrt(a / 1.6);
  return Math.min((2 * Math.atan(th / a) * 180) / Math.PI, 75);
}

/** Quintic smootherstep (C2: zero velocity and acceleration at both ends). */
export function smoother(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

// integral of smoother(0, 1, x) from 0 to x
const G = (x) => (x <= 0 ? 0 : x >= 1 ? x - 0.5 : x * x * x * x * (x * (x - 3) + 2.5));

/**
 * Leader arc length at loop time t: speed v1 on the approach, easing (smootherstep, C2) to v2 over
 * [a, a + D]. P = { s0, v1, v2, a, D }. Linear in (s0, v1, v2), so the plan solves for them.
 */
export const arcAt = (P, t) => P.s0 + P.v1 * t + (P.v2 - P.v1) * P.D * G((t - P.a) / P.D);
export const speedAt = (P, t) => P.v1 + (P.v2 - P.v1) * smoother(P.a, P.a + P.D, t);
/** Coefficients of (s0, v1, v2) in arcAt(P, t). */
export const arcBasis = (P, t) => { const g = P.D * G((t - P.a) / P.D); return [1, t - g, g]; };

/** Solve the 3x3 system A x = b (Cramer). */
export function solve3(A, b) {
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
    - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(A);
  return [0, 1, 2].map((c) => det(A.map((row, r) => row.map((v, j) => (j === c ? b[r] : v)))) / d);
}

/** Smooth 0 -> 1 -> 0 window: rises over [a0, a1], falls over [b0, b1] (C2). */
export const window2 = (x, a0, a1, b0, b1) => smoother(a0, a1, x) * (1 - smoother(b0, b1, x));

/**
 * Periodic (period 1) C2 cubic interpolating spline through (us[i], ys[i]), us strictly increasing
 * in [0, 1). Returns f(u) with f(u + 1) = f(u); f.d(u) is the derivative.
 */
export function periodicSpline(us, ys) {
  const n = us.length;
  const h = us.map((u, i) => (i < n - 1 ? us[i + 1] - u : us[0] + 1 - u));
  // second derivatives M (cyclic tridiagonal system, dense solve: n is tiny)
  const A = Array.from({ length: n }, () => new Array(n + 1).fill(0));
  for (let i = 0; i < n; i++) {
    const ip = (i - 1 + n) % n, inx = (i + 1) % n;
    const hp = h[ip], hi = h[i];
    A[i][ip] += hp / 6;
    A[i][i] += (hp + hi) / 3;
    A[i][inx] += hi / 6;
    A[i][n] = (ys[inx] - ys[i]) / hi - (ys[i] - ys[ip]) / hp;
  }
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
    }
  }
  const M = A.map((row, i) => row[n] / row[i]);
  const seg = (u) => {
    const x = u - Math.floor(u);
    let i = n - 1;
    for (let j = 0; j < n - 1; j++) if (x >= us[j] && x < us[j + 1]) { i = j; break; }
    let a = x - us[i];
    if (a < 0) a += 1;
    return { i, a, j: (i + 1) % n, hi: h[i] };
  };
  const f = (u) => {
    const { i, a, j, hi } = seg(u);
    const b = hi - a;
    return (M[i] * b * b * b + M[j] * a * a * a) / (6 * hi)
      + (ys[i] / hi - (M[i] * hi) / 6) * b + (ys[j] / hi - (M[j] * hi) / 6) * a;
  };
  f.d = (u) => {
    const { i, a, j, hi } = seg(u);
    const b = hi - a;
    return (-M[i] * b * b + M[j] * a * a) / (2 * hi) - (ys[i] / hi - (M[i] * hi) / 6) + (ys[j] / hi - (M[j] * hi) / 6);
  };
  return f;
}

/** Base camera path from CAM_KEYS: (u) -> { pos, look, fov }, all periodic C2 in u. */
export function cameraPath(keys = CAM_KEYS) {
  const us = keys.map((k) => k.u);
  const ch = (get) => periodicSpline(us, keys.map(get));
  const P = [0, 1, 2].map((i) => ch((k) => k.pos[i]));
  const L = [0, 1, 2].map((i) => ch((k) => k.look[i]));
  const F = ch((k) => k.fov);
  return (u) => ({ pos: P.map((f) => f(u)), look: L.map((f) => f(u)), fov: F(u) });
}
