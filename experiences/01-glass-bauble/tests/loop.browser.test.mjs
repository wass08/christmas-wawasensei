// Browser checks for ?loop: the page must repeat exactly every loop period and have no seam.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { createServer } from 'vite';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } });
await server.listen();
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu'] });
const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
test.after(async () => { await browser.close(); await server.close(); });

const grab = async () => PNG.sync.read(await page.locator('canvas').screenshot({ scale: 'css' }));
// Max over 16x16 tiles of the mean absolute RGB difference: catches a small local pop.
function tileDiff(a, b) {
  let worst = 0;
  for (let ty = 0; ty < a.height; ty += 16) for (let tx = 0; tx < a.width; tx += 16) {
    let s = 0, n = 0;
    for (let y = ty; y < Math.min(ty + 16, a.height); y++) for (let x = tx; x < Math.min(tx + 16, a.width); x++) {
      const o = (y * a.width + x) * 4;
      s += Math.abs(a.data[o] - b.data[o]) + Math.abs(a.data[o + 1] - b.data[o + 1]) + Math.abs(a.data[o + 2] - b.data[o + 2]);
      n += 3;
    }
    worst = Math.max(worst, s / n);
  }
  return worst;
}
const at = async (k) => { await page.evaluate((k) => window.__loop.seek(k), k); return grab(); };

test('?loop=8 repeats exactly every period with no seam, no intro fade', async () => {
  await page.goto(`${url}?loop=8`);
  await page.waitForFunction(() => document.body.dataset.loopStart, null, { timeout: 60000 });
  const info = await page.evaluate(() => ({ T: window.__loop.T, steps: window.__loop.steps,
    brand: getComputedStyle(document.querySelector('.brand')).opacity,
    title: getComputedStyle(document.querySelector('[data-testid="title"]')).opacity }));
  assert.deepEqual([info.T, info.steps], [8, 480]);
  assert.equal(info.brand, '0.92', 'logo already at full opacity at t=0');
  assert.equal(info.title, '1', 'title already visible at t=0');

  await page.evaluate(() => { window.__loop.pause(); window.__loop.holdGrain(true); });
  // State-level periodicity after one full period (CPU springs + ornament pose)
  const drift = await page.evaluate(() => window.__loop.periodError());
  assert.ok(drift < 1e-4, `state differs after one period by ${drift}`);

  // seeks only move forward: work in the next whole period after the current step
  const base = (Math.floor((await page.evaluate(() => window.__loop.k)) / 480) + 1) * 480;
  const ordinary = [];
  for (const k of [60, 200, 333]) ordinary.push(tileDiff(await at(base + k), await at(base + k + 1)));
  const typical = Math.max(...ordinary);
  const a = await at(base + 400);
  const seam = tileDiff(await at(base + 479), await at(base + 480));
  assert.ok(seam <= typical * 1.6 + 0.5, `seam ${seam.toFixed(2)} vs typical step ${typical.toFixed(2)}`);
  const b = await at(base + 400 + 480);
  assert.ok(tileDiff(a, b) < 0.6, `frame k vs k+period differs: ${tileDiff(a, b)}`);
  assert.ok(typical > 0.05, 'scene actually animates between steps');

  // Every time-driven shader/JS rate must be whole-cycles-per-loop: shifting time by whole
  // loops at a fixed step must leave the frame unchanged (pixel max, not tile mean, so a
  // single tiny fairy bulb that drifts is caught).
  const ref = await grab();
  let worst = 0;
  for (const n of [1, 3, 7]) {
    await page.evaluate((n) => window.__loop.retime(n), n);
    const img = await grab();
    for (let i = 0; i < ref.data.length; i++) if ((i & 3) !== 3) worst = Math.max(worst, Math.abs(ref.data[i] - img.data[i]));
  }
  await page.evaluate(() => window.__loop.retime(0));
  assert.ok(worst <= 2, `a time-driven rate is not periodic: max pixel change ${worst} after shifting whole loops`);
  assert.deepEqual(errors, []);
});

test('?loop=12&pull=1 includes a scripted pull + flurry and still repeats exactly', async () => {
  await page.goto(`${url}?loop=12&pull=1`);
  await page.waitForFunction(() => document.body.dataset.loopStart && window.__bauble, null, { timeout: 60000 });
  await page.evaluate(() => { window.__loop.pause(); window.__loop.holdGrain(true); });
  const drift = await page.evaluate(() => window.__loop.periodError());
  assert.ok(drift < 1e-4, `state differs after one period by ${drift}`);
  const P = 720;
  const base = (Math.floor((await page.evaluate(() => window.__loop.k)) / P) + 1) * P;
  // visible flakes, read back from the GPU particle buffer (vis = .w)
  const visible = () => page.evaluate(async () => {
    const b = window.__bauble, arr = new Float32Array(await b.renderer.getArrayBufferAsync(b.snow.buffers.posLife.value));
    let n = 0; for (let i = 3; i < arr.length; i += 4) if (arr[i] > 0.5) n++; return n;
  });
  await at(base + 30);
  const calm = await visible();
  // the ball is actually pulled during the drag window (1.0-1.9 s)
  await page.evaluate((k) => window.__loop.seek(k), base + 100);
  const pulled = await page.evaluate(() => ({ p: Math.hypot(...window.__bauble.rig.p), grabbed: window.__bauble.rig.grabbed }));
  assert.ok(pulled.grabbed && pulled.p > 0.4, `scripted pull: ${JSON.stringify(pulled)}`);
  await at(base + 114 + 90);                       // 1.5 s after release
  const flurry = await visible();
  assert.ok(flurry > 15000 && calm < 7000, `visible flakes: calm ${calm}, flurry ${flurry}`);
  await at(base + P + 50);                          // next period, just before its pull: all landed
  const after = await visible();
  assert.ok(Math.abs(after - calm) < 50, `flakes back to rest before the next pull: ${after} vs ${calm}`);
  const a = await at(base + P + 300), b = await at(base + 2 * P + 300);
  assert.ok(tileDiff(a, b) < 0.6, `mid-flurry frame vs one period later: ${tileDiff(a, b)}`);
  // flakes may still be flying at the wrap: the seam step must look like its neighbour steps
  const f0 = await at(base + 3 * P - 2), f1 = await at(base + 3 * P - 1), f2 = await at(base + 3 * P), f3 = await at(base + 3 * P + 1);
  const typical = Math.max(tileDiff(f0, f1), tileDiff(f2, f3)), seam = tileDiff(f1, f2);
  assert.ok(seam <= typical * 1.6 + 0.5, `seam ${seam.toFixed(2)} vs neighbouring steps ${typical.toFixed(2)}`);
  assert.deepEqual(errors, []);
});

test('title is set in the requested type, and normal mode keeps the intro fade', async () => {
  await page.goto(url);
  await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
  const t = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="title"]');
    const name = el.querySelector('.title-name'), num = el.querySelector('.title-num');
    const s = (e) => getComputedStyle(e);
    return {
      text: el.textContent.replace(/\s+/g, ' ').trim(),
      name: [s(name).fontFamily, s(name).fontStyle, s(name).fontWeight, s(name).color],
      num: [s(num).fontFamily, s(num).fontWeight, s(num).color, s(num).textTransform],
      fonts: [document.fonts.check('italic 500 20px "Cormorant Garamond"'), document.fonts.check('500 20px "JetBrains Mono"')],
      loopApi: 'seek' in (window.__loop ?? {}),
    };
  });
  assert.equal(t.text, 'Christmas Experience #1');
  assert.match(t.name[0], /Cormorant Garamond/);
  assert.deepEqual(t.name.slice(1), ['italic', '500', 'rgb(244, 236, 223)']);
  assert.match(t.num[0], /JetBrains Mono/);
  assert.deepEqual(t.num.slice(1), ['500', 'rgb(217, 184, 120)', 'uppercase']);
  assert.deepEqual(t.fonts, [true, true]);
  assert.equal(t.loopApi, false);
  assert.deepEqual(errors, []);
});
