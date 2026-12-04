import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLoop, snapRad, snapCycles, wrapStep, STEP } from '../src/loopMath.js';

const TAU = Math.PI * 2;
const periodic = (f, T) => [0, 0.37, 1.9, 5.5].every((t) => Math.abs(f(t) - f(t + T)) < 1e-9);

test('parseLoop: absent means off, bare flag means 10 s, values snap to whole 1/60 s steps', () => {
  assert.equal(parseLoop(''), 0);
  assert.equal(parseLoop('?loop'), 10);
  assert.equal(parseLoop('?loop=8'), 8);
  assert.equal(parseLoop('?loop=7.004'), 7);
  assert.equal(parseLoop('?loop=abc'), 10);
  assert.equal(parseLoop('?loop=0.5'), 2, 'clamped to the 2 s minimum');
  assert.equal(parseLoop('?loop=500'), 120, 'clamped to the 120 s maximum');
  assert.equal(Math.round(parseLoop('?loop=8') / STEP), 480);
});

test('snapRad / snapCycles make every rate whole-cycles-per-loop, and are identity when off', () => {
  for (const T of [6, 10, 12.5]) {
    for (const w of [0.37, 0.72, 2.4, 3.45, 22, 25]) {
      const s = snapRad(w, T);
      assert.ok(periodic((t) => Math.sin(t * s + 0.3), T), `sin(${w}) @T=${T}`);
      assert.ok(Math.abs(s - w) <= Math.PI / T + 1e-9 || s === TAU / T, 'snaps to the nearest harmonic (min. one cycle)');
    }
    for (const r of [0.105, 0.12, 0.28, 0.55, 1 / 28]) {
      const s = snapCycles(r, T);
      assert.ok(Number.isInteger(Math.round(s * T * 1e9) / 1e9), `${r} cycles/s @T=${T}`);
    }
  }
  assert.equal(snapRad(2.4, 0), 2.4);
  assert.equal(snapCycles(0.28, 0), 0.28);
  assert.equal(snapRad(0.01, 10), TAU / 10, 'slow rates still complete one cycle');
});

test('wrapStep folds any step index (including the negative pre-roll) into one loop', () => {
  assert.equal(wrapStep(0, 600), 0);
  assert.equal(wrapStep(600, 600), 0);
  assert.equal(wrapStep(-1, 600), 599);
  assert.equal(wrapStep(-6001, 600), 599);
});
