// Pure JS cinematic camera rig & critically-damped spring controller (no Three.js).
//
// Each cinematic pass has a bespoke shot designed with the flight path:
//   - moon:  slow push-in + pan across the moonlit sky, village anchored below
//   - flyby: low foreground rooftop hero angle tilting up as the team bursts overhead
//   - swoop: sweeping crane-down + dolly-left following the dive over the plaza tree
//   - away:  close foreground sweep turning and tightening FOV to watch the team fly to the moon
//
// All camera motion is C1-continuous via cubic Hermite/Bezier splines + critically damped springs,
// with subtle organic handheld breathing and a terrain/obstacle clearance clamp.

export const STATIC_CAM_POS = [0, 19, 38];
export const STATIC_CAM_LOOK = [0, 19.5, -20];
export const STATIC_BASE_FOV = 38;

// Landmark coordinates (read-only reference to village layout in src/world.js)
export const VILLAGE_PLAZA = [5, 6, -30];
export const VILLAGE_CHURCH = [-15, 8, -50];

// Helper: clamp & smoothstep
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Quadratic / cubic Bezier evaluation for 3D points (C-infinity smooth on u in [0, 1])
function bezier3(pts, u, out = [0, 0, 0]) {
  const t = clamp(u, 0, 1);
  const s = 1 - t;
  if (pts.length === 2) {
    for (let i = 0; i < 3; i++) out[i] = s * pts[0][i] + t * pts[1][i];
  } else if (pts.length === 3) {
    const w0 = s * s, w1 = 2 * s * t, w2 = t * t;
    for (let i = 0; i < 3; i++) out[i] = w0 * pts[0][i] + w1 * pts[1][i] + w2 * pts[2][i];
  } else {
    const w0 = s * s * s, w1 = 3 * s * s * t, w2 = 3 * s * t * t, w3 = t * t * t;
    for (let i = 0; i < 3; i++) out[i] = w0 * pts[0][i] + w1 * pts[1][i] + w2 * pts[2][i] + w3 * pts[3][i];
  }
  return out;
}

function bezier1(vals, u) {
  const t = clamp(u, 0, 1);
  const s = 1 - t;
  if (vals.length === 2) return s * vals[0] + t * vals[1];
  if (vals.length === 3) return s * s * vals[0] + 2 * s * t * vals[1] + t * t * vals[2];
  return s * s * s * vals[0] + 3 * s * s * t * vals[1] + 3 * s * t * t * vals[2] + t * t * t * vals[3];
}

// Critically damped spring (Game Programming Gems 4 / Unity SmoothDamp).
// Smooth, overshoot-free, C1 continuous regardless of variable dt.
export function dampSpring(cur, vel, target, smoothTime, dt) {
  const st = Math.max(1e-4, smoothTime);
  const omega = 2 / st;
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const delta = cur - target;
  const temp = (vel + omega * delta) * dt;
  const nextVel = (vel - omega * temp) * exp;
  const nextCur = target + (delta + temp) * exp;
  return [nextCur, nextVel];
}

// Conservative terrain/rooftop/pine clearance floor for any foreground camera coordinate.
// Houses live in z <= 6 (roofs <= 8.5 m); pines in z <= 22 outside |x| < 16; open foreground bowl is z >= 18, |x| <= 15.
export function safeCameraPos(pos, out = [0, 0, 0]) {
  const z = clamp(pos[2], 18.5, 44);
  const maxX = z >= 22 ? 15.5 : 12.0;
  const x = clamp(pos[0], -maxX, maxX);
  // Terrain near foreground is ~[-1, +1]; stay well above terrain & any foreground rooftops
  const minY = z < 22 ? 11.0 : 10.5;
  const y = clamp(pos[1], minY, 28.0);
  out[0] = x;
  out[1] = y;
  out[2] = z;
  return out;
}

// Responsive base FOV (keeps horizontal framing consistent on narrower viewports)
export function responsiveFov(baseFov, aspect) {
  const a = Math.max(0.4, aspect || 16 / 9);
  if (a >= 1.6) return baseFov;
  const halfRad = (baseFov * 0.5 * Math.PI) / 180;
  const fov = (2 * Math.atan((Math.tan(halfRad) * 1.6) / a) * 180) / Math.PI;
  return Math.min(fov, 75);
}

// Bespoke cinematic shot definitions matching PASSES in src/flight.js.
// Every position stays strictly in the open foreground corridor (z >= 19.5, |x| <= 13, y >= 11)
// so the camera never clips houses/pines while framing both the sleigh and the village landmarks.
export const SHOTS = {
  moon: {
    // Slow push-in + pan tracking left-to-right across the moon with village anchored below
    pos: [[-6.5, 15.0, 38.5], [-2.0, 16.0, 35.0], [3.0, 17.2, 31.0]],
    look: [[-4.0, 17.5, -20.0], [2.5, 19.5, -20.0], [9.0, 21.5, -20.0]],
    fov: [38.0, 36.2, 34.5],
    trackWeight: 0.40,
    leadDist: 3.2,
    frameBias: [0.0, -2.0, 0.0],   // keeps team in upper third, glowing village in lower third
    release: [0.76, 0.95],
    posSmooth: 0.55,
    lookSmooth: 0.50,
    breathAmp: 0.22,
  },
  flyby: {
    // Low foreground rooftop angle tilting up as the team bursts out of the fog overhead
    pos: [[5.5, 11.4, 26.5], [2.2, 11.7, 23.2], [-1.5, 12.4, 20.5]],
    look: [[8.0, 14.2, -24.0], [0.5, 16.8, -18.0], [-10.0, 19.2, -12.0]],
    fov: [37.0, 39.2, 41.0],
    trackWeight: 0.56,
    leadDist: 2.2,
    frameBias: [0.0, -1.1, 0.0],
    release: [0.74, 0.93],
    posSmooth: 0.45,
    lookSmooth: 0.36,
    breathAmp: 0.18,
  },
  swoop: {
    // Sweeping crane-down + dolly-left following the dive over the glowing plaza tree
    pos: [[10.5, 22.5, 31.0], [1.5, 15.8, 25.5], [-8.5, 17.5, 29.0]],
    look: [[6.5, 13.5, -24.0], [-1.0, 12.8, -22.0], [-11.0, 16.8, -18.0]],
    fov: [38.0, 35.5, 37.5],
    trackWeight: 0.48,
    leadDist: 2.8,
    frameBias: [0.0, -1.6, 0.0],
    release: [0.76, 0.95],
    posSmooth: 0.50,
    lookSmooth: 0.42,
    breathAmp: 0.24,
  },
  away: {
    // Close foreground sweep turning smoothly right & zooming in to watch them climb toward the moon
    pos: [[4.5, 17.2, 31.5], [1.5, 17.8, 26.5], [-2.5, 18.8, 22.5]],
    look: [[-6.5, 17.5, -10.0], [5.5, 20.5, -20.0], [16.5, 24.5, -28.0]],
    fov: [40.0, 35.5, 32.0],
    trackWeight: 0.54,
    leadDist: 2.6,
    frameBias: [0.0, -1.8, 0.0],
    release: [0.75, 0.94],
    posSmooth: 0.50,
    lookSmooth: 0.40,
    breathAmp: 0.20,
  },
};

export class CameraRig {
  constructor({ mode = 'cinematic' } = {}) {
    this.mode = mode; // 'cinematic' | 'static'
    this.pos = [...STATIC_CAM_POS];
    this.posVel = [0, 0, 0];
    this.look = [...STATIC_CAM_LOOK];
    this.lookVel = [0, 0, 0];
    this.fov = STATIC_BASE_FOV;
    this.fovVel = 0;
    this.shotName = 'moon';
    this._tmpPos = [0, 0, 0];
    this._tmpLook = [0, 0, 0];
    this._tmpSafe = [0, 0, 0];
    this._basePos = [0, 0, 0];
    this._baseLook = [0, 0, 0];
  }

  // Evaluate raw (un-damped) shot targets for a given pass name and progress u in [0, 1]
  evalShot(shotName, u, teamCenter, teamDir, outPos = [0, 0, 0], outLook = [0, 0, 0]) {
    const shot = SHOTS[shotName] || SHOTS.moon;
    const ue = smoothstep(0, 1, clamp(u, 0, 1));
    // Blend linear u with eased ue so motion stays alive through entry & exit without dead stops
    const um = lerp(clamp(u, 0, 1), ue, 0.45);
    bezier3(shot.pos, um, this._basePos);
    bezier3(shot.look, um, this._baseLook);
    safeCameraPos(this._basePos, outPos);

    let trackW = shot.trackWeight;
    // Ease tracking smoothly in on entry and release cleanly before exit
    const enterW = smoothstep(0.02, 0.16, u);
    const exitW = 1 - smoothstep(shot.release[0], shot.release[1], u);
    trackW *= enterW * exitW;

    if (teamCenter && teamDir && trackW > 1e-4) {
      const lx = teamCenter[0] + teamDir[0] * shot.leadDist + shot.frameBias[0];
      const ly = teamCenter[1] + teamDir[1] * shot.leadDist + shot.frameBias[1];
      const lz = teamCenter[2] + teamDir[2] * shot.leadDist + shot.frameBias[2];
      // Anchor look target at village/team blend so the village stays in frame
      outLook[0] = lerp(this._baseLook[0], lx, trackW);
      outLook[1] = lerp(this._baseLook[1], ly, trackW);
      outLook[2] = lerp(this._baseLook[2], lz, trackW);
    } else {
      outLook[0] = this._baseLook[0];
      outLook[1] = this._baseLook[1];
      outLook[2] = this._baseLook[2];
    }

    const fov = bezier1(shot.fov, um);
    return { pos: outPos, look: outLook, fov, shot };
  }

  // Intentional shot cut while the team is completely off-screen at the start of a new pass
  snapToShot(shotName, u = 0) {
    this.shotName = shotName;
    if (this.mode === 'static') {
      this.pos[0] = STATIC_CAM_POS[0]; this.pos[1] = STATIC_CAM_POS[1]; this.pos[2] = STATIC_CAM_POS[2];
      this.look[0] = STATIC_CAM_LOOK[0]; this.look[1] = STATIC_CAM_LOOK[1]; this.look[2] = STATIC_CAM_LOOK[2];
      this.fov = STATIC_BASE_FOV;
    } else {
      const res = this.evalShot(shotName, u, null, null, this._tmpPos, this._tmpLook);
      this.pos[0] = res.pos[0]; this.pos[1] = res.pos[1]; this.pos[2] = res.pos[2];
      this.look[0] = res.look[0]; this.look[1] = res.look[1]; this.look[2] = res.look[2];
      this.fov = res.fov;
    }
    this.posVel[0] = this.posVel[1] = this.posVel[2] = 0;
    this.lookVel[0] = this.lookVel[1] = this.lookVel[2] = 0;
    this.fovVel = 0;
  }

  // Advance camera by dt seconds.
  // kind: 'pass' | 'exit' | 'gap' | 'follow'
  step(dt, {
    t = 0,
    kind = 'pass',
    shotName = this.shotName,
    u = 0,
    teamCenter = null,
    teamDir = null,
    teamVisible = false,
    pointer = null,
    snap = false,
  } = {}) {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    this.shotName = shotName;

    // Static fallback (?cam=static): restores the exact original fixed camera behavior
    if (this.mode === 'static') {
      const vis = teamVisible ? 1 : 0;
      const wx = teamCenter ? lerp(STATIC_CAM_LOOK[0], teamCenter[0], 0.14 * vis) : STATIC_CAM_LOOK[0];
      const wy = teamCenter ? lerp(STATIC_CAM_LOOK[1], teamCenter[1], 0.14 * vis) : STATIC_CAM_LOOK[1];
      const wz = teamCenter ? lerp(STATIC_CAM_LOOK[2], teamCenter[2], 0.14 * vis) : STATIC_CAM_LOOK[2];
      const kLook = 1 - Math.exp(-safeDt * 1.2);
      this.look[0] += (wx - this.look[0]) * kLook;
      this.look[1] += (wy - this.look[1]) * kLook;
      this.look[2] += (wz - this.look[2]) * kLook;

      const px = pointer && pointer.has ? pointer.x : 0;
      const py = pointer && pointer.has ? pointer.y : 0;
      const tx = STATIC_CAM_POS[0] + Math.sin(t * 0.13) * 0.6 + px * 0.8;
      const ty = STATIC_CAM_POS[1] + Math.sin(t * 0.17 + 1) * 0.3 + py * 0.4;
      const tz = STATIC_CAM_POS[2];
      const kPos = 1 - Math.exp(-safeDt * 2);
      this.pos[0] += (tx - this.pos[0]) * kPos;
      this.pos[1] += (ty - this.pos[1]) * kPos;
      this.pos[2] += (tz - this.pos[2]) * kPos;
      this.fov = STATIC_BASE_FOV;
      return { pos: this.pos, look: this.look, fov: this.fov };
    }

    let tgtPos = this._tmpPos;
    let tgtLook = this._tmpLook;
    let tgtFov = STATIC_BASE_FOV;
    let posSmooth = 0.65;
    let lookSmooth = 0.55;
    let breathAmp = 0.22;

    if (kind === 'follow') {
      // Lazy, non-nauseating follow camera: gentle dolly + soft look-at lag, village stays anchored
      const cx = teamCenter ? teamCenter[0] : 0;
      const cy = teamCenter ? teamCenter[1] : 21;
      const cz = teamCenter ? teamCenter[2] : 0;
      const px = pointer && pointer.has ? pointer.x : 0;
      const py = pointer && pointer.has ? pointer.y : 0;
      tgtPos[0] = clamp(cx * 0.16 + px * 1.1, -6.5, 6.5);
      tgtPos[1] = clamp(18.2 + (cy - 21) * 0.14 + py * 0.5, 15.0, 22.5);
      tgtPos[2] = clamp(36.0 + cz * 0.08, 32.0, 39.0);
      safeCameraPos(tgtPos, tgtPos);

      // Softly track team while keeping plaza/village firmly in the lower-mid composition
      tgtLook[0] = clamp(cx * 0.28, -9.5, 9.5);
      tgtLook[1] = clamp(18.0 + (cy - 21) * 0.22, 15.5, 22.0);
      tgtLook[2] = -20.0;
      tgtFov = 38.0;
      posSmooth = 1.15;
      lookSmooth = 0.90;
      breathAmp = 0.20;
    } else if (kind === 'exit') {
      // Gently glide toward home while watching the team curve away
      const cx = teamCenter ? teamCenter[0] : 0;
      const cy = teamCenter ? teamCenter[1] : 22;
      const vis = teamVisible ? 1 : 0;
      tgtPos[0] = 0; tgtPos[1] = 18.5; tgtPos[2] = 36.5;
      tgtLook[0] = lerp(0, clamp(cx, -14, 14), 0.22 * vis);
      tgtLook[1] = lerp(18.5, clamp(cy, 15, 24), 0.22 * vis);
      tgtLook[2] = -20.0;
      tgtFov = 38.0;
      posSmooth = 1.1;
      lookSmooth = 0.85;
      breathAmp = 0.20;
    } else if (kind === 'gap') {
      // Hold current shot calmly with subtle breathing while team is off-screen
      const res = this.evalShot(shotName, clamp(u, 0, 1), null, null, tgtPos, tgtLook);
      tgtFov = res.fov;
      posSmooth = 0.9;
      lookSmooth = 0.8;
      breathAmp = 0.18;
    } else {
      const res = this.evalShot(shotName, u, teamCenter, teamDir, tgtPos, tgtLook);
      tgtFov = res.fov;
      posSmooth = res.shot.posSmooth;
      lookSmooth = res.shot.lookSmooth;
      breathAmp = res.shot.breathAmp;
    }

    // Subtle organic handheld breathing (low amplitude, low frequency, incommensurate sines)
    const bx = (Math.sin(t * 0.41) * 0.65 + Math.sin(t * 0.73 + 1.4) * 0.35) * breathAmp;
    const by = (Math.sin(t * 0.53 + 0.9) * 0.7 + Math.cos(t * 0.29) * 0.3) * breathAmp * 0.65;
    const bz = Math.sin(t * 0.31 + 2.1) * breathAmp * 0.4;
    const lx = Math.sin(t * 0.37 + 0.5) * breathAmp * 0.45;
    const ly = Math.cos(t * 0.47 + 1.8) * breathAmp * 0.35;

    tgtPos[0] += bx; tgtPos[1] += by; tgtPos[2] += bz;
    safeCameraPos(tgtPos, this._tmpSafe);
    tgtLook[0] += lx; tgtLook[1] += ly;

    if (snap) {
      // Hard cut straight onto the current target (used at loop-segment starts), at rest
      for (let i = 0; i < 3; i++) {
        this.pos[i] = this._tmpSafe[i]; this.posVel[i] = 0;
        this.look[i] = tgtLook[i]; this.lookVel[i] = 0;
      }
      this.fov = tgtFov; this.fovVel = 0;
    } else if (safeDt > 0) {
      for (let i = 0; i < 3; i++) {
        const [np, nv] = dampSpring(this.pos[i], this.posVel[i], this._tmpSafe[i], posSmooth, safeDt);
        this.pos[i] = np; this.posVel[i] = nv;
        const [nl, nlv] = dampSpring(this.look[i], this.lookVel[i], tgtLook[i], lookSmooth, safeDt);
        this.look[i] = nl; this.lookVel[i] = nlv;
      }
      const [nf, nfv] = dampSpring(this.fov, this.fovVel, tgtFov, Math.max(posSmooth, 0.55), safeDt);
      this.fov = nf; this.fovVel = nfv;
    }

    // Final safety guarantee on output position
    safeCameraPos(this.pos, this.pos);
    return { pos: this.pos, look: this.look, fov: this.fov };
  }
}
