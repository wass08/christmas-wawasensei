// Pure-JS physics for the hanging bauble (no three.js import, unit-testable in node).
//
// BaubleRig: ornament centre hanging from a stretchy ribbon (bungee: pulls when
// stretched, goes slack when compressed) tied to a fixed anchor far above.
// SnowSim:  snow-globe flakes in the ornament's local frame, driven by the
// inertial acceleration of the ornament (shake -> flurry), colliding with the
// inner glass and the snow ground, settling and being kicked back up.

export const G = 9.8;

export class BaubleRig {
  constructor({
    anchorY = 9.0,       // anchor height above the rest centre
    attach = 1.2,        // distance from centre to the ribbon attachment (loop)
    k = 60,              // ribbon stiffness (per unit mass)
    ropeDamping = 3.2,   // damping along the ribbon while taut
    airDrag = 0.18,      // linear air drag
    maxPull = 0.9       // max drag distance from the rest position
  } = {}) {
    Object.assign(this, { anchorY, attach, k, ropeDamping, airDrag, maxPull });
    // rest length so that equilibrium sits exactly at the origin
    this.restLen = anchorY - attach - G / k;
    this.p = [0, 0, 0];
    this.v = [0, 0, 0];
    this.a = [0, 0, 0];           // last acceleration (for inertial forces on snow)
    this.grabbed = false;
    this.grabTarget = [0, 0, 0];
    this.taut = true;
    this.stretch = 0;
  }

  /** Ribbon direction (unit, from attachment toward anchor) and current length. */
  rope() {
    const ax = -this.p[0], ay = this.anchorY - (this.p[1] + this.attach), az = -this.p[2];
    const len = Math.hypot(ax, ay, az) || 1e-6;
    return { dir: [ax / len, ay / len, az / len], len };
  }

  grab(target) { this.grabbed = true; this.setGrabTarget(target); }
  setGrabTarget([x, y, z]) {
    // soft limit: the ribbon gets progressively tauter instead of hitting a wall
    const d = Math.hypot(x, y, z);
    const s = d > 1e-6 ? (this.maxPull * Math.tanh(d / this.maxPull)) / d : 1;
    this.grabTarget = [x * s, y * s, z * s];
  }
  release() { this.grabbed = false; }
  /** A quick downward yank on the ball (click without drag). */
  tug(strength = 1) {
    this.v[1] -= 4.6 * strength;
    this.v[0] += (Math.random() - 0.5) * 0.6 * strength;
    this.v[2] += (Math.random() - 0.5) * 0.4 * strength;
  }

  step(dt, wind = [0, 0, 0]) {
    const sub = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / sub;
    const v0 = [...this.v];
    for (let i = 0; i < sub; i++) this._sub(h, wind);
    for (let j = 0; j < 3; j++) this.a[j] = (this.v[j] - v0[j]) / Math.max(dt, 1e-6);
  }

  _sub(h, wind) {
    const f = [wind[0], -G + wind[1], wind[2]];
    if (this.grabbed) {
      // critically-damped spring to the pointer (hand is much stronger than the ribbon)
      const kg = 260, cg = 2 * Math.sqrt(kg);
      for (let j = 0; j < 3; j++) f[j] += kg * (this.grabTarget[j] - this.p[j]) - cg * this.v[j];
      f[1] += G; // the hand also carries the weight
    } else {
      const { dir, len } = this.rope();
      this.stretch = len - this.restLen;
      this.taut = this.stretch > 0;
      if (this.taut) {
        const vr = this.v[0] * dir[0] + this.v[1] * dir[1] + this.v[2] * dir[2];
        const mag = this.k * this.stretch - this.ropeDamping * vr;
        if (mag > 0) for (let j = 0; j < 3; j++) f[j] += mag * dir[j];
      }
      for (let j = 0; j < 3; j++) f[j] -= this.airDrag * this.v[j];
    }
    for (let j = 0; j < 3; j++) { this.v[j] += f[j] * h; this.p[j] += this.v[j] * h; }
  }
}

// ---------------------------------------------------------------------------

export class SnowSim {
  /**
   * @param {object} o
   * @param {number} o.count         number of flakes
   * @param {(x:number,z:number)=>number} o.snowHeight  ground height in local frame
   * @param {number} o.radius        max flake-centre distance from origin (inner glass)
   * @param {()=>number} o.rng       seeded RNG in [0,1)
   */
  constructor({ count = 900, snowHeight, radius = 0.9, rng = Math.random, airborne = 160 } = {}) {
    this.n = count;
    this.snowHeight = snowHeight;
    this.radius = radius;
    this.rng = rng;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.size = new Float32Array(count);
    this.phase = new Float32Array(count);
    this.settled = new Uint8Array(count);
    this.fall = new Float32Array(count).fill(1);   // per-flake fall-speed multiplier (glitter sinks faster)
    this.resp = new Float32Array(count).fill(1);   // per-flake response to shaking / eddies
    this.shake = 0;               // decaying turbulence energy (0..~3)
    this.time = 0;
    this.ambientTarget = airborne; // flakes kept gently falling while calm
    for (let i = 0; i < count; i++) {
      this.size[i] = 0.004 + rng() * rng() * 0.011;
      this.phase[i] = rng() * Math.PI * 2;
      if (i < airborne) this._spawnInAir(i, true); else this._settleRandom(i);
    }
  }

  get airborneCount() { let c = 0; for (let i = 0; i < this.n; i++) c += this.settled[i] ? 0 : 1; return c; }

  _spawnInAir(i, anywhere) {
    const r = this.rng;
    let x, y, z;
    do {
      x = (r() * 2 - 1) * this.radius; z = (r() * 2 - 1) * this.radius;
      y = anywhere ? -0.35 + r() * 1.2 : 0.6 + r() * 0.25;
    } while (x * x + y * y + z * z > this.radius * this.radius * 0.96 || y < this.snowHeight(x, z) + 0.02);
    const k = i * 3;
    this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
    this.vel[k] = 0; this.vel[k + 1] = -0.03; this.vel[k + 2] = 0;
    this.settled[i] = 0;
  }

  _settleRandom(i) {
    const r = this.rng;
    let x, z, y;
    do {
      x = (r() * 2 - 1) * 0.85; z = (r() * 2 - 1) * 0.85; y = this.snowHeight(x, z);
    } while (x * x + y * y + z * z > this.radius * this.radius * 0.97);
    const k = i * 3;
    this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
    this.vel[k] = this.vel[k + 1] = this.vel[k + 2] = 0;
    this.settled[i] = 1;
  }

  /**
   * @param {number} dt
   * @param {number[]} gLocal    world gravity expressed in the LOCAL frame (|g| = 9.8)
   * @param {number[]} accLocal  ornament acceleration expressed in the LOCAL frame (m/s^2)
   */
  step(dt, gLocal = [0, -G, 0], accLocal = [0, 0, 0]) {
    this.time += dt;
    const t = this.time;
    const gm = Math.hypot(gLocal[0], gLocal[1], gLocal[2]) || 1;
    const dx = gLocal[0] / gm, dy = gLocal[1] / gm, dz = gLocal[2] / gm;   // "down" in local frame
    const dev = Math.hypot(accLocal[0], accLocal[1], accLocal[2]);          // shake magnitude
    this.shake = Math.min(4, this.shake * Math.exp(-dt / 2.8) + Math.max(0, dev - 1.5) * dt * 0.9);

    const FALL = 0.08;        // calm fall accel (m/s^2): terminal ~ 4.5 cm/s with the drag below
    const SHAKE = 0.11;       // response to the ornament acceleration (inertial pseudo-force)
    const drag = Math.exp(-dt * 1.8);
    const R = this.radius, R2 = R * R;
    const sw = 0.05 + this.shake * 0.35; // swirl strength
    const kick = Math.max(0, dev - 4.0);
    const ix = -accLocal[0], iy = -accLocal[1], iz = -accLocal[2];          // inertial force dir

    for (let i = 0; i < this.n; i++) {
      const k = i * 3;
      let x = this.pos[k], y = this.pos[k + 1], z = this.pos[k + 2];

      if (this.settled[i]) {
        // shaken hard enough -> launched off the ground
        if (kick > 0 && this.rng() < Math.min(1, kick * dt * 0.8)) {
          this.settled[i] = 0;
          const up = 0.35 + this.rng() * 0.9 + kick * 0.04;
          this.vel[k] = (this.rng() - 0.5) * 0.8 + ix * 0.03;
          this.vel[k + 1] = up;
          this.vel[k + 2] = (this.rng() - 0.5) * 0.8 + iz * 0.03;
          this.pos[k + 1] = y + 0.01;
        }
        continue;
      }

      let vx = this.vel[k], vy = this.vel[k + 1], vz = this.vel[k + 2];
      // calm gravity part along the local gravity direction + shake part
      const fm = this.fall[i] * FALL, rs = this.resp[i] * SHAKE;
      const ax = dx * fm + ix * rs;
      const ay = dy * fm + iy * rs;
      const az = dz * fm + iz * rs;
      // swirling eddies (curl-ish, cheap)
      const ph = this.phase[i];
      const ex = Math.sin(y * 4.1 + t * 0.9 + ph) - Math.sin(z * 3.3 - t * 0.7);
      const ey = Math.sin(z * 3.7 + t * 0.8) * 0.6 - Math.sin(x * 3.1 + t * 1.1 + ph) * 0.6;
      const ez = Math.sin(x * 3.9 - t * 0.6 + ph) - Math.sin(y * 3.5 + t * 0.75);
      // a big rotating vortex while shaken
      const vort = this.shake * 0.25;
      vx += (ax + ex * sw - z * vort) * dt;
      vy += (ay + ey * sw * 0.7) * dt;
      vz += (az + ez * sw + x * vort) * dt;
      vx *= drag; vy *= drag; vz *= drag;
      x += vx * dt; y += vy * dt; z += vz * dt;

      // inner glass
      const d2 = x * x + y * y + z * z;
      if (d2 > R2) {
        const d = Math.sqrt(d2), nx = x / d, ny = y / d, nz = z / d;
        x = nx * R; y = ny * R; z = nz * R;
        const vn = vx * nx + vy * ny + vz * nz;
        if (vn > 0) { vx -= 1.5 * vn * nx; vy -= 1.5 * vn * ny; vz -= 1.5 * vn * nz; }
      }
      // ground
      const gh = this.snowHeight(x, z);
      if (y < gh) {
        y = gh;
        const speed = Math.hypot(vx, vy, vz);
        if (speed < 0.12 && this.shake < 1.2) {
          this.settled[i] = 1; vx = vy = vz = 0;
        } else {
          vy = Math.abs(vy) * 0.35; vx *= 0.7; vz *= 0.7;
        }
      }
      // ground push-up can leave the sphere near the rim: re-project
      const e2 = x * x + y * y + z * z;
      if (e2 > R2) { const e = Math.sqrt(e2) / R; x /= e; y /= e; z /= e; }
      this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
      this.vel[k] = vx; this.vel[k + 1] = vy; this.vel[k + 2] = vz;
    }

    // keep a gentle ambient snowfall going when calm
    if (this.shake < 0.3) {
      const deficit = this.ambientTarget - this.airborneCount;
      if (deficit > 0) {
        const spawn = Math.min(deficit, Math.ceil(dt * 30));
        for (let s = 0; s < spawn; s++) {
          const i = Math.floor(this.rng() * this.n);
          if (this.settled[i]) this._spawnInAir(i, false);
        }
      }
    }
  }
}
