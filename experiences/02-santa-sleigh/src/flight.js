// Flight logic in 3D, pure JS (no three) so it can be unit-tested in node.
//
// Only the leader (Rudolph) is driven. Its positions go into a Trail; every other body
// (reindeer pairs, sleigh) samples the trail at a fixed arc-length distance behind the head,
// so the team flies exactly where the leader flew, like carriages on a rail.
// The leader follows either a cinematic spline (enter, cross, leave) or a steering
// controller that chases the pointer with a minimum airspeed and a turn-rate limit.

export class Trail {
  constructor(keep, knotStep = 0.25) {
    this.keep = keep;
    this.knotStep = knotStep;
    this.p = [];
    this.s = [];
    this.kp = [];
    this.ks = [];
    this.nextKnotS = 0;
  }
  get head() { return this.p[this.p.length - 1]; }

  reset(x, y, z, dx, dy, dz) {
    const l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
    this.p.length = this.s.length = 0;
    this.kp.length = this.ks.length = 0;
    const step = this.knotStep;
    const n = Math.max(60, Math.ceil((this.keep + 4) / step));
    const L = n * step;
    for (let i = 0; i <= n; i++) {
      const s = i * step;
      const b = L - s;
      const pt = [x - dx * b, y - dy * b, z - dz * b];
      this.p.push(pt);
      this.s.push(s);
      this.kp.push([pt[0], pt[1], pt[2]]);
      this.ks.push(s);
    }
    this.nextKnotS = L + step;
  }

  push(x, y, z) {
    const n = this.p.length;
    if (!n) { this.reset(x, y, z, 1, 0, 0); return; }
    const q = this.p[n - 1];
    const d = Math.hypot(x - q[0], y - q[1], z - q[2]);
    if (d < 1e-6) return;
    const sPrev = this.s[n - 1];
    const sHead = sPrev + d;
    this.p.push([x, y, z]);
    this.s.push(sHead);

    // Freeze evenly-spaced knots on the fixed arc-length grid (never shifts older knots).
    while (this.nextKnotS <= sHead + 1e-9) {
      const f = Math.min(1, Math.max(0, (this.nextKnotS - sPrev) / d));
      this.kp.push([
        q[0] + (x - q[0]) * f,
        q[1] + (y - q[1]) * f,
        q[2] + (z - q[2]) * f,
      ]);
      this.ks.push(this.nextKnotS);
      this.nextKnotS += this.knotStep;
    }

    const minKeepS = sHead - (this.keep + 4);
    let cut = 0;
    while (cut < this.s.length - 4 && this.s[cut + 1] < minKeepS) cut++;
    if (cut > 64) { this.p.splice(0, cut); this.s.splice(0, cut); }

    let kcut = 0;
    while (kcut < this.ks.length - 4 && this.ks[kcut + 1] < minKeepS) kcut++;
    if (kcut > 32) { this.kp.splice(0, kcut); this.ks.splice(0, kcut); }
  }

  // Evaluate C1 cubic Hermite over the fixed-spacing knots plus live head.
  _eval(d, outPos, outTan) {
    const sHead = this.s[this.s.length - 1];
    const head = this.p[this.p.length - 1];
    const kp = this.kp, ks = this.ks;
    const km = kp.length;
    const hasExtra = km > 0 && (sHead - ks[km - 1]) > 1e-5;
    const total = hasExtra ? km + 1 : km;
    const getP = (i) => (i < km ? kp[i] : head);
    const getS = (i) => (i < km ? ks[i] : sHead);

    const t = sHead - d;
    if (d <= 0 && outPos && !outTan) {
      outPos[0] = head[0]; outPos[1] = head[1]; outPos[2] = head[2];
      return;
    }

    if (t <= getS(0)) {
      const a = getP(0), b = getP(1);
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const l = Math.hypot(dx, dy, dz) || 1;
      const o = getS(0) - t;
      if (outPos) {
        outPos[0] = a[0] - (dx / l) * o;
        outPos[1] = a[1] - (dy / l) * o;
        outPos[2] = a[2] - (dz / l) * o;
      }
      if (outTan) { outTan[0] = dx / l; outTan[1] = dy / l; outTan[2] = dz / l; }
      return;
    }

    const tc = Math.min(t, sHead);
    let lo = 0, hi = total - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (getS(mid) < tc) lo = mid; else hi = mid;
    }

    const p1 = getP(lo), p2 = getP(hi);
    const s1 = getS(lo), s2 = getS(hi);
    const h = Math.max(s2 - s1, 1e-6);
    const u = Math.min(1, Math.max(0, (tc - s1) / h));

    // Catmull-Rom / finite-difference tangents at lo and hi (C1 across all knots,
    // including smoothly as the live head advances and freezes a new knot).
    let m1x, m1y, m1z;
    if (lo === 0) {
      m1x = (p2[0] - p1[0]) / h;
      m1y = (p2[1] - p1[1]) / h;
      m1z = (p2[2] - p1[2]) / h;
    } else {
      const p0 = getP(lo - 1), s0 = getS(lo - 1);
      const inv = 1 / Math.max(s2 - s0, 1e-6);
      m1x = (p2[0] - p0[0]) * inv;
      m1y = (p2[1] - p0[1]) * inv;
      m1z = (p2[2] - p0[2]) * inv;
    }

    let m2x, m2y, m2z;
    if (hi === total - 1) {
      // Smooth head tangent: use chord over at least ~0.25 m behind head so micro-steps don't jitter.
      let refIdx = hi - 1;
      while (refIdx > 0 && s2 - getS(refIdx) < this.knotStep * 0.85) refIdx--;
      const pr = getP(refIdx), sr = getS(refIdx);
      const inv = 1 / Math.max(s2 - sr, 1e-6);
      m2x = (p2[0] - pr[0]) * inv;
      m2y = (p2[1] - pr[1]) * inv;
      m2z = (p2[2] - pr[2]) * inv;
    } else {
      const p3 = getP(hi + 1), s3 = getS(hi + 1);
      const inv = 1 / Math.max(s3 - s1, 1e-6);
      m2x = (p3[0] - p1[0]) * inv;
      m2y = (p3[1] - p1[1]) * inv;
      m2z = (p3[2] - p1[2]) * inv;
    }

    const u2 = u * u, u3 = u2 * u;
    if (outPos) {
      if (d <= 0) {
        outPos[0] = head[0]; outPos[1] = head[1]; outPos[2] = head[2];
      } else {
        const h00 = 2 * u3 - 3 * u2 + 1;
        const h10 = (u3 - 2 * u2 + u) * h;
        const h01 = -2 * u3 + 3 * u2;
        const h11 = (u3 - u2) * h;
        outPos[0] = h00 * p1[0] + h10 * m1x + h01 * p2[0] + h11 * m2x;
        outPos[1] = h00 * p1[1] + h10 * m1y + h01 * p2[1] + h11 * m2y;
        outPos[2] = h00 * p1[2] + h10 * m1z + h01 * p2[2] + h11 * m2z;
      }
    }
    if (outTan) {
      const dh00 = (6 * u2 - 6 * u) / h;
      const dh10 = 3 * u2 - 4 * u + 1;
      const dh01 = (-6 * u2 + 6 * u) / h;
      const dh11 = 3 * u2 - 2 * u;
      let tx = dh00 * p1[0] + dh10 * m1x + dh01 * p2[0] + dh11 * m2x;
      let ty = dh00 * p1[1] + dh10 * m1y + dh01 * p2[1] + dh11 * m2y;
      let tz = dh00 * p1[2] + dh10 * m1z + dh01 * p2[2] + dh11 * m2z;
      const tl = Math.hypot(tx, ty, tz) || 1;
      outTan[0] = tx / tl; outTan[1] = ty / tl; outTan[2] = tz / tl;
    }
  }

  // Point at arc distance d behind the head. Extrapolates past the tail.
  sample(d, out = [0, 0, 0]) {
    this._eval(d, out, null);
    return out;
  }

  // Smooth unit forward tangent at arc distance d behind the head.
  tangent(d, out = [0, 0, 0]) {
    this._eval(Math.max(0, d), null, out);
    return out;
  }

  // Smooth curvature vector dT/ds at arc distance d behind the head.
  // Uses a symmetric tangent window when d >= span, and a clean trailing window near the head.
  curvature(d, span = 0.9, out = [0, 0, 0]) {
    const dAhead = Math.max(0, d - span);
    const dBehind = dAhead + span * 2;
    const tA = [0, 0, 0], tB = [0, 0, 0];
    this._eval(dAhead, null, tA);
    this._eval(dBehind, null, tB);
    const inv = 1 / Math.max(dBehind - dAhead, 1e-4);
    out[0] = (tA[0] - tB[0]) * inv;
    out[1] = (tA[1] - tB[1]) * inv;
    out[2] = (tA[2] - tB[2]) * inv;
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
    const n = this.p.length;
    const u = (a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const l = Math.hypot(dx, dy, dz) || 1;
      return [dx / l, dy / l, dz / l];
    };
    this.dirIn = n > 1 ? u(this.p[0], this.p[Math.min(4, n - 1)]) : [1, 0, 0];
    this.dirOut = n > 1 ? u(this.p[Math.max(0, n - 5)], this.p[n - 1]) : [1, 0, 0];
  }
  at(dist, out = [0, 0, 0]) {
    const s = this.s, n = s.length, t = Math.min(Math.max(dist, 0), this.length);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] < t) lo = m; else hi = m; }
    const f = (t - s[lo]) / (s[hi] - s[lo] || 1);
    for (let i = 0; i < 3; i++) out[i] = this.p[lo][i] + (this.p[hi][i] - this.p[lo][i]) * f;
    return out;
  }
  // Like at(), but extrapolates smoothly along dirIn / dirOut beyond [0, length].
  atExt(dist, out = [0, 0, 0]) {
    if (dist < 0) {
      const a = this.p[0], d = this.dirIn;
      out[0] = a[0] + d[0] * dist;
      out[1] = a[1] + d[1] * dist;
      out[2] = a[2] + d[2] * dist;
      return out;
    }
    if (dist > this.length) {
      const a = this.p[this.p.length - 1], d = this.dirOut, ex = dist - this.length;
      out[0] = a[0] + d[0] * ex;
      out[1] = a[1] + d[1] * ex;
      out[2] = a[2] + d[2] * ex;
      return out;
    }
    return this.at(dist, out);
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
// Cinematic passes in world units (camera at z = +38 looking toward -z; rooftops up to
// y ~ 7; the moon sits up-right in the distance). Every pass starts AND ends well
// outside the view frustum for the entire team.
// `w` scales x for the aspect ratio (1 at 16:9).
// ---------------------------------------------------------------------------
export const PASSES = [
  // across the sky in front of the moon, banking gently
  { name: 'moon', pts: [[-34, 18, 10], [-16, 21, 7.5], [2, 24, 5], [17.5, 26.5, 3], [36, 29.5, -1]] },
  // emerges from far right distance, swings toward camera and passes close on the left
  { name: 'flyby', pts: [[56, 27, -34], [26, 24.5, -24], [4, 21.5, -10], [-8, 19.5, 6], [-26, 19, 15]] },
  // dives over the rooftops from the right, skims the village, climbs out left
  { name: 'swoop', pts: [[46, 30, -16], [20, 19.5, -12], [0, 14.5, -9], [-16, 17, -5], [-38, 26, 0]] },
  // comes from behind the camera and flies away past the moon, climbing out upper-right
  { name: 'away', pts: [[-14, 19, 36], [-6, 20.5, 14], [6, 23, -8], [24, 29, -26], [60, 42, -40]] },
];

export function passSpline(pass, w, tail) {
  const W = pass.pts.map(([x, y, z]) => [x * w, y, z]);
  const unit = (a, b) => { const d = a.map((v, i) => v - b[i]), l = Math.hypot(...d) || 1; return d.map((v) => v / l); };
  const dIn = unit(W[0], W[1]), dOut = unit(W.at(-1), W.at(-2));
  const start = W[0].map((v, i) => v + dIn[i] * 6);
  const end = W.at(-1).map((v, i) => v + dOut[i] * (tail + 10));
  const sp = new Spline([start, ...W, end]);
  sp.dirIn = dIn.map((v) => -v);
  sp.dirOut = dOut;
  return sp;
}

// Leave the frame from the current state (pointer went idle): keep the exact heading
// (C1-continuous), then curve monotonically out to the facing side and climb away.
export function exitSpline(p, dir, w, tail) {
  const dl = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const d = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
  const side = Math.abs(d[0]) > 0.2 ? (d[0] >= 0 ? 1 : -1) : (p[0] >= 0 ? 1 : -1);
  const p1 = [p[0] + d[0] * 7, Math.max(p[1] + d[1] * 7, 16), p[2] + d[2] * 7];
  const x2 = side * Math.max(side * p1[0] + 14, 24 * w);
  const y2 = Math.max(p1[1] + 2.5, 21);
  const z2 = Math.min(p1[2] - 4, -6);
  const p2 = [x2, y2, z2];
  const x3 = side * Math.max(side * x2 + 18, 44 * w);
  const y3 = Math.max(y2 + 3.5, 25);
  const z3 = z2 - 12;
  const p3 = [x3, y3, z3];
  const end = [x3 + side * (tail + 14), y3 + 3, z3 - 6];
  return new Spline([p, p1, p2, p3, end]);
}

// Steering in 3D: yaw+pitch flight controller with speed-dependent turn radius,
// smooth angular-rate envelope, pitch cap (never loops vertically over the poles),
// and a soft rooftop floor / sky ceiling cushion.
export class Chaser {
  constructor() {
    this.p = [0, 0, 0];
    this.v = [1, 0, 0];
    this.speed = 8;
    this.yawRate = 0;
    this.pitchRate = 0;
  }
  set(p, dir, speed) {
    this.p = [...p];
    const l = Math.hypot(...dir) || 1;
    this.v = dir.map((x) => x / l);
    this.speed = speed;
    this.yawRate = 0;
    this.pitchRate = 0;
  }
  step(dt, target, opt = {}) {
    const {
      minSpeed = 7,
      maxSpeed = 16,
      maxTurn = 1.45,
      minRadius = 5.8,
      maxLatAccel = 13.0,
      floor = -Infinity,
      ceiling = Infinity,
      maxPitch = 0.44, // ~25 deg climb/dive cap
    } = opt;

    const toX = target[0] - this.p[0];
    const toY = target[1] - this.p[1];
    const toZ = target[2] - this.p[2];
    const dist = Math.hypot(toX, toY, toZ) || 1e-6;
    const wx = toX / dist, wy = toY / dist, wz = toZ / dist;

    const curPitch = Math.asin(Math.max(-0.999, Math.min(0.999, this.v[1])));
    const curYaw = Math.atan2(this.v[2], this.v[0]);

    // Desired yaw (horizontal heading)
    const hDist = Math.hypot(wx, wz);
    let dYaw = 0;
    if (hDist > 1e-4) {
      const wantYaw = Math.atan2(wz, wx);
      dYaw = Math.atan2(Math.sin(wantYaw - curYaw), Math.cos(wantYaw - curYaw));
      // Target directly behind: pick a consistent horizontal turn side
      if (Math.abs(dYaw) > Math.PI - 1e-3) dYaw = Math.PI;
    }

    // Desired pitch with soft rooftop floor & sky ceiling cushions
    let minP = -maxPitch, maxP = maxPitch;
    if (Number.isFinite(floor) && this.p[1] < floor + 5.5) {
      const tf = Math.min(1, Math.max(0, (floor + 5.5 - this.p[1]) / 5.5));
      minP = -maxPitch * (1 - tf) + 0.34 * tf * tf;
    }
    if (Number.isFinite(ceiling) && this.p[1] > ceiling - 5.5) {
      const tc = Math.min(1, Math.max(0, (this.p[1] - (ceiling - 5.5)) / 5.5));
      maxP = maxPitch * (1 - tc) - 0.34 * tc * tc;
    }
    if (minP > maxP) { const mid = (minP + maxP) * 0.5; minP = maxP = mid; }
    const wantPitch = Math.max(minP, Math.min(maxP, Math.asin(Math.max(-1, Math.min(1, wy)))));
    const dPitch = wantPitch - curPitch;

    // Speed-dependent yaw turn rate: never tighter than minRadius and bounded lateral accel.
    const radiusCap = this.speed / Math.max(minRadius, 1);
    const accelCap = maxLatAccel / Math.max(this.speed, 1);
    const orbitRelax = dist < 3.5 ? 0.78 + 0.22 * (dist / 3.5) : 1;
    const effMaxYaw = Math.min(maxTurn, radiusCap, accelCap) * orbitRelax;

    const wantYawRate = Math.max(-effMaxYaw, Math.min(effMaxYaw, dYaw / Math.max(dt, 1 / 240)));
    this.yawRate += (wantYawRate - this.yawRate) * (1 - Math.exp(-dt * 10));
    const stepYaw = Math.abs(this.yawRate * dt) > Math.abs(dYaw) ? dYaw : this.yawRate * dt;

    const maxPitchRate = 0.65; // ~37 deg/s: silky climbs and dives
    const wantPitchRate = Math.max(-maxPitchRate, Math.min(maxPitchRate, dPitch / Math.max(dt, 1 / 240)));
    this.pitchRate += (wantPitchRate - this.pitchRate) * (1 - Math.exp(-dt * 8));
    const stepPitch = Math.abs(this.pitchRate * dt) > Math.abs(dPitch) ? dPitch : this.pitchRate * dt;

    const newYaw = curYaw + stepYaw;
    const newPitch = Math.max(-maxPitch, Math.min(maxPitch, curPitch + stepPitch));
    const cp = Math.cos(newPitch);
    this.v[0] = cp * Math.cos(newYaw);
    this.v[1] = Math.sin(newPitch);
    this.v[2] = cp * Math.sin(newYaw);

    const dot = Math.max(-1, Math.min(1, wx * this.v[0] + wy * this.v[1] + wz * this.v[2]));
    const align = Math.max(0, dot);
    const vs = Math.min(maxSpeed, Math.max(minSpeed, minSpeed + dist * 0.55 * (0.2 + 0.8 * align)));
    this.speed += (vs - this.speed) * (1 - Math.exp(-dt * 1.8));

    this.p[0] += this.v[0] * this.speed * dt;
    this.p[1] += this.v[1] * this.speed * dt;
    this.p[2] += this.v[2] * this.speed * dt;
    if (Number.isFinite(floor) && this.p[1] < floor) this.p[1] = floor;
  }
}
