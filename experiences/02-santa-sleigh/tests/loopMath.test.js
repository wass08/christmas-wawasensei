import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLoop, snapRad, snapCycles, snapCyclesEven, snapHz, wrapStep, driftAt, STEP, TAU } from '../src/loopMath.js';

const T = 20;
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('parseLoop: off, bare, value, clamp, whole steps', () => {
  assert.equal(parseLoop(''), 0);
  assert.equal(parseLoop('?mode=auto'), 0);
  assert.equal(parseLoop('?loop'), 24);
  assert.equal(parseLoop('?loop=20&mode=auto&ui=0'), 20);
  assert.equal(parseLoop('?loop=3'), 12);
  assert.equal(parseLoop('?loop=999'), 120);
  assert.ok(close((parseLoop('?loop=20.004') / STEP) % 1, 0, 1e-6));
});

test('snapped rates make whole cycles per loop (and keep at least one)', () => {
  for (const w of [0.07, 0.6, 0.9, 2.1, 7.3, 13.1]) {
    const s = snapRad(w, T);
    assert.ok(close((s * T / TAU) % 1, 0, 1e-9) || close((s * T / TAU) % 1, 1, 1e-9), `rad ${w}`);
    assert.ok(Math.sin(s * 3.3) - Math.sin(s * (3.3 + T)) < 1e-9);
  }
  for (const r of [0.004, 0.025, 0.095, 0.11, 0.28]) {
    const c = snapCycles(r, T);
    assert.ok(Number.isInteger(Math.round(c * T)) && close(c * T, Math.round(c * T)) && c * T >= 1, `cyc ${r}`);
  }
  assert.equal(snapRad(1.5, 0), 1.5);
  assert.equal(snapCycles(0.3, 0), 0.3);
});

test('even beat grid and audio frequency grid', () => {
  for (const r of [2.1, 2.3, 2.5, 2.8, 0.01]) {
    const n = snapCyclesEven(r, T) * T;
    assert.ok(close(n, Math.round(n)) && Math.round(n) % 2 === 0 && n >= 2, `beat ${r} -> ${n}`);
  }
  for (const f of [174.61 * 0.9978, 440 * 1.0022, 0.07, 0.12]) {
    const g = snapHz(f, T);
    assert.ok(close(g * T, Math.round(g * T)) && Math.abs(g - f) <= 0.5 / T + 1e-12, `hz ${f}`);
  }
});

test('wrapStep folds any integer into [0, steps)', () => {
  assert.deepEqual([-1, 0, 1199, 1200, 2401].map((k) => wrapStep(k, 1200)), [1199, 0, 1199, 0, 1]);
});

test('drift: closed circle in loop mode, same start velocity as the linear scroll', () => {
  const v = [0.15, 0, 0.05];
  const a = driftAt(v, T, 0), b = driftAt(v, T, T), c = driftAt(v, T, 7.3), d = driftAt(v, T, 7.3 + 2 * T);
  for (let i = 0; i < 3; i++) { assert.ok(close(a[i], 0) && close(b[i], 0, 1e-9)); assert.ok(close(c[i], d[i], 1e-9)); }
  const h = 1e-5, e = driftAt(v, T, h);
  for (let i = 0; i < 3; i++) assert.ok(close(e[i] / h, v[i], 1e-4));
  assert.deepEqual(driftAt(v, 0, 2), [0.3, 0, 0.1]);
});
