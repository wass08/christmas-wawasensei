// Flight logic in 3D, pure JS (no three) so it can be unit-tested in node.
//
// Only the leader (Rudolph) is driven. Its positions go into a Trail; every other body
// (reindeer pairs, sleigh) samples the trail at a fixed arc-length distance behind the head,
// so the team flies exactly where the leader flew, like carriages on a rail.
// The leader follows either a cinematic spline (enter, cross, leave) or a steering
// controller that chases the pointer with a minimum airspeed and a turn-rate limit.

export class Trail {
  constructor(keep) { this.keep = keep; this.p = []; this.s = []; }
  get head() { return this.p[this.p.length - 1]; }

  reset(x, y, z, dx, dy, dz) {
    const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
    this.p.length = this.s.length = 0;
    const n = 60, L = this.keep + 2;
    for (let i = 0; i <= n; i++) {
      const b = L * (1 - i / n);
      this.p.push([x - dx * b, y - dy * b, z - dz * b]); this.s.push((L * i) / n);
    }
  }

  push(x, y, z) {
    const n = this.p.length;
    if (!n) { this.reset(x, y, z, 1, 0, 0); return; }
    const q = this.p[n - 1], d = Math.hypot(x - q[0], y - q[1], z - q[2]);
    if (d < 1e-6) return;
    if (n > 1 && this.s[n - 1] - this.s[n - 2] < 0.03) {
      const r = this.p[n - 2];
      this.p[n - 1] = [x, y, z]; this.s[n - 1] = this.s[n - 2] + Math.hypot(x - r[0], y - r[1], z - r[2]);
    } else { this.p.push([x, y, z]); this.s.push(this.s[n - 1] + d); }
    const sHead = this.s[this.s.length - 1];
    let cut = 0;
    while (cut < this.s.length - 2 && this.s[cut + 1] < sHead - this.keep - 2) cut++;
    if (cut > 64) { this.p.splice(0, cut); this.s.splice(0, cut); }
  }

  // Point at arc distance d behind the head. Extrapolates past the tail.
  sample(d, out = [0, 0, 0]) {
    const s = this.s, P = this.p, n = s.length, t = s[n - 1] - d;
    if (t <= s[0]) {
      const a = P[0], b = P[1], l = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) || 1, o = s[0] - t;
      for (let i = 0; i < 3; i++) out[i] = a[i] + ((a[i] - b[i]) / l) * o;
      return out;
    }
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] < t) lo = m; else hi = m; }
    const f = (t - s[lo]) / (s[hi] - s[lo] || 1);
    for (let i = 0; i < 3; i++) out[i] = P[lo][i] + (P[hi][i] - P[lo][i]) * f;
    return out;
  }
}

// Centripetal Catmull-Rom through 3D points, arc-length parametrised.
export class Spline {
  constructor(pts, samplesPerSeg = 64) {
    const ext = (a, b) => a.map((v, i) => 2 * v - b[i]);
    const P = [ext(pts[0], pts[1]), ...pts, ext(pts.at(-1), pts.at(-2))];
    this.p = []; this.s = [];
    let s = 0;
    for (let k = 1; k < P.length - 2; k++) {
      for (let j = k === 1 ? 0 : 1; j <= samplesPerSeg; j++) {
        const q = cr(P[k - 1], P[k], P[k + 1], P[k + 2], j / samplesPerSeg);
        if (this.p.length) { const r = this.p.at(-1); s += Math.hypot(q[0] - r[0], q[1] - r[1], q[2] - r[2]); }
        this.p.push(q); this.s.push(s);
      }
    }
    this.length = s;
  }
  at(dist, out = [0, 0, 0]) {
    const s = this.s, n = s.length, t = Math.min(Math.max(dist, 0), this.length);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] < t) lo = m; else hi = m; }
    const f = (t - s[lo]) / (s[hi] - s[lo] || 1);
    for (let i = 0; i < 3; i++) out[i] = this.p[lo][i] + (this.p[hi][i] - this.p[lo][i]) * f;
    return out;
  }
}

function cr(p0, p1, p2, p3, u) {
  const d = (a, b) => Math.max(Math.pow(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), 0.5), 1e-4);
  const t0 = 0, t1 = d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
  const t = t1 + (t2 - t1) * u;
  const L = (a, b, ta, tb) => a.map((v, i) => ((tb - t) / (tb - ta)) * v + ((t - ta) / (tb - ta)) * b[i]);
  const A1 = L(p0, p1, t0, t1), A2 = L(p1, p2, t1, t2), A3 = L(p2, p3, t2, t3);
  return L(L(A1, A2, t0, t2), L(A2, A3, t1, t3), t1, t2);
}

// ---------------------------------------------------------------------------
// Cinematic passes in world units (camera near z = +26 looking toward -z; rooftops up to
// y ~ 6; the moon sits up-right in the distance). Each pass is extended at both ends
// along its tangents so the team starts and ends well outside the frame / deep in fog.
// `w` scales x for the aspect ratio (1 at 16:9).
// ---------------------------------------------------------------------------
export const PASSES = [
  // across the sky in front of the moon, banking gently
  { name: 'moon', pts: [[-34, 18, 10], [-16, 21, 7.5], [2, 24, 5], [17.5, 26.5, 3], [36, 29.5, -1]] },
  // emerges from deep fog far right, swings toward camera and passes close on the left
  { name: 'flyby', pts: [[26, 26, -58], [15, 24, -36], [3, 21, -14], [-6, 19.5, 4], [-24, 19, 14]] },
  // dives over the rooftops from the right, skims the village, climbs out left
  { name: 'swoop', pts: [[36, 28, -16], [17, 19, -12], [0, 14.5, -9], [-15, 17, -5], [-36, 26, 0]] },
  // comes from behind the camera and flies away toward the moon, into the fog
  { name: 'away', pts: [[-12, 21, 34], [-6, 21, 14], [2, 22, -8], [9, 25, -40], [18, 30, -90]] },
];

export function passSpline(pass, w, tail) {
  const W = pass.pts.map(([x, y, z]) => [x * w, y, z]);
  const unit = (a, b) => { const d = a.map((v, i) => v - b[i]), l = Math.hypot(...d) || 1; return d.map((v) => v / l); };
  const dIn = unit(W[0], W[1]), dOut = unit(W.at(-1), W.at(-2));
  const start = W[0].map((v, i) => v + dIn[i] * 3);
  const end = W.at(-1).map((v, i) => v + dOut[i] * (tail + 4));
  const sp = new Spline([start, ...W, end]);
  sp.dirIn = dIn.map((v) => -v);
  return sp;
}

// Leave the frame from the current state (pointer went idle): keep the heading, curve
// to the side we're facing and climb away into the distance.
export function exitSpline(p, dir, w, tail) {
  const side = dir[0] >= 0 ? 1 : -1;
  const p1 = p.map((v, i) => v + dir[i] * 6);
  const p2 = [side * 22 * w, Math.max(p[1] + 3, 21), Math.min(p[2], 0) - 12];
  const p3 = [side * 40 * w, Math.max(p[1] + 6, 25), Math.min(p[2], 0) - 26];
  const end = [p3[0] + side * (tail + 8), p3[1] + 3, p3[2] - 8];
  return new Spline([p, p1, p2, p3, end]);
}

// Steering in 3D: rotate the velocity direction toward the target at a limited rate,
// keep a minimum airspeed. Near the target it keeps circling instead of stopping.
export class Chaser {
  constructor() { this.p = [0, 0, 0]; this.v = [1, 0, 0]; this.speed = 8; }
  set(p, dir, speed) { this.p = [...p]; const l = Math.hypot(...dir) || 1; this.v = dir.map((x) => x / l); this.speed = speed; }
  step(dt, target, opt = {}) {
    const { minSpeed = 7, maxSpeed = 20, maxTurn = 1.6, floor = -Infinity } = opt;
    const to = target.map((v, i) => v - this.p[i]), dist = Math.hypot(...to) || 1e-6;
    const want = to.map((v) => v / dist);
    const dot = Math.max(-1, Math.min(1, want[0] * this.v[0] + want[1] * this.v[1] + want[2] * this.v[2]));
    const ang = Math.acos(dot), turn = Math.min(ang, maxTurn * dt * (dist < 3 ? 0.7 : 1));
    if (ang > 1e-5) {
      const s = Math.sin(ang);
      let nv;
      if (s < 1e-4) nv = [this.v[0] + 0.01, this.v[1] + 0.02, this.v[2]];   // exactly opposite: nudge
      else { const k = turn / ang, a = Math.sin((1 - k) * ang) / s, b = Math.sin(k * ang) / s; nv = this.v.map((v, i) => v * a + want[i] * b); }
      const l = Math.hypot(...nv) || 1; this.v = nv.map((x) => x / l);
    }
    const vs = Math.min(maxSpeed, Math.max(minSpeed, 4 + dist * 0.9));
    this.speed += (vs - this.speed) * (1 - Math.exp(-dt * 1.4));
    if (this.p[1] < floor && this.v[1] < 0.25) {             // soft floor over the rooftops
      this.v[1] += (0.25 - this.v[1]) * (1 - Math.exp(-dt * 3 * Math.min(1, floor - this.p[1])));
      const l = Math.hypot(...this.v); this.v = this.v.map((x) => x / l);
    }
    for (let i = 0; i < 3; i++) this.p[i] += this.v[i] * this.speed * dt;
  }
}
