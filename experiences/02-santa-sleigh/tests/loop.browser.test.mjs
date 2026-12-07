// Browser checks for ?loop=20 (Chrome + WebGPU through Playwright, own Vite server on a free port).
// Run: node --test tests/loop.browser.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { createServer } from 'vite';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
await server.listen();
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu'] });
test.after(async () => { await browser.close(); await server.close(); });

async function open(w, h) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${url}?loop=20&mode=auto&ui=0&sfx=0`);
  await page.waitForFunction(() => document.body.dataset.loopStart, null, { timeout: 90000 });
  await page.evaluate(() => window.__loop.pause());
  return { page, errors };
}
const grab = async (page) => PNG.sync.read(await page.locator('canvas').screenshot({ scale: 'css' }));
const at = async (page, k) => { await page.evaluate((k) => window.__loop.seek(k), k); return grab(page); };
const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.data.length; i++) if ((i & 3) !== 3) m = Math.max(m, Math.abs(a.data[i] - b.data[i])); return m; };
const probe = (page, k) => page.evaluate(async (k) => { await window.__loop.seek(k); return window.__loop.probe(); }, k);

for (const [w, h, name] of [[960, 540, '16:9'], [540, 675, '4:5'], [540, 960, '9:16']]) {
  test(`?loop=20 at ${name}: flyby then swoop, team bursts in by 1 s, cuts only while the team is out of frame`, async () => {
    const { page, errors } = await open(w, h);
    const info = await page.evaluate(() => ({ T: window.__loop.T, steps: window.__loop.steps, plan: window.__loop.plan,
      title: getComputedStyle(document.querySelector('[data-testid="title"]')).opacity,
      brand: getComputedStyle(document.querySelector('[data-testid="brand-logo"]')).opacity }));
    assert.deepEqual([info.T, info.steps], [20, 1200]);
    assert.equal(info.title, '1', 'title already visible on frame 0 (no intro fade)');
    assert.equal(info.brand, '0.92', 'logo already visible on frame 0');
    const [a, b] = info.plan.segs;
    assert.deepEqual([a.name, a.k0, b.name, b.k1], ['flyby', 0, 'swoop', 1200]);
    assert.equal(a.k1, b.k0);
    assert.ok(a.enter >= 0.4 && a.enter <= 1.0, `flyby enters at ${a.enter}s`);
    for (const k of [0, a.k1 - 1, a.k1, 1199]) assert.equal((await probe(page, k)).teamInFrame, false, `team visible at cut step ${k}`);
    assert.equal((await probe(page, 60)).teamInFrame, true, 'team in frame at 1.0 s');
    assert.equal((await probe(page, 0)).pass, 'flyby');
    assert.equal((await probe(page, 900)).pass, 'swoop');
    const visible = [];
    for (let k = 0; k < 1200; k += 30) if ((await probe(page, k)).teamInFrame) visible.push(k);
    assert.ok(visible.length >= 30, `team on screen in ${visible.length}/40 samples`);
    assert.deepEqual(errors, []);
    await page.close();
  });
}

test('?loop=20: frame k depends only on k mod 1200 (any seek order), every time rate is periodic', async () => {
  const { page, errors } = await open(540, 675);
  // CPU state: direct seek == seek one period later == sequential steps == after seeking backwards
  const st = (k) => page.evaluate(async (k) => { await window.__loop.seek(k); return window.__loop.state(); }, k);
  const s700 = await st(700);
  const s1900 = await st(1900);
  await st(650); for (let k = 651; k < 700; k++) await page.evaluate((k) => window.__loop.seek(k), k);
  const seq = await page.evaluate(async () => { await window.__loop.seek(700); return window.__loop.state(); });
  await st(1100);
  const back = await st(700);
  const worst = (x, y) => Math.max(...x.map((v, i) => Math.abs(v - y[i])));
  assert.equal(worst(s700, s1900), 0, 'state at k and k + period');
  assert.equal(worst(s700, seq), 0, 'state after sequential stepping');
  assert.equal(worst(s700, back), 0, 'state after seeking backwards');

  // pixels: same frame from different histories, and one period later
  for (const k of [12, 400, 1000]) {
    const f1 = await at(page, k);
    await at(page, k + 517);
    const f2 = await at(page, k + 1200);
    assert.ok(maxDiff(f1, f2) <= 1, `frame ${k} vs ${k + 1200}: ${maxDiff(f1, f2)}`);
  }
  // The frames around the wrap are the same cut as 1199 -> 0 one period earlier
  assert.ok(maxDiff(await at(page, 1199), await at(page, -1)) <= 1);

  // Every time-driven consumer (shaders on uTime, clouds, tree light, grain) must give the same
  // frame with time shifted by whole loops (pixel max, so one drifting bulb is caught). One loop
  // must be exact; 3 and 7 loops may flip a few isolated sprite-edge pixels (float32 clock precision).
  const countOver = (a, b, th) => { let c = 0; for (let i = 0; i < a.data.length; i += 4) if (Math.max(...[0, 1, 2].map((j) => Math.abs(a.data[i + j] - b.data[i + j]))) > th) c++; return c; };
  for (const k of [300, 800]) {
    const ref = await at(page, k);
    await page.evaluate(() => window.__loop.retime(1));
    const m1 = maxDiff(ref, await grab(page));
    assert.ok(m1 <= 2, `step ${k}: a time rate is not periodic (max pixel change ${m1} one loop later)`);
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
  const tl = await page.evaluate(() => { const t = window.__loop.telemetry(); return { n: t.tele.length, beats: t.beatRate * t.T, first: t.tele[0], last: t.tele[1199], events: t.events }; });
  assert.equal(tl.n, 1200);
  assert.ok(Math.abs(tl.beats - Math.round(tl.beats)) < 1e-9 && Math.round(tl.beats) % 2 === 0);
  assert.equal(tl.first.loopTime, 0);
  assert.ok(Math.abs(tl.last.loopTime - 1199 / 60) < 1e-9);
  assert.deepEqual(errors, []);
  await page.close();
});

test('?loop=20 plays in real time (fixed 1/60 s steps) and wraps', async () => {
  const { page, errors } = await open(480, 600);
  await page.evaluate(async () => { await window.__loop.seek(1150); window.__loop.resume(); });
  await page.waitForFunction(() => window.__loop.k > 1215, null, { timeout: 20000 });
  const p = await page.evaluate(() => window.__loop.probe());
  assert.equal(p.pass, 'flyby');
  assert.ok(p.kw < 600);
  assert.deepEqual(errors, []);
  await page.close();
});
