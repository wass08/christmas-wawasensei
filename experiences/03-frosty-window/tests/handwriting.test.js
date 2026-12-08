import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getStrokes, sampleAt, getBounds, STROKE_NAMES } from '../src/handwriting.js';

describe('src/handwriting.js', () => {
  it('exports expected preset names and aliases', () => {
    assert.deepEqual(STROKE_NAMES, ['merry-christmas', 'heart', 'tree']);
    const a = getStrokes('merry-christmas', { layout: 'two' });
    const b = getStrokes('Merry Christmas', { layout: 'two' });
    const c = getStrokes('merry', { layout: 'two' });
    assert.equal(a.length, b.length);
    assert.equal(a.length, c.length);
    assert.deepEqual(a[0].points[0], b[0].points[0]);
  });

  it('normalizes width to 1.0 and keeps baseline near y=0 for all presets', () => {
    for (const [name, opts] of [
      ['merry-christmas', { layout: 'two' }],
      ['merry-christmas', { layout: 'one' }],
      ['heart', {}],
      ['tree', {}],
    ]) {
      const strokes = getStrokes(name, opts);
      assert.ok(strokes.length >= 1, `${name} should have at least 1 stroke`);
      const b = getBounds(strokes);
      assert.ok(Math.abs(b.minX) < 1e-6, `${name} minX=${b.minX}`);
      assert.ok(Math.abs(b.maxX - 1) < 1e-6, `${name} maxX=${b.maxX}`);
      assert.ok(Math.abs(b.width - 1) < 1e-6, `${name} width=${b.width}`);
      assert.ok(b.height > 0.1, `${name} height=${b.height}`);
    }
  });

  it('produces taller aspect for layout="two" than layout="one"', () => {
    const two = getBounds(getStrokes('merry-christmas', { layout: 'two' }));
    const one = getBounds(getStrokes('merry-christmas', { layout: 'one' }));
    assert.ok(two.height > one.height * 2, `two.height (${two.height}) should be > 2x one.height (${one.height})`);
  });

  it('has strictly increasing timestamps, pauses between strokes, and natural diacritic order', () => {
    const strokes = getStrokes('merry-christmas', { layout: 'two', duration: 6.0 });
    assert.deepEqual(
      strokes.map((s) => s.label),
      ['Merry', 'Christmas', 'i-dot', 't-cross'],
    );

    let prevEnd = -1;
    for (const s of strokes) {
      assert.ok(s.points.length >= 3, `stroke ${s.label} should have >= 3 points`);
      let lastT = -Infinity;
      for (const [x, y, t] of s.points) {
        assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(t));
        assert.ok(t > lastT, `timestamps must strictly increase inside ${s.label}`);
        lastT = t;
      }
      if (prevEnd >= 0) {
        assert.ok(s.points[0][2] > prevEnd + 0.05, `expected pen-up pause before ${s.label}`);
      }
      prevEnd = lastT;
    }
    assert.ok(Math.abs(prevEnd - 6.0) < 1e-6, `final timestamp should match requested duration (got ${prevEnd})`);
  });

  it('varies human writing speed across curves vs straights', () => {
    const strokes = getStrokes('merry-christmas', { layout: 'two', duration: 5.4 });
    const b = getBounds(strokes);
    const speeds = [];
    for (let i = 0; i <= 200; i++) {
      const s = sampleAt(strokes, (i / 200) * b.duration);
      if (s.down && s.speed > 0) speeds.push(s.speed);
    }
    assert.ok(speeds.length > 100);
    const minS = Math.min(...speeds);
    const maxS = Math.max(...speeds);
    assert.ok(maxS > minS * 1.5, `expected speed modulation (min=${minS.toFixed(3)}, max=${maxS.toFixed(3)})`);
  });

  it('sampleAt reports pen-up before start, during gaps, and after end, and smooth positions', () => {
    const strokes = getStrokes('merry-christmas', { layout: 'two', duration: 5.0 });
    const before = sampleAt(strokes, -0.5);
    assert.equal(before.down, false);
    assert.equal(before.speed, 0);

    const after = sampleAt(strokes, 5.5);
    assert.equal(after.down, false);
    assert.equal(after.speed, 0);
    assert.equal(after.progress, 1);

    // Mid-gap between "Merry" and "Christmas"
    const tGap = 0.5 * (strokes[0].points.at(-1)[2] + strokes[1].points[0][2]);
    const gap = sampleAt(strokes, tGap);
    assert.equal(gap.down, false);
    assert.equal(gap.speed, 0);

    // Mid-stroke inside "Merry"
    const midPt = strokes[0].points[Math.floor(strokes[0].points.length / 2)];
    const mid = sampleAt(strokes, midPt[2]);
    assert.equal(mid.down, true);
    assert.equal(mid.strokeIndex, 0);
    assert.ok(Math.hypot(mid.x - midPt[0], mid.y - midPt[1]) < 1e-6);
    assert.ok(mid.speed > 0);
  });

  it('throws clear errors on invalid preset or layout', () => {
    assert.throws(() => getStrokes('unknown-shape'));
    assert.throws(() => getStrokes('merry-christmas', { layout: 'three' }));
  });
});
