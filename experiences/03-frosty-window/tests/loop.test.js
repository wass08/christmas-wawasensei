import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  loopInput,
  getLoopDrips,
  LOOP_DEFAULTS,
  LOOP_PHASES,
  DEFAULT_SAFE_BOX,
} from '../src/loop.js';

describe('src/loop.js', () => {
  it('exports phase timing constants in monotonic order', () => {
    assert.ok(LOOP_PHASES.breathStart > 0 && LOOP_PHASES.breathStart <= 0.04);
    assert.ok(LOOP_PHASES.breathStart < LOOP_PHASES.breathPeak);
    assert.ok(LOOP_PHASES.breathPeak < LOOP_PHASES.breathEnd);
    assert.ok(LOOP_PHASES.breathEnd < LOOP_PHASES.writeStart);
    assert.ok(LOOP_PHASES.writeStart < LOOP_PHASES.writeEnd);
    assert.equal(LOOP_PHASES.writeEnd, LOOP_PHASES.regrowStart);
    assert.ok(LOOP_PHASES.regrowStart < LOOP_PHASES.regrowPeak);
    assert.ok(LOOP_PHASES.regrowPeak < LOOP_PHASES.regrowSettle);
    assert.ok(LOOP_PHASES.regrowSettle < 1.0);
  });

  it('starts frame 0 settled and triggers breath hook within ~0.35 s at T=12', () => {
    const f0 = loopInput(0, { T: 12 });
    assert.equal(f0.breath.active, false);
    assert.equal(f0.breath.level, 0);
    assert.equal(f0.finger.down, false);
    assert.equal(f0.regrowRate, 0);

    // Within ~0.35 s breath has begun (instant visual hook well before 1.3 s)
    const hook = loopInput(0.45, { T: 12 });
    assert.equal(hook.phase, 'breath');
    assert.equal(hook.breath.active, true);
    assert.ok(hook.breath.level > 0.02, `expected active breath by 0.45s, got ${hook.breath.level}`);

    // Peak breath around 1.2 s
    const peak = loopInput(1.3, { T: 12 });
    assert.equal(peak.phase, 'breath');
    assert.ok(peak.breath.level > 0.9, `expected peak breath near 1.3s, got ${peak.breath.level}`);
  });

  it('transitions cleanly through breath -> write -> regrow phases', () => {
    const T = 12;
    const seen = [];
    for (let i = 0; i < 240; i++) {
      const s = loopInput((i / 240) * T, { T });
      if (seen.at(-1) !== s.phase) seen.push(s.phase);
    }
    assert.deepEqual(seen, ['breath', 'write', 'regrow']);
  });

  it('is strictly deterministic and wraps seamlessly across periods and negative times', () => {
    const opts = { T: 12, text: 'merry-christmas', layout: 'two' };
    const assertClose = (a, b, eps = 1e-12) => {
      assert.equal(a.phase, b.phase);
      assert.equal(a.breath.active, b.breath.active);
      assert.equal(a.finger.down, b.finger.down);
      assert.equal(a.strokeIndex, b.strokeIndex);
      assert.ok(Math.abs(a.breath.level - b.breath.level) < eps);
      assert.ok(Math.abs(a.breath.x - b.breath.x) < eps);
      assert.ok(Math.abs(a.breath.y - b.breath.y) < eps);
      assert.ok(Math.abs(a.finger.x - b.finger.x) < eps);
      assert.ok(Math.abs(a.finger.y - b.finger.y) < eps);
      assert.ok(Math.abs(a.finger.speed - b.finger.speed) < eps);
      assert.ok(Math.abs(a.regrowRate - b.regrowRate) < eps);
      assert.ok(Math.abs(a.loopTime - b.loopTime) < eps);
    };

    const probes = [0, 0.45, 1.5, 3.7, 6.2, 8.9, 11.85];
    for (const t of probes) {
      const a = loopInput(t, opts);
      assert.deepEqual(a, loopInput(t, opts)); // exact repeatability
      assertClose(a, loopInput(t + opts.T, opts));
      assertClose(a, loopInput(t + 3 * opts.T, opts));
      assertClose(a, loopInput(t - 2 * opts.T, opts));
    }

    // End of loop (just before T) matches settled frame 0 inputs (no breath, no finger, no active regrowth)
    const nearEnd = loopInput(11.999, opts);
    const frame0 = loopInput(0, opts);
    assert.equal(nearEnd.breath.active, frame0.breath.active);
    assert.equal(nearEnd.breath.level, frame0.breath.level);
    assert.equal(nearEnd.finger.down, frame0.finger.down);
    assert.equal(nearEnd.finger.speed, frame0.finger.speed);
    assert.equal(nearEnd.regrowRate, frame0.regrowRate);
  });

  it('keeps all breath and finger UV coordinates inside the safe box and [0, 1]', () => {
    const customBox = { u0: 0.12, u1: 0.52, v0: 0.28, v1: 0.74 };
    for (const [text, layout, box] of [
      ['merry-christmas', 'two', DEFAULT_SAFE_BOX],
      ['merry-christmas', 'one', DEFAULT_SAFE_BOX],
      ['heart', 'two', customBox],
      ['tree', 'two', customBox],
    ]) {
      let sawFingerDown = false;
      let sawMaxSpeed = 0;
      for (let i = 0; i < 300; i++) {
        const s = loopInput((i / 300) * 12, { T: 12, text, layout, box });
        assert.ok(s.breath.x >= box.u0 - 1e-9 && s.breath.x <= box.u1 + 1e-9);
        assert.ok(s.breath.y >= box.v0 - 1e-9 && s.breath.y <= box.v1 + 1e-9);
        assert.ok(s.finger.x >= box.u0 - 1e-9 && s.finger.x <= box.u1 + 1e-9);
        assert.ok(s.finger.y >= box.v0 - 1e-9 && s.finger.y <= box.v1 + 1e-9);
        if (s.finger.down) {
          sawFingerDown = true;
          sawMaxSpeed = Math.max(sawMaxSpeed, s.finger.speed);
        }
      }
      assert.ok(sawFingerDown, `${text} should touch the glass during write phase`);
      assert.ok(sawMaxSpeed > 0.05, `${text} should have positive finger speed`);
    }
  });

  it('produces deterministic, chronologically ordered drip events inside the safe box', () => {
    const d1 = getLoopDrips({ T: 12, seed: 42 });
    const d2 = getLoopDrips({ T: 12, seed: 42 });
    assert.deepEqual(d1, d2);
    assert.ok(d1.length >= 4);
    let lastT = -1;
    for (const d of d1) {
      assert.ok(d.t >= lastT);
      assert.ok(d.t >= LOOP_PHASES.writeStart * 12 && d.t <= LOOP_PHASES.regrowPeak * 12 + 1e-6);
      assert.ok(d.x >= DEFAULT_SAFE_BOX.u0 && d.x <= DEFAULT_SAFE_BOX.u1);
      assert.ok(d.y >= DEFAULT_SAFE_BOX.v0 && d.y <= DEFAULT_SAFE_BOX.v1);
      assert.ok(d.size > 0 && d.size <= 1);
      lastT = d.t;
    }
  });
});
