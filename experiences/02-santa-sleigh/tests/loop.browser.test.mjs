// Browser checks for ?loop (Chrome + WebGPU through Playwright, own Vite server on a free port).
// Run: node --test tests/loop.browser.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { createServer } from 'vite';

const T = 24, STEPS = T * 60;
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
await server.listen();
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu'] });
test.after(async () => { await browser.close(); await server.close(); });

async function open(w, h, loop = '') {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${url}?loop${loop}&mode=auto&ui=0&sfx=0`);
  await page.waitForFunction(() => document.body.dataset.loopStart, null, { timeout: 90000 });
  await page.evaluate(() => window.__loop.pause());
  return { page, errors };
}
// the canvas alone (scene pixels, without the title/logo overlay)
const grab = async (page) => PNG.sync.read(Buffer.from((await page.evaluate(() => document.querySelector('canvas').toDataURL('image/png'))).split(',')[1], 'base64'));
const at = async (page, k) => { await page.evaluate((k) => window.__loop.seek(k), k); return grab(page); };
const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.data.length; i++) if ((i & 3) !== 3) m = Math.max(m, Math.abs(a.data[i] - b.data[i])); return m; };
const meanDiff = (a, b) => { let s = 0, n = 0; for (let i = 0; i < a.data.length; i++) if ((i & 3) !== 3) { s += Math.abs(a.data[i] - b.data[i]); n++; } return s / n; };
const countOver = (a, b, th) => { let c = 0; for (let i = 0; i < a.data.length; i += 4) if (Math.max(...[0, 1, 2].map((j) => Math.abs(a.data[i + j] - b.data[i + j]))) > th) c++; return c; };
const probe = (page, k) => page.evaluate(async (k) => { await window.__loop.seek(k); return window.__loop.probe(); }, k);
// pixels the team (reindeer, sleigh, harness, stardust) contributes to step k
async function teamPixels(page, k) {
  const withTeam = await at(page, k);
  await page.evaluate(() => window.__loop.setTeamVisible(false));
  const without = await at(page, k);
  await page.evaluate(() => window.__loop.setTeamVisible(true));
  return countOver(withTeam, without, 2);
}

for (const [w, h, name] of [[960, 540, '16:9'], [540, 675, '4:5'], [540, 960, '9:16']]) {
  test(`?loop at ${name}: one continuous shot, empty village at both ends, the pass in between, no seam`, async () => {
    const { page, errors } = await open(w, h);
    const info = await page.evaluate(() => ({ T: window.__loop.T, steps: window.__loop.steps, plan: window.__loop.plan,
      title: getComputedStyle(document.querySelector('[data-testid="title"]')).opacity,
      brand: getComputedStyle(document.querySelector('[data-testid="brand-logo"]')).opacity }));
    assert.deepEqual([info.T, info.steps], [T, STEPS], 'bare ?loop is the 24 s shot');
    assert.equal(info.title, '1', 'title already visible on frame 0 (no intro fade)');
    assert.equal(info.brand, '0.92', 'logo already visible on frame 0');
    const p = info.plan;
    assert.ok(p.enter >= 1.2 && p.enter <= 2.0, `team enters at ${p.enter}s`);
    assert.ok(p.leave <= T - 4 && p.leave >= T - 6, `team has left by ${p.leave}s`);
    assert.ok(p.speedApproach > 4 && p.speedApproach < 14 && p.speedHero > 4 && p.speedHero < 14, JSON.stringify(p));
    // no team or stardust pixels in the first and last second (checked by hiding the team)
    for (const k of [0, 15, 30, 45, 60, STEPS - 60, STEPS - 45, STEPS - 30, STEPS - 15, STEPS - 1]) {
      assert.equal(await teamPixels(page, k), 0, `team/stardust pixels at step ${k}`);
    }
    // ...and a real pass in between: in frame by 2.2 s, well on screen at the beat over the tree
    assert.ok(await teamPixels(page, 132) > 0, 'team in frame at 2.2 s');
    assert.ok(await teamPixels(page, Math.round(p.hero * 60)) > 200, 'team well in frame over the tree');
    const visible = [];
    for (let k = 0; k < STEPS; k += 30) if ((await probe(page, k)).teamInFrame) visible.push(k);
    assert.ok(visible.length >= 30, `team on screen in ${visible.length}/48 samples`);
    // seam: frame 1439 -> frame 0 looks like any other pair of neighbouring frames
    const pairs = [];
    for (const k of [1, 240, 480, 640, 900, 1200, 1300, STEPS - 1]) pairs.push(meanDiff(await at(page, k - 1), await at(page, k)));
    const seam = meanDiff(await at(page, STEPS - 1), await at(page, 0));
    assert.ok(seam <= Math.max(...pairs), `seam ${seam.toFixed(3)} vs neighbouring pairs ${pairs.map((x) => x.toFixed(3))}`);
    // camera: position, target and lens change across the wrap exactly like everywhere else
    const cam = await page.evaluate(() => {
      const L = window.__loop, n = L.steps;
      const ch = (c) => [...c.pos, ...c.look, c.fov];
      const P = []; for (let k = -2; k <= n + 2; k++) P.push(ch(L.cameraAt(k)));
      const v = (k, i) => P[k + 2][i] - P[k + 1][i];             // velocity at step k
      const a = (k, i) => v(k + 1, i) - v(k, i);                   // acceleration
      const res = { wrapJump: 0, maxAccel: 0, wrapAccel: 0, maxJerk: 0, wrapJerk: 0 };
      for (let i = 0; i < 7; i++) {
        res.wrapJump = Math.max(res.wrapJump, Math.abs(P[n + 2][i] - P[2][i]));       // pose(n) vs pose(0)
        for (let k = 1; k < n; k++) {
          res.maxAccel = Math.max(res.maxAccel, Math.abs(a(k, i)));
          res.maxJerk = Math.max(res.maxJerk, Math.abs(a(k, i) - a(k - 1, i)));
        }
        res.wrapAccel = Math.max(res.wrapAccel, Math.abs(a(0, i)), Math.abs(a(n, i)));
        res.wrapJerk = Math.max(res.wrapJerk, Math.abs(a(0, i) - a(-1, i)), Math.abs(a(n, i) - a(n - 1, i)));
      }
      return res;
    });
    assert.ok(cam.wrapJump < 1e-9, `camera pose at step ${STEPS} differs from step 0 by ${cam.wrapJump}`);
    assert.ok(cam.wrapAccel <= cam.maxAccel && cam.wrapJerk <= cam.maxJerk * 1.01, JSON.stringify(cam));
    assert.deepEqual(errors, []);
    await page.close();
  });
}

test('?loop: frame k depends only on k mod 1440 (any seek order), every time rate is periodic', async () => {
  const { page, errors } = await open(540, 675);
  // CPU state: direct seek == seek one period later == sequential steps == after seeking backwards
  const st = (k) => page.evaluate(async (k) => { await window.__loop.seek(k); return window.__loop.state(); }, k);
  const s700 = await st(700);
  const s2140 = await st(700 + STEPS);
  await st(650); for (let k = 651; k < 700; k++) await page.evaluate((k) => window.__loop.seek(k), k);
  const seq = await page.evaluate(async () => { await window.__loop.seek(700); return window.__loop.state(); });
  await st(1100);
  const back = await st(700);
  const worst = (x, y) => Math.max(...x.map((v, i) => Math.abs(v - y[i])));
  assert.equal(worst(s700, s2140), 0, 'state at k and k + period');
  assert.equal(worst(s700, seq), 0, 'state after sequential stepping');
  assert.equal(worst(s700, back), 0, 'state after seeking backwards');

  // pixels: same frame from different histories, and one period later
  for (const k of [12, 400, 1000]) {
    const f1 = await at(page, k);
    await at(page, k + 517);
    const f2 = await at(page, k + STEPS);
    assert.ok(maxDiff(f1, f2) <= 1, `frame ${k} vs ${k + STEPS}: ${maxDiff(f1, f2)}`);
  }
  assert.ok(maxDiff(await at(page, STEPS - 1), await at(page, -1)) <= 1);

  // Every time-driven consumer (shaders on uTime, clouds, tree light, grain) must give the same
  // frame with time shifted by whole loops (pixel max, so one drifting bulb is caught). Shifts may
  // flip a few isolated sprite-edge pixels (float32 clock precision; at most 2 seen for one loop),
  // an un-snapped rate changes a whole bulb or sprite (dozens of pixels, max ~90).
  for (const k of [317, 811]) {
    const ref = await at(page, k);
    await page.evaluate(() => window.__loop.retime(1));
    const one = await grab(page);
    const c1 = countOver(ref, one, 2), m1 = maxDiff(ref, one);
    assert.ok(c1 <= 3 && m1 <= 12, `step ${k}: a time rate is not periodic (${c1} pixels, max change ${m1} one loop later)`);
    for (const n of [3, 7]) {
      await page.evaluate((n) => window.__loop.retime(n), n);
      const c = countOver(ref, await grab(page), 2);
      assert.ok(c <= 4, `step ${k}: ${c} pixels changed after ${n} loops`);
    }
    await page.evaluate(() => window.__loop.retime(0));
  }
  // the scene does animate between neighbouring steps
  assert.ok(maxDiff(await at(page, 500), await at(page, 501)) > 10);

  // sound telemetry: one entry per step, with loop time, on an even beat grid
  const tl = await page.evaluate(() => { const t = window.__loop.telemetry(); return { n: t.tele.length, beats: t.beatRate * t.T, first: t.tele[0], last: t.tele[t.tele.length - 1] }; });
  assert.equal(tl.n, STEPS);
  assert.ok(Math.abs(tl.beats - Math.round(tl.beats)) < 1e-9 && Math.round(tl.beats) % 2 === 0);
  assert.equal(tl.first.loopTime, 0);
  assert.ok(Math.abs(tl.last.loopTime - (STEPS - 1) / 60) < 1e-9);
  assert.deepEqual(errors, []);
  await page.close();
});

test('?loop=20 still works (shorter period, same single shot)', async () => {
  const { page, errors } = await open(540, 675, '=20');
  const p = await page.evaluate(() => ({ T: window.__loop.T, steps: window.__loop.steps, plan: window.__loop.plan }));
  assert.deepEqual([p.T, p.steps], [20, 1200]);
  assert.ok(p.plan.enter >= 1.2 && p.plan.leave <= 16, JSON.stringify(p.plan));
  assert.equal(await teamPixels(page, 0), 0);
  assert.equal(await teamPixels(page, 1199), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test('?loop plays in real time (fixed 1/60 s steps) and wraps', async () => {
  const { page, errors } = await open(480, 600);
  await page.evaluate(async (k) => { await window.__loop.seek(k); window.__loop.resume(); }, STEPS - 50);
  await page.waitForFunction((n) => window.__loop.k > n, STEPS + 15, { timeout: 20000 });
  const p = await page.evaluate(() => window.__loop.probe());
  assert.equal(p.pass, 'hero');
  assert.ok(p.kw < 600);
  assert.deepEqual(errors, []);
  await page.close();
});
