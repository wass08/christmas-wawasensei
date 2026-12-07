import assert from 'node:assert/strict';
import test from 'node:test';
import { periodicSpline, cameraPath, CAM_KEYS, smoother, window2, loopFov, heroPoints, TREE_X, HERO_PATH } from '../src/loopShot.js';

test('periodicSpline interpolates its keys and is C2 across every knot, including the wrap', () => {
  const us = [0, 0.2, 0.42, 0.6, 0.78], ys = [3, -1, 4, 2.5, 0];
  const f = periodicSpline(us, ys);
  us.forEach((u, i) => assert.ok(Math.abs(f(u) - ys[i]) < 1e-12, `key ${i}`));
  const e = 1e-9;
  for (const u of [...us, 1]) {
    // value and first derivative continuous; second derivative continuous (finite differences)
    assert.ok(Math.abs(f(u - e) - f(u + e)) < 1e-4, `C0 at ${u}`);
    assert.ok(Math.abs(f.d(u - e) - f.d(u + e)) < 1e-3, `C1 at ${u}`);
    const h = 1e-4;
    const d2a = (f.d(u - e) - f.d(u - e - h)) / h, d2b = (f.d(u + e + h) - f.d(u + e)) / h;
    assert.ok(Math.abs(d2a - d2b) < 0.05 * (1 + Math.abs(d2a)), `C2 at ${u}: ${d2a} vs ${d2b}`);
  }
  assert.ok(Math.abs(f(0.3) - f(1.3)) < 1e-12 && Math.abs(f(0.3) - f(-0.7)) < 1e-12, 'periodic');
});

test('camera path: closed loop, starts on the first key, velocity continuous through the wrap', () => {
  const cam = cameraPath();
  const a = cam(0), b = cam(1);
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(a.pos[i] - CAM_KEYS[0].pos[i]) < 1e-12);
    assert.ok(Math.abs(a.pos[i] - b.pos[i]) < 1e-12 && Math.abs(a.look[i] - b.look[i]) < 1e-12);
  }
  // per-frame (1/1440) steps across the wrap are like their neighbours: velocity and acceleration
  // (first and second differences) change no more there than anywhere else
  const N = 1440;
  for (const key of ['pos', 'look', 'fov']) {
    for (let i = 0; i < (key === 'fov' ? 1 : 3); i++) {
      const v = (k) => (key === 'fov' ? cam(k / N).fov : cam(k / N)[key][i]);
      const d1 = (k) => v(k) - v(k - 1);
      const d2 = (k) => v(k + 1) - 2 * v(k) + v(k - 1);
      let maxJerk = 0;
      for (let k = 1; k < N - 1; k++) maxJerk = Math.max(maxJerk, Math.abs(d2(k + 1) - d2(k)));
      assert.ok(Math.abs(d1(1) - d1(0)) <= Math.abs(d2(0)) + 1e-12);
      assert.ok(Math.abs(d2(0) - d2(-1)) <= maxJerk * 1.01 + 1e-12, `${key}[${i}] jerk at the wrap`);
      assert.ok(Math.abs(d2(1) - d2(0)) <= maxJerk * 1.01 + 1e-12, `${key}[${i}] jerk at the wrap`);
    }
  }
  // the camera stays in the open foreground corridor (no clipping into houses/pines)
  for (let k = 0; k < N; k++) {
    const c = cam(k / N);
    assert.ok(c.pos[2] > 26 && c.pos[1] > 12 && Math.abs(c.pos[0]) < 13, `camera pos at ${k}: ${c.pos}`);
    assert.ok(c.fov > 25 && c.fov < 45);
  }
});

test('smooth window and loop lens', () => {
  assert.equal(smoother(0, 1, -1), 0);
  assert.equal(smoother(0, 1, 2), 1);
  assert.ok(Math.abs(smoother(0, 1, 0.5) - 0.5) < 1e-12);
  assert.equal(window2(0, 1, 2, 5, 6), 0);
  assert.equal(window2(3, 1, 2, 5, 6), 1);
  assert.equal(window2(7, 1, 2, 5, 6), 0);
  assert.equal(loopFov(40, 16 / 9), 40);
  assert.ok(Math.abs(loopFov(40, 1.6) - 40) < 1e-9);
  assert.ok(loopFov(40, 0.8) > 50 && loopFov(40, 0.8) < 58);
  assert.ok(loopFov(40, 9 / 16) > 58 && loopFov(40, 9 / 16) < 66);
});

test('hero path spreads about the tree, so the skim over the star stays put on every aspect', () => {
  const skim = HERO_PATH.findIndex((p) => Math.abs(p[2] + 30) < 1);
  for (const w of [0.75, 1, 1.35]) {
    const p = heroPoints(w)[skim];
    assert.ok(Math.abs(p[0] - TREE_X) < 1 && p[1] > 18.45 && p[1] < 20.5);
  }
});
