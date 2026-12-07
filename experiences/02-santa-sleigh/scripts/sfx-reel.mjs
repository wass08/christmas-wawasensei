// Offline SFX reel renderer: drives src/sfx.js with a scripted 25-second flight
// (quiet village night -> distant approach -> close overhead fly-by pass -> gentle exit
// -> second distant swoop & winter ambience) inside headed Chrome's OfflineAudioContext,
// writing 48 kHz 16-bit stereo WAV to review/sfx-reel.wav and printing peak & RMS levels.
//
// Usage: node scripts/sfx-reel.mjs [outputPath]
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const outPath = process.argv[2] || 'review/sfx-reel.wav';
mkdirSync(dirname(outPath), { recursive: true });

const browser = await chromium.launch({
  channel: 'chrome',
  headless: false,
  args: ['--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5192/?sfx=0&ui=0');
await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });

const result = await page.evaluate(async () => {
  const { createSfx } = await import('/src/sfx.js?v=' + Date.now());
  const sr = 48000;
  const dur = 25;
  const ctx = new OfflineAudioContext(2, sr * dur, sr);
  const sfx = createSfx(ctx, { seed: 2026 });

  // Scripted 25 s cinematic flight telemetry:
  //   0.0 - 2.5 s : serene winter night ambience (sleigh far off-screen)
  //   2.5 - 9.0 s : sleigh approaches from far right -> roars close overhead at ~7.5 s -> exits left
  //   9.0 - 13.5 s: quiet night gap with distant church bell & celesta over the village
  //   13.5 - 21.0 s: sweeping left-to-right village swoop (moderately close, warm jingle)
  //   21.0 - 25.0 s: receding into the moonlit distance + warm ambient tail
  const dt = 1 / 30;
  let prevDist = null;
  for (let i = 0; i < Math.floor(dur / dt); i++) {
    const t = i * dt;
    let distance = 95;
    let screenX = 0;
    let speed = 0;
    let cadence = 0.42;
    let onScreen = false;

    if (t >= 2.5 && t <= 10.5) {
      // Close fly-by pass: right (+1.1) -> overhead center (0) -> left (-1.1)
      const u = (t - 2.5) / 8.0;
      const x = 44 * (1 - 2 * u);
      const z = -22 + 34 * Math.sin(u * Math.PI);
      const camX = 0, camY = 12, camZ = 22;
      distance = Math.hypot(x - camX, 20 - camY, z - camZ);
      screenX = Math.max(-1.2, Math.min(1.2, x / Math.max(12, Math.abs(camZ - z) * 0.9)));
      speed = 9.5 + 3.5 * Math.sin(u * Math.PI);
      cadence = 0.48 + 0.16 * Math.sin(u * Math.PI);
      onScreen = u > 0.08 && u < 0.92;
    } else if (t >= 13.5 && t <= 22.5) {
      // Sweeping moon/village pass: left (-1.0) -> center -> upper-right (+1.1)
      const u = (t - 13.5) / 9.0;
      const x = -38 + 78 * u;
      const z = 4 - 22 * u;
      const camX = 0, camY = 17, camZ = 33;
      distance = Math.hypot(x - camX, 21 - camY, z - camZ);
      screenX = Math.max(-1.2, Math.min(1.2, x / 28));
      speed = 8.0 + 1.5 * Math.sin(u * Math.PI);
      cadence = 0.44 + 0.08 * Math.sin(u * Math.PI);
      onScreen = u > 0.06 && u < 0.92;
    }

    const radialVel = prevDist === null ? 0 : Math.max(-25, Math.min(25, (prevDist - distance) / dt));
    prevDist = distance;

    sfx.step(dt, { distance, screenX, speed, radialVel, cadence, onScreen }, t);
  }

  const buf = await ctx.startRendering();
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);

  const measure = (s, e) => {
    let pk = 0, ss = 0, n = 0;
    const i0 = Math.max(0, Math.floor(s * sr));
    const i1 = Math.min(L.length, Math.floor(e * sr));
    for (const d of [L, R]) {
      for (let i = i0; i < i1; i++) {
        const v = d[i];
        pk = Math.max(pk, Math.abs(v));
        ss += v * v;
        n++;
      }
    }
    const rms = Math.sqrt(ss / Math.max(1, n));
    const rmsDb = 20 * Math.log10(rms + 1e-12);
    const pkDb = 20 * Math.log10(pk + 1e-12);
    return { peak: +pk.toFixed(4), peakDb: +pkDb.toFixed(1), rms: +rms.toFixed(4), rmsDb: +rmsDb.toFixed(1) };
  };

  return {
    sr,
    dur,
    stats: {
      overall: measure(0, dur),
      introAmbience: measure(0, 2.5),
      flybyApproach: measure(2.5, 5.5),
      flybyPeak: measure(5.5, 8.5),
      villageGap: measure(10.5, 13.5),
      swoopPass: measure(14.5, 20.5),
      outroTail: measure(22.5, 25.0),
    },
    L: Array.from(L),
    R: Array.from(R),
  };
});

await browser.close();

// Write 16-bit PCM stereo WAV
const n = result.L.length;
const out = Buffer.alloc(44 + n * 4);
out.write('RIFF', 0);
out.writeUInt32LE(36 + n * 4, 4);
out.write('WAVEfmt ', 8);
out.writeUInt32LE(16, 16);
out.writeUInt16LE(1, 20);
out.writeUInt16LE(2, 22);
out.writeUInt32LE(result.sr, 24);
out.writeUInt32LE(result.sr * 4, 28);
out.writeUInt16LE(4, 32);
out.writeUInt16LE(16, 34);
out.write('data', 36);
out.writeUInt32LE(n * 4, 40);
for (let i = 0; i < n; i++) {
  out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, result.L[i])) * 32767), 44 + i * 4);
  out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, result.R[i])) * 32767), 46 + i * 4);
}
writeFileSync(outPath, out);

console.log(JSON.stringify({ outPath, durationSec: result.dur, sampleRate: result.sr, stats: result.stats }, null, 2));
