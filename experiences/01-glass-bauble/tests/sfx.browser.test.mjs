import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const url = process.env.BAUBLE_URL ?? 'http://127.0.0.1:5191/';
let browser, errors = [];
before(async () => { browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'] }); });
after(async () => { await browser?.close(); });
const open = async (q) => {
  const page = await browser.newPage({ viewport: { width: 540, height: 675 } });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.text()) && errors.push(m.text()));
  await page.goto(url + q);
  return page;
};

test('sfx: every sound is audible, never clips, and dies away; same seed = same sound', async () => {
  const page = await open('?sfx=0');
  await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
  const r = await page.evaluate(async () => {
    const { createSfx } = await import('/src/sfx.js');
    const sr = 48000;
    const render = async (fn, dur) => { const c = new OfflineAudioContext(2, sr * dur, sr), f = createSfx(c); fn(f); const b = await c.startRendering(); return [b.getChannelData(0), b.getChannelData(1)]; };
    const stats = (ch, s, e) => { let pk = 0, ss = 0, n = 0; for (const d of ch) for (let i = Math.floor(s * sr); i < Math.floor(e * sr); i++) { pk = Math.max(pk, Math.abs(d[i])); ss += d[i] * d[i]; n++; } return { peak: pk, rmsDb: 10 * Math.log10(ss / n + 1e-12) }; };
    const out = {};
    for (const [name, fn] of [['grab', (f) => f.grab({ seed: 1, at: 0.1 })], ['yank', (f) => f.yank({ seed: 1, at: 0.1 })], ['release', (f) => f.release(1, { seed: 1, at: 0.1 })]]) {
      const a = await render(fn, 12);
      out[name] = { body: stats(a, 0.1, 1.0), tail: stats(a, 11, 12), all: stats(a, 0, 12) };
    }
    const a = await render((f) => f.release(1, { seed: 9, at: 0.1 }), 3), b = await render((f) => f.release(1, { seed: 9, at: 0.1 }), 3);
    let diff = 0; for (let i = 0; i < a[0].length; i++) diff = Math.max(diff, Math.abs(a[0][i] - b[0][i]));
    out.diff = diff;
    return out;
  });
  for (const k of ['grab', 'yank', 'release']) {
    const floor = k === 'grab' ? -48 : -40;   // the touch is deliberately a whisper
    assert.ok(r[k].body.rmsDb > floor, `${k} audible: ${r[k].body.rmsDb.toFixed(1)} dB`);
    assert.ok(r[k].all.peak < 0.9, `${k} clips: peak ${r[k].all.peak}`);
    assert.ok(r[k].tail.peak < 0.002, `${k} still ringing at 11 s: ${r[k].tail.peak}`);
  }
  assert.ok(r.release.body.rmsDb > r.grab.body.rmsDb + 10, 'release is the big moment, the touch is subtle');
  assert.ok(r.grab.all.peak < 0.12, `touch must stay subtle: peak ${r.grab.all.peak}`);
  assert.ok(r.diff < 1e-5, `same seed differs by ${r.diff}`);
  await page.close();
});

test('sfx: touching, pulling and releasing the ball plays grab -> release; a click plays yank', async () => {
  const page = await open('');
  await page.waitForFunction(() => window.__bauble && document.body.classList.contains('ready'), null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  const c = await page.evaluate(() => { const b = window.__bauble, v = b.ornament.getWorldPosition(new b.THREE.Vector3()).project(b.camera); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight + 30]; });
  await page.mouse.move(...c); await page.mouse.down();
  for (let i = 1; i <= 10; i++) { await page.mouse.move(c[0] - 110 * i / 10, c[1] + 110 * i / 10); await page.waitForTimeout(40); }
  await page.mouse.up();
  await page.waitForTimeout(1500);
  await page.mouse.click(...c);
  await page.mouse.click(20, 20);   // background: no sound
  await page.waitForTimeout(300);
  const log = await page.evaluate(() => window.__bauble.sfxLog.map((e) => `${e.name}:${e.state}`));
  assert.deepEqual(log, ['grab:running', 'release:running', 'grab:running', 'yank:running']);
  assert.deepEqual(errors, []);
  await page.close();
});

test('sfx: ?loop&pull plays the scripted pull in real time but stays silent during pre-roll; ?sfx=0 is silent', async () => {
  const page = await open('?loop=12&pull=1');
  await page.waitForFunction(() => document.body.dataset.loopStart && window.__bauble, null, { timeout: 60000 });
  assert.equal(await page.evaluate(() => window.__bauble.sfxLog.length), 0, 'no sound from the 150 s silent pre-roll');
  await page.waitForFunction(() => window.__bauble.sfxLog.some((e) => e.name === 'release'), null, { timeout: 60000 });
  await page.close();
  const mute = await open('?sfx=0');
  await mute.waitForFunction(() => window.__bauble, null, { timeout: 60000 });
  assert.equal(await mute.evaluate(() => window.__bauble.sfx), null);
  await mute.close();
  assert.deepEqual(errors, []);
});
