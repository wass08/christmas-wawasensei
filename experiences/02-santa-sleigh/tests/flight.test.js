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
