import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeVoiceParams } from '../src/sfx.js';

describe('src/sfx.js (computeVoiceParams)', () => {
  it('returns silent gains when all inputs are zero', () => {
    const p = computeVoiceParams({ breath: 0, fingerSpeed: 0, fingerPressure: 1, frostRate: 0 });
    assert.equal(p.breathGain, 0);
    assert.equal(p.rubGain, 0);
    assert.equal(p.frostClickRate, 0);
  });

  it('keeps breath soft, non-resonant, and fading naturally as a hold continues', () => {
    const start = computeVoiceParams({ breath: 1.0, breathAge: 0.15 });
    const mid = computeVoiceParams({ breath: 1.0, breathAge: 0.9 });
    const longHold = computeVoiceParams({ breath: 1.0, breathAge: 2.0 });
    assert.ok(start.breathGain > 0.05 && start.breathGain <= 0.18);
    assert.ok(mid.breathGain < start.breathGain * 0.45, 'breath should fade after initial exhale');
    assert.ok(longHold.breathGain < start.breathGain * 0.08, 'breath should nearly vanish on long hold');
    assert.ok(start.breathCutoff >= 1200 && start.breathCutoff <= 2000);
  });

  it('produces a very faint smooth wet-glass rub that scales gently with speed and stays zero at rest', () => {
    const rest = computeVoiceParams({ fingerSpeed: 0.001, fingerPressure: 0.9 });
    const slow = computeVoiceParams({ fingerSpeed: 0.08, fingerPressure: 0.9 });
    const fast = computeVoiceParams({ fingerSpeed: 0.42, fingerPressure: 0.9 });

    assert.equal(rest.rubGain, 0);
    assert.ok(slow.rubGain > 0 && slow.rubGain < 0.03);
    assert.ok(fast.rubGain > slow.rubGain * 3 && fast.rubGain <= 0.09);
    assert.ok(fast.rubFreq > slow.rubFreq && fast.rubFreq <= 1800);
  });

  it('keeps frost micro-crackle density sparse and guards non-finite inputs', () => {
    const r0 = computeVoiceParams({ frostRate: 0.02 });
    const rMid = computeVoiceParams({ frostRate: 0.5 });
    const rHi = computeVoiceParams({ frostRate: 1.0 });
    assert.equal(r0.frostClickRate, 0);
    assert.ok(rMid.frostClickRate > 0.5 && rMid.frostClickRate < rHi.frostClickRate);
    assert.ok(rHi.frostClickRate <= 3.0, 'frost growth must stay sparse, never a continuous fizz');

    const safe = computeVoiceParams({ breath: NaN, breathAge: -2, fingerSpeed: -5, fingerPressure: Infinity, frostRate: 2 });
    assert.equal(safe.breathGain, 0);
    assert.equal(safe.rubGain, 0);
    assert.ok(Number.isFinite(safe.frostClickRate));
  });
});
