import test from 'node:test';
import assert from 'node:assert/strict';
import { BaubleRig, SnowSim, G } from '../src/physics.js';

function rng(seed = 1) { let a = seed; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const ground = (x, z) => -0.45 + 0.08 * Math.max(0, Math.hypot(x, z) / 0.87 - 0.45) ** 2;

test('rig rests at the origin', () => {
  const r = new BaubleRig();
  for (let i = 0; i < 600; i++) r.step(1 / 60);
  assert.ok(Math.hypot(...r.p) < 1e-3, `drifted to ${r.p}`);
});

test('tug bounces (goes above rest, rope goes slack) then settles', () => {
  const r = new BaubleRig();
  r.tug(1);
  let minY = 0, maxY = 0, slack = false;
  for (let i = 0; i < 60 * 3; i++) { r.step(1 / 60); minY = Math.min(minY, r.p[1]); maxY = Math.max(maxY, r.p[1]); slack ||= !r.taut; }
  console.log({ minY: minY.toFixed(3), maxY: maxY.toFixed(3), slack });
  assert.ok(minY < -0.3 && maxY > 0.15 && slack);
  for (let i = 0; i < 60 * 15; i++) r.step(1 / 60);
  assert.ok(Math.abs(r.p[1]) < 0.03, `still bouncing y=${r.p[1]}`);
});

test('grab pull is clamped and release flings', () => {
  const r = new BaubleRig();
  r.grab([0, -5, 0]);
  for (let i = 0; i < 120; i++) r.step(1 / 60);
  assert.ok(Math.abs(Math.hypot(...r.p) - r.maxPull) < 0.05, `p=${r.p}`);
  r.release();
  let maxY = -9; for (let i = 0; i < 120; i++) { r.step(1 / 60); maxY = Math.max(maxY, r.p[1]); }
  console.log({ peakAfterRelease: maxY.toFixed(3) });
  assert.ok(maxY > 0.3 && maxY < 2.0);
});

test('snow: calm stays mostly calm, shake launches lots, then resettles; never escapes', () => {
  const s = new SnowSim({ count: 900, snowHeight: ground, radius: 0.9, rng: rng(3) });
  for (let i = 0; i < 300; i++) s.step(1 / 60);
  const calm = s.airborneCount;
  const r = new BaubleRig(); r.tug(1);
  let peak = 0;
  for (let i = 0; i < 240; i++) {
    r.step(1 / 60);
    s.step(1 / 60, [0, -G, 0], r.a);
    peak = Math.max(peak, s.airborneCount);
    for (let k = 0; k < s.n; k++) { const d = Math.hypot(s.pos[k*3], s.pos[k*3+1], s.pos[k*3+2]); assert.ok(d <= 0.9001, 'escaped glass'); assert.ok(s.pos[k*3+1] >= ground(s.pos[k*3], s.pos[k*3+2]) - 1e-4, 'below ground'); }
  }
  for (let i = 0; i < 60 * 40; i++) { r.step(1 / 60); s.step(1 / 60, [0, -G, 0], r.a); }
  console.log({ calm, peak, after40s: s.airborneCount });
  assert.ok(peak > calm + 300, 'shake should launch a lot of snow');
  assert.ok(s.airborneCount < calm + 120, 'snow should resettle');
});
