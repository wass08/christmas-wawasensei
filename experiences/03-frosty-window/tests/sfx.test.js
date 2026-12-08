import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeVoiceParams } from '../src/sfx.js';

describe('src/sfx.js (computeVoiceParams)', () => {
  it('returns silent gains when all inputs are zero', () => {
    const p = computeVoiceParams({ breath: 0, fingerSpeed: 0, fingerPressure: 1, frostRate: 0 });
    assert.equal(p.breathGain, 0);
    assert.equal(p.squeakGain, 0);
    assert.equal(p.swishGain, 0);
    assert.equal(p.frostClickRate, 0);
  });

  it('keeps breath formants in the warm low-mid band and swells with level', () => {
    const lo = computeVoiceParams({ breath: 0.2 });
    const hi = computeVoiceParams({ breath: 1.0 });
    assert.ok(hi.breathGain > lo.breathGain * 4);
    assert.ok(hi.breathF1 > lo.breathF1 && hi.breathF1 < 600);
    assert.ok(hi.breathF2 > lo.breathF2 && hi.breathF2 < 1400);
  });

  it('transitions from soft rubbery squeak when slow to smooth wet swish when fast', () => {
    const slow = computeVoiceParams({ fingerSpeed: 0.09, fingerPressure: 0.9 });
    const fast = computeVoiceParams({ fingerSpeed: 0.42, fingerPressure: 0.9 });

    assert.ok(slow.squeakGain > 0.02, `expected audible slow squeak, got ${slow.squeakGain}`);
    assert.ok(fast.squeakGain < slow.squeakGain * 0.25, 'squeak should melt away at high speed');
    assert.ok(fast.swishGain > slow.swishGain * 2.5, 'wet swish should rise smoothly with speed');
    assert.ok(fast.swishFreq > slow.swishFreq && fast.swishFreq <= 1400);
  });

  it('scales frost crystal crackle density smoothly with frostRate and guards non-finite inputs', () => {
    const r0 = computeVoiceParams({ frostRate: 0.01 });
    const rMid = computeVoiceParams({ frostRate: 0.5 });
    const rHi = computeVoiceParams({ frostRate: 1.0 });
    assert.equal(r0.frostClickRate, 0);
    assert.ok(rMid.frostClickRate > 2 && rMid.frostClickRate < rHi.frostClickRate);
    assert.ok(rHi.frostClickRate <= 15);

    const safe = computeVoiceParams({ breath: NaN, fingerSpeed: -5, fingerPressure: Infinity, frostRate: 2 });
    assert.equal(safe.breathGain, 0);
    assert.equal(safe.swishGain, 0);
    assert.ok(Number.isFinite(safe.frostClickRate));
  });
});
