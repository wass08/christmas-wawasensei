import test from 'node:test';
import assert from 'node:assert/strict';
import { Trail, Spline, Chaser, PASSES, passSpline, exitSpline } from '../src/flight.js';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('trail samples keep exact arc distance behind the head', () => {
  const tr = new Trail(20);
  tr.reset(3, 0, 0, 0, 1, 0);
  for (let i = 1; i <= 800; i++) { const a = i * 0.02; tr.push(Math.cos(a) * 3, Math.sin(a) * 3, 0); }
  assert.ok(dist(tr.sample(0), tr.head) < 1e-9);
  const a = 800 * 0.02 - 2 / 3, q = tr.sample(2);
  assert.ok(Math.hypot(q[0] - Math.cos(a) * 3, q[1] - Math.sin(a) * 3) < 0.02);
});

test('trail extrapolates past its tail and prunes old points', () => {
  const tr = new Trail(5);
  tr.reset(0, 0, 0, 1, 0, 0);
  for (let i = 1; i <= 5000; i++) tr.push(i * 0.1, 0, 0);
  assert.ok(tr.p.length < 400, `kept ${tr.p.length}`);
  assert.ok(Math.abs(tr.sample(30)[0] - 470) < 1e-6);
});

test('spline is arc-length parametrised', () => {
  const sp = new Spline([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]]);
  assert.ok(Math.abs(sp.length - 3) < 1e-6);
  assert.ok(Math.abs(sp.at(1.5)[0] - 1.5) < 1e-3);
});

test('passes start/end well away from their visible part', () => {
  for (const p of PASSES) {
    const sp = passSpline(p, 1, 12);
    assert.ok(dist(sp.at(0), p.pts[0]) > 2.9, p.name);
    assert.ok(dist(sp.at(sp.length), p.pts.at(-1)) > 15.9, p.name);
  }
});

test('exit spline leaves toward the facing side', () => {
  const sp = exitSpline([0, 10, 0], [-1, 0, 0], 1, 12);
  assert.ok(sp.at(sp.length)[0] < -40);
});

test('chaser keeps flying and stays near a still target', () => {
  const c = new Chaser(); c.set([-20, 10, 0], [1, 0, 0], 8);
  let minSpeed = Infinity, far = 0;
  for (let i = 0; i < 60 * 30; i++) {
    c.step(1 / 60, [0, 10, 0]);
    assert.ok(c.p.every(Number.isFinite));
    if (i > 900) { minSpeed = Math.min(minSpeed, c.speed); far = Math.max(far, dist(c.p, [0, 10, 0])); }
  }
  assert.ok(minSpeed >= 6.9, `speed ${minSpeed}`);
  assert.ok(far < 14, `orbit radius ${far}`);
});

test('chaser recovers when the target is exactly behind it', () => {
  const c = new Chaser(); c.set([0, 10, 0], [1, 0, 0], 8);
  for (let i = 0; i < 180; i++) c.step(1 / 60, [-60, 10, 0]);
  assert.ok(c.v[0] < 0 && c.p.every(Number.isFinite));
});

test('trail handles short segments (< 0.03 m) without head-region jumps', () => {
  const tr = new Trail(16);
  tr.reset(0, 0, 0, 1, 0, 0);
  let prev = tr.sample(0.2);
  let maxStep = 0;
  for (let i = 1; i <= 400; i++) {
    const a = i * 0.004; // ~0.02 m per step (< 0.03 m) on radius-5 arc
    tr.push(Math.sin(a) * 5, 0, (1 - Math.cos(a)) * 5);
    const cur = tr.sample(0.2);
    maxStep = Math.max(maxStep, dist(cur, prev));
    prev = cur;
  }
  assert.ok(maxStep < 0.035, `unexpected short-segment jump: ${maxStep}`);
});

test('trail tangent and curvature are C1-smooth on a circle including at d=0', () => {
  const R = 10;
  const tr = new Trail(20);
  tr.reset(R, 0, 0, 0, 0, 1);
  for (let i = 1; i <= 600; i++) {
    const a = i * 0.008; // 0.08 m arc step
    tr.push(Math.cos(a) * R, 0, Math.sin(a) * R);
  }
  // Check tangent and curvature at d = 0 (Rudolph) and d = 6 (mid-team)
  for (const d of [0, 2.5, 6, 12]) {
    const k = tr.curvature(d, 0.9);
    const kmag = Math.hypot(k[0], k[1], k[2]);
    assert.ok(Math.abs(kmag - 1 / R) < 0.015, `d=${d} curvature ${kmag} vs ${1 / R}`);
  }
  // Verify C1 tangent continuity across a knot boundary
  let maxTanDiff = 0;
  let prevT = tr.tangent(3.0);
  for (let d = 3.01; d <= 4.0; d += 0.01) {
    const curT = tr.tangent(d);
    maxTanDiff = Math.max(maxTanDiff, dist(curT, prevT));
    prevT = curT;
  }
  assert.ok(maxTanDiff < 0.005, `tangent discontinuity: ${maxTanDiff}`);
});

test('all passes start and end outside the 16:9 camera frustum for the whole team', () => {
  const camZ = 38, camY = 19;
  const halfTanY = Math.tan((19 * Math.PI) / 180);
  const halfTanX = halfTanY * (16 / 9);
  const isOff = (p) => {
    const dz = camZ - p[2];
    if (dz <= 0.1) return true; // behind camera
    const nx = Math.abs(p[0]) / (halfTanX * dz);
    const ny = Math.abs(p[1] - camY) / (halfTanY * dz);
    return nx > 1.1 || ny > 1.1;
  };
  const sleighD = 12.7;
  for (const pass of PASSES) {
    const sp = passSpline(pass, 1, sleighD + 4);
    const p0 = sp.at(0);
    const p1 = sp.at(sp.length);
    for (let d = 0; d <= sleighD; d += 2.5) {
      const startBody = p0.map((v, i) => v - sp.dirIn[i] * d);
      const endBody = sp.at(Math.max(0, sp.length - d));
      assert.ok(isOff(startBody), `${pass.name} start body d=${d} visible at ${startBody}`);
      assert.ok(isOff(endBody), `${pass.name} end body d=${d} visible at ${endBody}`);
    }
  }
});

test('exitSpline is C1-continuous and monotonic outward even near screen edge', () => {
  const cases = [
    { p: [24, 22, 0], dir: [1, 0, 0] },
    { p: [-24, 21, -2], dir: [-0.95, 0.1, -0.3] },
    { p: [6, 20, 4], dir: [0.15, 0, 0.98] },
  ];
  for (const { p, dir } of cases) {
    const sp = exitSpline(p, dir, 1, 16);
    // Entry tangent matches dir (C1 continuity)
    const q = sp.at(0.5);
    const t0 = q.map((v, i) => v - p[i]);
    const tl = Math.hypot(...t0);
    const dl = Math.hypot(...dir);
    const dot = (t0[0] * dir[0] + t0[1] * dir[1] + t0[2] * dir[2]) / (tl * dl);
    assert.ok(dot > 0.99, `exitSpline entry tangent mismatch: dot=${dot}`);
    // Ends well off-screen
    assert.ok(Math.abs(sp.at(sp.length)[0]) > 50, `exitSpline did not exit far enough: ${sp.at(sp.length)}`);
  }
});

test('chaser never dives below rooftop floor, never loops vertically, and keeps smooth turn rate', () => {
  const c = new Chaser();
  c.set([0, 19, 0], [0.92, 0.38, 0], 12);
  let minY = Infinity, maxAbsVy = 0, maxStepDeg = 0;
  let prevV = [...c.v];
  // First: opposite target with positive pitch (would loop over north pole with naive slerp)
  // Second: target underground below rooftop floor
  for (let i = 0; i < 60 * 12; i++) {
    const target = i < 360 ? [-30, 28, 0] : [20, 2, 0];
    c.step(1 / 60, target, { floor: 15.5, ceiling: 30, minSpeed: 6.8, maxSpeed: 15 });
    minY = Math.min(minY, c.p[1]);
    maxAbsVy = Math.max(maxAbsVy, Math.abs(c.v[1]));
    const dot = Math.max(-1, Math.min(1, prevV[0] * c.v[0] + prevV[1] * c.v[1] + prevV[2] * c.v[2]));
    maxStepDeg = Math.max(maxStepDeg, (Math.acos(dot) * 180) / Math.PI);
    prevV = [...c.v];
  }
  assert.ok(minY >= 15.5, `dipped below floor: ${minY}`);
  assert.ok(maxAbsVy < 0.5, `pitched too steeply: ${maxAbsVy}`);
  assert.ok(maxStepDeg < 1.8, `single-frame turn too sharp at 60fps: ${maxStepDeg} deg`);
});

test('chaser turn radius widens at higher speed', () => {
  const measureTurn = (spd) => {
    const c = new Chaser();
    c.set([0, 20, 0], [1, 0, 0], spd);
    for (let i = 0; i < 45; i++) c.step(1 / 60, [0, 20, 40], { minSpeed: spd, maxSpeed: spd });
    return Math.atan2(c.v[2], c.v[0]);
  };
  const slowTurn = measureTurn(7.5);
  const fastTurn = measureTurn(15.0);
  assert.ok(fastTurn < slowTurn, `expected wider turn at higher speed: fast=${fastTurn}, slow=${slowTurn}`);
});
