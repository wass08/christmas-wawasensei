// Pure JS distance-based emitter & ribbon ring math (no Three.js) for unit testing.
// Emits evenly by distance travelled so particle density is independent of frame rate
// and never shows gaps or bursts on frame hitches, and resets cleanly on pass switches.

export class DistanceEmitter {
  constructor(spacing = 0.25, maxPerStep = 48, maxJump = 14) {
    this.spacing = Math.max(1e-3, spacing);
    this.maxPerStep = maxPerStep;
    this.maxJump = maxJump;
    this.hasPrev = false;
    this.px = 0; this.py = 0; this.pz = 0;
    this.pt = 0;
    this.carry = 0;
  }

  reset() {
    this.hasPrev = false;
    this.carry = 0;
  }

  // Advance from previous position to (x, y, z) at time t; invoke cb(ex, ey, ez, et, vx, vy, vz)
  // for each evenly spaced emission point along the travelled segment.
  step(x, y, z, t, cb) {
    if (!this.hasPrev) {
      this.px = x; this.py = y; this.pz = z; this.pt = t;
      this.hasPrev = true;
      this.carry = 0;
      return 0;
    }
    const dx = x - this.px;
    const dy = y - this.py;
    const dz = z - this.pz;
    const dist = Math.hypot(dx, dy, dz);
    const dt = Math.max(t - this.pt, 1e-4);

    // Guard against unannounced teleports (never draw a streak across the sky)
    if (dist > this.maxJump || !Number.isFinite(dist)) {
      this.px = x; this.py = y; this.pz = z; this.pt = t;
      this.carry = 0;
      return 0;
    }
    if (dist < 1e-5) {
      this.pt = t;
      return 0;
    }

    const vx = dx / dt, vy = dy / dt, vz = dz / dt;
    let emitted = 0;
    let d = this.spacing - this.carry;
    while (d <= dist && emitted < this.maxPerStep) {
      const f = d / dist;
      const ex = this.px + dx * f;
      const ey = this.py + dy * f;
      const ez = this.pz + dz * f;
      const et = this.pt + (t - this.pt) * f;
      cb(ex, ey, ez, et, vx, vy, vz);
      d += this.spacing;
      emitted++;
    }
    if (emitted >= this.maxPerStep) {
      this.carry = 0;
    } else {
      this.carry = dist - (d - this.spacing);
    }

    this.px = x; this.py = y; this.pz = z; this.pt = t;
    return emitted;
  }
}

// Fixed-capacity zero-allocation ribbon history ring (stores x, y, z, birthTime, sideX, sideY, sideZ).
export class RibbonHistory {
  constructor(capacity = 88, minStep = 0.22, maxJump = 14) {
    this.capacity = capacity;
    this.minStep = minStep;
    this.maxJump = maxJump;
    this.data = new Float32Array(capacity * 7);
    this.head = 0;
    this.count = 0;
    this.lastX = 0; this.lastY = 0; this.lastZ = 0;
  }

  reset() {
    this.head = 0;
    this.count = 0;
  }

  // Push a sample (returns true if a new ring slot was appended, false if only live tip updated)
  push(x, y, z, t, sx, sy, sz) {
    if (this.count === 0) {
      this._write(0, x, y, z, t, sx, sy, sz);
      this.head = 0;
      this.count = 1;
      this.lastX = x; this.lastY = y; this.lastZ = z;
      return true;
    }
    const dist = Math.hypot(x - this.lastX, y - this.lastY, z - this.lastZ);
    if (dist > this.maxJump || !Number.isFinite(dist)) {
      this.reset();
      return this.push(x, y, z, t, sx, sy, sz);
    }
    if (dist >= this.minStep) {
      this.head = (this.head + 1) % this.capacity;
      if (this.count < this.capacity) this.count++;
      this._write(this.head, x, y, z, t, sx, sy, sz);
      this.lastX = x; this.lastY = y; this.lastZ = z;
      return true;
    }
    // Keep the newest tip pinned tightly to the moving runner between distance samples
    this._write(this.head, x, y, z, t, sx, sy, sz);
    return false;
  }

  _write(slot, x, y, z, t, sx, sy, sz) {
    const o = slot * 7;
    const d = this.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = t;
    d[o + 4] = sx; d[o + 5] = sy; d[o + 6] = sz;
  }

  // Read the i-th point from oldest (0) to newest (count - 1) into out[7]
  getOffset(i) {
    const oldest = this.count < this.capacity ? 0 : (this.head + 1) % this.capacity;
    return ((oldest + i) % this.capacity) * 7;
  }
}
