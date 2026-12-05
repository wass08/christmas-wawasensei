// Flight logic, pure JS (no three) so it can be unit-tested in node.
//
// The team is a chain: only the leader (Rudolph) is driven. It writes its positions into a
// Trail, and every other body (reindeer pairs, sleigh) samples that trail at a fixed
// arc-length distance behind the head. So every body flies exactly where the leader flew,
// like carriages on a rail: the chain bends smoothly, never cuts corners, never bunches.
//
// The leader is driven either by an auto spline (cinematic passes that enter, cross and
// leave the screen) or by a steering controller that chases the pointer with a minimum
// airspeed and a turn-rate limit, so it carves arcs and circles the cursor instead of stopping.

// ---------------------------------------------------------------------------
// Trail: polyline of head positions with cumulative arc length
// ---------------------------------------------------------------------------
export class Trail {
  constructor(keep) {
    this.keep = keep; // arc length to keep behind the head
    this.x = []; this.y = []; this.s = [];
  }
  get head() { const n = this.x.length - 1; return { x: this.x[n], y: this.y[n] }; }
  get length() { const n = this.s.length; return n ? this.s[n - 1] - this.s[0] : 0; }

  // Clear and lay a straight trail behind (x, y), ending there, along direction (dx, dy).
  reset(x, y, dx, dy) {
    const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    this.x.length = this.y.length = this.s.length = 0;
    const n = 40, L = this.keep + 1;
    for (let i = 0; i <= n; i++) {
      const b = L * (1 - i / n);
      this.x.push(x - dx * b); this.y.push(y - dy * b); this.s.push(i ? (L * i) / n : 0);
    }
  }

  push(x, y) {
    const n = this.x.length;
    if (!n) { this.reset(x, y, 1, 0); return; }
    const d = Math.hypot(x - this.x[n - 1], y - this.y[n - 1]);
    if (d < 1e-5) return;
    // replace the newest point while segments are tiny, so the polyline stays well-conditioned
    if (n > 1 && this.s[n - 1] - this.s[n - 2] < 0.015) {
      const d2 = Math.hypot(x - this.x[n - 2], y - this.y[n - 2]);
      this.x[n - 1] = x; this.y[n - 1] = y; this.s[n - 1] = this.s[n - 2] + d2;
    } else {
      this.x.push(x); this.y.push(y); this.s.push(this.s[n - 1] + d);
    }
    // drop points far behind the tail
    const sHead = this.s[this.s.length - 1];
    let cut = 0;
    while (cut < this.s.length - 2 && this.s[cut + 1] < sHead - this.keep - 1) cut++;
    if (cut > 64) { this.x.splice(0, cut); this.y.splice(0, cut); this.s.splice(0, cut); }
  }

  // Point at arc distance d behind the head (d >= 0). Extrapolates past the tail end.
  sample(d, out = { x: 0, y: 0 }) {
    const n = this.s.length, target = this.s[n - 1] - d;
    if (target <= this.s[0]) {
      const ex = this.x[0] - this.x[1], ey = this.y[0] - this.y[1], el = Math.hypot(ex, ey) || 1;
      const over = this.s[0] - target;
      out.x = this.x[0] + (ex / el) * over; out.y = this.y[0] + (ey / el) * over; return out;
    }
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (this.s[m] < target) lo = m; else hi = m; }
    const seg = this.s[hi] - this.s[lo] || 1, f = (target - this.s[lo]) / seg;
    out.x = this.x[lo] + (this.x[hi] - this.x[lo]) * f;
    out.y = this.y[lo] + (this.y[hi] - this.y[lo]) * f;
    return out;
  }
}

// ---------------------------------------------------------------------------
// Spline: centripetal Catmull-Rom through points, arc-length parametrised
// ---------------------------------------------------------------------------
export class Spline {
  constructor(pts, samplesPerSeg = 48) {
    const P = [pts[0].map((v, i) => 2 * v - pts[1][i]), ...pts, pts.at(-1).map((v, i) => 2 * v - pts.at(-2)[i])];
    this.x = []; this.y = []; this.s = [];
    let s = 0;
    for (let k = 1; k < P.length - 2; k++) {
      for (let j = (k === 1 ? 0 : 1); j <= samplesPerSeg; j++) {
        const [x, y] = cr(P[k - 1], P[k], P[k + 1], P[k + 2], j / samplesPerSeg);
        if (this.x.length) s += Math.hypot(x - this.x.at(-1), y - this.y.at(-1));
        this.x.push(x); this.y.push(y); this.s.push(s);
      }
    }
    this.length = s;
  }
  at(dist, out = { x: 0, y: 0 }) {
    const s = this.s, n = s.length;
    const t = Math.min(Math.max(dist, 0), this.length);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] < t) lo = m; else hi = m; }
    const f = (t - s[lo]) / (s[hi] - s[lo] || 1);
    out.x = this.x[lo] + (this.x[hi] - this.x[lo]) * f;
    out.y = this.y[lo] + (this.y[hi] - this.y[lo]) * f;
    return out;
  }
}

function cr(p0, p1, p2, p3, u) {
  // centripetal (alpha = 0.5): no cusps or self-intersections inside a segment
  const d = (a, b) => Math.max(Math.pow(Math.hypot(b[0] - a[0], b[1] - a[1]), 0.5), 1e-4);
  const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
  const t = t1 + (t2 - t1) * u;
  const L = (a, b, ta, tb) => [0, 1].map((i) => ((tb - t) / (tb - ta)) * a[i] + ((t - ta) / (tb - ta)) * b[i]);
  const A1 = L(p0, p1, t0, t1), A2 = L(p1, p2, t1, t2), A3 = L(p2, p3, t2, t3);
  const B1 = L(A1, A2, t0, t2), B2 = L(A2, A3, t1, t3);
  return L(B1, B2, t1, t2);
}

// ---------------------------------------------------------------------------
// Cinematic passes. Points are in view-normalised coords: x in [-1, 1] across the width,
// y in [-1, 1] across the height. The first/last points sit just off-screen; the pass is
// then extended off-screen far enough for the whole team (incl. sleigh) to exit.
// ---------------------------------------------------------------------------
export const PASSES = [
  { name: 'moon',     pts: [[-1.0, -0.06], [-0.55, 0.12], [-0.05, 0.36], [0.42, 0.5], [1.0, 0.6]] },
  { name: 'swoop',    pts: [[1.0, 0.6], [0.55, 0.32], [0.08, -0.12], [-0.4, -0.02], [-1.0, 0.34]] },
  { name: 'wave',     pts: [[-1.0, -0.22], [-0.55, 0.08], [-0.1, -0.06], [0.38, 0.2], [1.0, 0.42]] },
  { name: 'glide',    pts: [[1.0, 0.14], [0.45, 0.4], [-0.15, 0.48], [-1.0, 0.28]] },
];

// World-space spline for a pass. halfW/halfH: half view size. tail: chain length to clear.
export function passSpline(pass, halfW, halfH, tail) {
  const W = pass.pts.map(([x, y]) => [x * halfW, y * halfH]);
  const a = W[0], b = W[1], z = W.at(-1), y = W.at(-2);
  const dirIn = norm(a[0] - b[0], a[1] - b[1]);    // pointing backwards, off-screen
  const dirOut = norm(z[0] - y[0], z[1] - y[1]);
  const lead = 1.2, exit = tail + 1.6;
  const start = [a[0] + dirIn[0] * lead, a[1] + dirIn[1] * lead];
  const end = [z[0] + dirOut[0] * exit, z[1] + dirOut[1] * exit];
  const sp = new Spline([start, ...W, end]);
  sp.dirIn = [-dirIn[0], -dirIn[1]];
  return sp;
}

// Exit path from the current flight state: keep the heading, curve gently toward the
// side we are facing, and leave the screen (used when the pointer goes idle).
export function exitSpline(x, y, hx, hy, halfW, halfH, tail) {
  const side = hx >= 0 ? 1 : -1;
  const p1 = [x + hx * 1.6, y + hy * 1.6];
  const ty = Math.min(Math.max(y + hy * 1.5, -0.15 * halfH), 0.55 * halfH);
  const p2 = [side * halfW * 0.75, ty + 0.1 * halfH];
  const p2x = side > 0 ? Math.max(p2[0], p1[0] + 1.5) : Math.min(p2[0], p1[0] - 1.5);
  const p3 = [side * (halfW + 1), ty + 0.22 * halfH];
  const end = [p3[0] + side * (tail + 1.6), p3[1] + 0.1 * halfH];
  return new Spline([[x, y], p1, [p2x, p2[1]], p3, end]);
}

const norm = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };

// ---------------------------------------------------------------------------
// Pointer chase: constant-ish airspeed, limited turn rate -> graceful arcs and orbits
// ---------------------------------------------------------------------------
export class Chaser {
  constructor() { this.x = 0; this.y = 0; this.heading = 0; this.turn = 0; this.speed = 2.4; }
  set(x, y, heading, speed) { this.x = x; this.y = y; this.heading = heading; this.speed = speed; this.turn = 0; }
  step(dt, tx, ty, opt = {}) {
    const { minSpeed = 1.9, maxSpeed = 6.0, maxTurn = 2.3, floor = -Infinity } = opt;
    const dx = tx - this.x, dy = ty - this.y, dist = Math.hypot(dx, dy);
    let diff = Math.atan2(dy, dx) - this.heading;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    // close to the cursor: don't try to hit it exactly, keep circling it
    const want = Math.max(-maxTurn, Math.min(maxTurn, diff * 2.6)) * (dist < 0.35 ? 0.6 : 1);
    this.turn += (want - this.turn) * (1 - Math.exp(-dt * 5));
    this.heading += this.turn * dt;
    const vs = Math.min(maxSpeed, Math.max(minSpeed, 1.4 + dist * 0.9));
    this.speed += (vs - this.speed) * (1 - Math.exp(-dt * 1.6));
    this.x += Math.cos(this.heading) * this.speed * dt;
    this.y += Math.sin(this.heading) * this.speed * dt;
    // soft floor (rooftops): pull the heading level/up when flying below it
    if (this.y < floor) {
      const up = Math.cos(this.heading) >= 0 ? 0.35 : Math.PI - 0.35;
      let dd = up - this.heading; dd = Math.atan2(Math.sin(dd), Math.cos(dd));
      this.heading += dd * (1 - Math.exp(-dt * 4 * Math.min(1, (floor - this.y) * 2)));
    }
  }
}
