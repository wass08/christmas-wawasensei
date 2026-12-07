// Offline loop soundtrack: renders the procedural SFX (src/sfx.js) for the ?loop timeline into a
// seamless 48 kHz stereo WAV, from the page's own per-step telemetry (camera distance, screen x,
// speed, radial velocity, gallop cadence, visibility), so the sound matches the picture frame for frame.
//
// It renders 3 periods in an OfflineAudioContext and keeps the 2nd one: reverb and bell tails
// from the end of the loop are already ringing at its start, and its end is followed by more
// audio (Chrome's last rendered ~0.3 s differs slightly), so the file loops with no seam.
// The timeline is calibrated per aspect ratio, so render one WAV per viewport you record.
//
//   node scripts/loop-audio.mjs out.wav [--size 540x675] [--loop 20] [--url http://127.0.0.1:5192/] [--check]
//
// --check renders a 4th period and reports how far periods 2 and 3 differ (should be ~1e-4 or less).
// Needs the dev server running (npm run dev).
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const VALUED = ['--size', '--loop', '--url'];
const outPath = resolve(args.find((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1])) ?? 'review/loop-audio.wav');
const [w, h] = opt('size', '540x675').split('x').map(Number);
const loop = Number(opt('loop', '20'));
const base = opt('url', 'http://127.0.0.1:5192/');
const check = args.includes('--check');
const SR = 48000;

const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu'] });
const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`${base}?loop=${loop}&mode=auto&ui=0&sfx=0`);
await page.waitForFunction(() => document.body.dataset.loopStart, null, { timeout: 90000 });

const res = await page.evaluate(async ({ SR, periods }) => {
  window.__loop.pause();
  const tl = window.__loop.telemetry();
  const plan = window.__loop.plan;
  const { createSfx } = await import('/src/sfx.js');
  const { T, steps, step } = tl;
  const len = Math.round(T * SR);
  const ctx = new OfflineAudioContext(2, len * periods, SR);
  const sfx = createSfx(ctx, { seed: 2026, loopT: T, events: tl.events, beatRate: tl.beatRate });
  for (let i = 0; i < steps * periods; i++) {
    const kw = i % steps;
    sfx.step(step, { ...tl.tele[kw], loopTime: kw / (steps / T) }, i / (steps / T));
  }
  const buf = await ctx.startRendering();
  const ch = [buf.getChannelData(0), buf.getChannelData(1)];
  const keep = ch.map((d) => d.subarray(len, 2 * len));   // 2nd period

  let pk = 0, ss = 0, step1 = 0;
  for (const d of keep) for (let i = 0; i < len; i++) {
    pk = Math.max(pk, Math.abs(d[i])); ss += d[i] * d[i];
    if (i) step1 = Math.max(step1, Math.abs(d[i] - d[i - 1]));
  }
  const seamJump = Math.max(...keep.map((d) => Math.abs(d[0] - d[len - 1])));
  let p23 = null;
  if (periods >= 4) {
    let m = 0, s2 = 0, at = 0;
    const bySec = new Array(Math.ceil(T)).fill(0);
    for (const d of ch) for (let i = 0; i < len; i++) {
      const e = Math.abs(d[len + i] - d[2 * len + i]);
      if (e > m) { m = e; at = i / SR; }
      const s = Math.floor(i / SR); if (e > bySec[s]) bySec[s] = e;
      s2 += e * e;
    }
    p23 = { maxAbs: m, at, rmsDb: 10 * Math.log10(s2 / (2 * len) + 1e-30), bySec: bySec.map((v) => +v.toExponential(1)) };
  }
  // interleaved 16-bit PCM, base64
  const pcm = new Int16Array(len * 2);
  for (let i = 0; i < len; i++) {
    pcm[2 * i] = Math.round(Math.max(-1, Math.min(1, keep[0][i])) * 32767);
    pcm[2 * i + 1] = Math.round(Math.max(-1, Math.min(1, keep[1][i])) * 32767);
  }
  const bytes = new Uint8Array(pcm.buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return {
    plan, T, len,
    stats: {
      peakDb: +(20 * Math.log10(pk + 1e-12)).toFixed(1),
      rmsDb: +(10 * Math.log10(ss / (2 * len) + 1e-30)).toFixed(1),
      seamJump: +seamJump.toFixed(5), maxSampleStep: +step1.toFixed(5),
      period2vs3: p23 && { maxAbs: +p23.maxAbs.toExponential(2), atSec: +p23.at.toFixed(3), rmsDb: +p23.rmsDb.toFixed(1), maxBySecond: p23.bySec },
    },
    b64: btoa(bin),
  };
}, { SR, periods: check ? 4 : 3 });
await browser.close();

const data = Buffer.from(res.b64, 'base64');
const out = Buffer.alloc(44 + data.length);
out.write('RIFF', 0); out.writeUInt32LE(36 + data.length, 4); out.write('WAVEfmt ', 8);
out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(2, 22);
out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 4, 28); out.writeUInt16LE(4, 32); out.writeUInt16LE(16, 34);
out.write('data', 36); out.writeUInt32LE(data.length, 40);
data.copy(out, 44);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, out);
console.log(JSON.stringify({ outPath, viewport: `${w}x${h}`, durationSec: res.len / SR, sampleRate: SR, channels: 2, plan: res.plan, stats: res.stats, errors }, null, 2));
