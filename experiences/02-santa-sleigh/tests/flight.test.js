import test from 'node:test';
import assert from 'node:assert/strict';
import { Trail, Spline, Chaser, PASSES, passSpline, exitSpline } from '../src/flight.js';

test('trail samples keep exact arc distance behind the head', () => {
  const tr = new Trail(8);
  tr.reset(0, 0, 1, 0);
  for (let i = 1; i <= 400; i++) { const a = i * 0.02; tr.push(Math.cos(a) * 3, Math.sin(a) * 3); }
  const h = tr.head, p = tr.sample(0);
  assert.ok(Math.hypot(h.x - p.x, h.y - p.y) < 1e-9);
  // on a circle of radius 3, distance d behind = angle d/3 behind
  const a = 400 * 0.02 - 2 / 3, q = tr.sample(2);
  assert.ok(Math.hypot(q.x - Math.cos(a) * 3, q.y - Math.sin(a) * 3) < 0.01);
});

test('trail extrapolates past its tail and prunes old points', () => {
  const tr = new Trail(3);
  tr.reset(0, 0, 1, 0);
  for (let i = 1; i <= 5000; i++) tr.push(i * 0.05, 0);
  assert.ok(tr.x.length < 400, `kept ${tr.x.length}`);
  const q = tr.sample(10);
  assert.ok(Math.abs(q.x - (250 - 10)) < 1e-6 && Math.abs(q.y) < 1e-9);
});

test('passes start and end off-screen so the whole team exits', () => {
  const halfW = 8.9, halfH = 5, tail = 7;
  for (const p of PASSES) {
    const sp = passSpline(p, halfW, halfH, tail);
    const a = sp.at(0), b = sp.at(sp.length);
    assert.ok(Math.abs(a.x) > halfW + 0.5, `${p.name} starts on-screen`);
    assert.ok(Math.abs(b.x) > halfW + tail, `${p.name} tail would still be on-screen`);
    assert.ok(Math.sign(a.x) !== Math.sign(b.x), `${p.name} crosses the screen`);
  }
});

test('spline is arc-length parametrised', () => {
  const sp = new Spline([[0, 0], [1, 0], [2, 0], [3, 0]]);
  assert.ok(Math.abs(sp.length - 3) < 1e-6);
  assert.ok(Math.abs(sp.at(1.5).x - 1.5) < 1e-3);
});

test('exit spline leaves the screen on the facing side', () => {
  const sp = exitSpline(0, 0, -1, 0.2, 8.9, 5, 7);
  assert.ok(sp.at(sp.length).x < -8.9 - 7);
});

test('chaser keeps flying (never stops) and stays near a still target', () => {
  const c = new Chaser(); c.set(-5, 0, 0, 2.5);
  let minSpeed = Infinity, far = 0;
  for (let i = 0; i < 60 * 20; i++) {
    c.step(1 / 60, 1, 1);
    if (i > 600) { minSpeed = Math.min(minSpeed, c.speed); far = Math.max(far, Math.hypot(c.x - 1, c.y - 1)); }
  }
  assert.ok(minSpeed >= 1.85, `speed dropped to ${minSpeed}`);
  assert.ok(far < 3, `orbit radius ${far}`);
});
