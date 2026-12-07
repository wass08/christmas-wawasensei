import test from 'node:test';
import assert from 'node:assert/strict';
import { PASSES, passSpline } from '../src/flight.js';
import {
  CameraRig, SHOTS, STATIC_CAM_POS, VILLAGE_PLAZA, VILLAGE_CHURCH,
  dampSpring, safeCameraPos, responsiveFov,
} from '../src/fx/cameraRig.js';
import { DistanceEmitter, RibbonHistory } from '../src/fx/trailMath.js';
import { computeSfxParams } from '../src/sfx.js';

const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('CameraRig: all 4 shots are C1-smooth, stay above safe terrain/obstacle clearance, and keep village in front', () => {
  for (const pass of PASSES) {
    assert.ok(SHOTS[pass.name], `missing shot for ${pass.name}`);
    const sp = passSpline(pass, 1, 16.7);
    const rig = new CameraRig({ mode: 'cinematic' });
    rig.snapToShot(pass.name, 0);

    let prevPos = [...rig.pos];
    let prevLook = [...rig.look];
    let maxPosStep = 0;
    let maxLookStep = 0;
    let minY = Infinity, minZ = Infinity;
    let plazaInViewFrames = 0;
    const totalFrames = 480;

    for (let i = 0; i < totalFrames; i++) {
      const u = i / (totalFrames - 1);
      const tc = sp.at(u * sp.length);
      const next = sp.at(Math.min(sp.length, u * sp.length + 0.5));
      const td = [next[0] - tc[0], next[1] - tc[1], next[2] - tc[2]];
      const tl = Math.hypot(...td) || 1;
      td[0] /= tl; td[1] /= tl; td[2] /= tl;

      const out = rig.step(1 / 60, {
        t: i / 60,
        kind: 'pass',
        shotName: pass.name,
        u,
        teamCenter: tc,
        teamDir: td,
        teamVisible: true,
      });

      assert.ok(out.pos.every(Number.isFinite));
      assert.ok(out.look.every(Number.isFinite));
      assert.ok(Number.isFinite(out.fov) && out.fov >= 28 && out.fov <= 50);

      minY = Math.min(minY, out.pos[1]);
      minZ = Math.min(minZ, out.pos[2]);

      const ps = dist3(out.pos, prevPos);
      const ls = dist3(out.look, prevLook);
      if (i > 0) {
        maxPosStep = Math.max(maxPosStep, ps);
        maxLookStep = Math.max(maxLookStep, ls);
      }
      prevPos = [...out.pos];
      prevLook = [...out.look];

      // Check that the plaza landmark stays comfortably within the forward view cone
      const f = [out.look[0] - out.pos[0], out.look[1] - out.pos[1], out.look[2] - out.pos[2]];
      const fl = Math.hypot(...f) || 1;
      const toPlaza = [VILLAGE_PLAZA[0] - out.pos[0], VILLAGE_PLAZA[1] - out.pos[1], VILLAGE_PLAZA[2] - out.pos[2]];
      const pl = Math.hypot(...toPlaza) || 1;
      const cosAng = (f[0] * toPlaza[0] + f[1] * toPlaza[1] + f[2] * toPlaza[2]) / (fl * pl);
      if (cosAng > Math.cos((36 * Math.PI) / 180)) plazaInViewFrames++;
    }

    assert.ok(minY >= 10.5, `${pass.name}: camera dipped too low (${minY})`);
    assert.ok(minZ >= 18.5, `${pass.name}: camera entered house/pine zone (z=${minZ})`);
    assert.ok(maxPosStep < 0.25, `${pass.name}: camera pos jump ${maxPosStep}`);
    assert.ok(maxLookStep < 0.85, `${pass.name}: camera look jump ${maxLookStep}`);
    assert.ok(plazaInViewFrames > totalFrames * 0.75, `${pass.name}: plaza in view only ${plazaInViewFrames}/${totalFrames}`);
  }
});

test('CameraRig: flyby and away shots bring the team noticeably closer/larger than the static camera', () => {
  for (const name of ['flyby', 'away']) {
    const pass = PASSES.find((p) => p.name === name);
    const sp = passSpline(pass, 1, 16.7);
    const rig = new CameraRig({ mode: 'cinematic' });
    let minCinEffDist = Infinity;
    let minStaticEffDist = Infinity;

    for (let u = 0.25; u <= 0.75; u += 0.02) {
      const tc = sp.at(u * sp.length);
      const res = rig.evalShot(name, u, tc, [0, 0, -1]);
      // Effective screen-scale distance scales with distance * tan(fov/2)
      const cinEff = dist3(res.pos, tc) * Math.tan((res.fov * 0.5 * Math.PI) / 180);
      const stEff = dist3(STATIC_CAM_POS, tc) * Math.tan((19 * Math.PI) / 180);
      minCinEffDist = Math.min(minCinEffDist, cinEff);
      minStaticEffDist = Math.min(minStaticEffDist, stEff);
    }
    assert.ok(
      minCinEffDist < minStaticEffDist * 0.82,
      `${name}: expected noticeably larger framing (cinEff=${minCinEffDist.toFixed(2)} vs static=${minStaticEffDist.toFixed(2)})`,
    );
  }
});

test('CameraRig: follow mode is smooth & bounded, static mode preserves fixed home', () => {
  const followRig = new CameraRig({ mode: 'cinematic' });
  let maxStep = 0;
  let prev = [...followRig.pos];
  for (let i = 0; i < 300; i++) {
    const t = i / 60;
    const out = followRig.step(1 / 60, {
      t,
      kind: 'follow',
      teamCenter: [Math.sin(t * 2.5) * 18, 22 + Math.cos(t * 2) * 4, Math.sin(t) * 8],
      teamVisible: true,
      pointer: { has: true, x: Math.sin(t * 2.5) * 0.7, y: 0.2 },
    });
    maxStep = Math.max(maxStep, dist3(out.pos, prev));
    prev = [...out.pos];
    assert.ok(out.pos[2] >= 31 && out.pos[2] <= 40, `follow z out of bounds: ${out.pos[2]}`);
  }
  assert.ok(maxStep < 0.25, `follow camera moved too fast: ${maxStep}`);

  const staticRig = new CameraRig({ mode: 'static' });
  const sOut = staticRig.step(1 / 60, { t: 1.0, kind: 'pass', teamCenter: [10, 20, 0], teamVisible: true });
  assert.ok(dist3(sOut.pos, STATIC_CAM_POS) < 2.0);
  assert.equal(sOut.fov, 38);
  assert.ok(responsiveFov(38, 16 / 9) === 38);
  assert.ok(responsiveFov(38, 0.8) > 38 && responsiveFov(38, 0.8) <= 75);
});

test('dampSpring converges smoothly without overshoot', () => {
  let x = 0, v = 0;
  for (let i = 0; i < 240; i++) {
    [x, v] = dampSpring(x, v, 10, 0.4, 1 / 60);
    assert.ok(x <= 10.001, `overshoot detected: ${x}`);
  }
  assert.ok(Math.abs(x - 10) < 0.01);
});

test('DistanceEmitter: framerate-independent spacing, speed scaling, and clean reset/teleport guard', () => {
  const runSim = (fps, speed, secs) => {
    const em = new DistanceEmitter(0.25);
    const pts = [];
    const steps = Math.round(fps * secs);
    for (let i = 0; i <= steps; i++) {
      const t = i / fps;
      em.step(speed * t, 20, 0, t, (x, y, z, bt) => pts.push([x, bt]));
    }
    return pts;
  };

  // Same flight at 120 fps vs hitchy 20 fps emits identical particle count & even spacing
  const fast = runSim(120, 10, 2.0);
  const hitchy = runSim(20, 10, 2.0);
  assert.equal(fast.length, 80);
  assert.equal(hitchy.length, 80);
  for (let i = 1; i < hitchy.length; i++) {
    assert.ok(Math.abs(hitchy[i][0] - hitchy[i - 1][0] - 0.25) < 1e-6);
  }

  // Faster speed emits proportionally more particles in same time
  const faster = runSim(60, 20, 2.0);
  assert.equal(faster.length, 160);

  // Clean reset & teleport guard emit zero streak particles
  const em = new DistanceEmitter(0.25, 48, 12);
  let count = 0;
  em.step(0, 20, 0, 0, () => count++);
  em.step(1, 20, 0, 0.1, () => count++);
  assert.equal(count, 4);
  em.reset();
  em.step(100, 25, -40, 0.2, () => count++);
  assert.equal(count, 4, 'reset should not streak to new position');
  // Unannounced huge jump is also guarded
  em.step(-80, 18, 20, 0.3, () => count++);
  assert.equal(count, 4, 'teleport jump should not streak');
});

test('RibbonHistory: ring buffer orders oldest to newest and resets cleanly', () => {
  const rh = new RibbonHistory(4, 1.0, 10);
  for (let i = 0; i < 6; i++) rh.push(i * 1.5, 0, 0, i * 0.1, 0, 1, 0);
  assert.equal(rh.count, 4);
  const xs = [];
  for (let i = 0; i < rh.count; i++) xs.push(rh.data[rh.getOffset(i)]);
  assert.deepEqual(xs, [3.0, 4.5, 6.0, 7.5]);
  rh.reset();
  assert.equal(rh.count, 0);
});

test('computeSfxParams: spatial pan, distance attenuation, Doppler shift, and warm low-mid whoosh', () => {
  const close = computeSfxParams({ distance: 16, screenX: -0.7, speed: 11, radialVel: 10, cadence: 0.6, onScreen: true });
  const far = computeSfxParams({ distance: 85, screenX: 0.7, speed: 7.5, radialVel: -10, cadence: 0.4, onScreen: false });
  const idle = computeSfxParams({ distance: 20, screenX: 0, speed: 0, radialVel: 0, cadence: 0.4, onScreen: false });

  assert.ok(close.pan < -0.5 && far.pan > 0.5);
  assert.ok(close.bellGain > far.bellGain * 4);
  assert.ok(close.bellCutoff > far.bellCutoff + 1500);
  assert.ok(close.doppler > 1.01 && far.doppler < 0.99);
  assert.ok(close.whooshGain > far.whooshGain * 5);
  assert.ok(close.whooshFreq <= 850 && far.whooshFreq >= 200, `whoosh freq out of warm band: ${close.whooshFreq}`);
  assert.equal(idle.bellGain, 0);
  assert.equal(idle.whooshGain, 0);
  assert.ok(idle.windBedGain > 0.02);
});
