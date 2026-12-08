/**
 * Offline SFX reel renderer for Frosty Window.
 *
 * Renders 20 s of procedural Web Audio in headed Chrome (Playwright +
 * OfflineAudioContext), loading /src/sfx.js and /src/loop.js from the running
 * Vite dev server at http://127.0.0.1:5194. Voices are driven continuously by
 * loopInput() and getLoopDrips() (breath -> cursive "Merry Christmas" writing
 * with speed-driven squeak/swish -> melt drips -> crystalline frost regrowth ->
 * seamless wrap into period 2).
 *
 * Writes 48 kHz 16-bit stereo WAV to review/agy-l/sfx-reel.wav and encodes
 * review/agy-l/sfx-reel.m4a via ffmpeg, reporting peak & RMS per section.
 *
 * Usage:
 *   node scripts/sfx-reel.mjs [outWav]
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const outWav = process.argv[2] || 'review/agy-l/sfx-reel.wav';
const outM4a = outWav.replace(/\.wav$/i, '.m4a');
const baseUrl = process.env.VITE_URL || 'http://127.0.0.1:5194';

mkdirSync(dirname(outWav), { recursive: true });

const browser = await chromium.launch({
  channel: 'chrome',
  headless: false,
  args: ['--autoplay-policy=no-user-gesture-required'],
});

const page = await browser.newPage();
page.on('pageerror', (e) => console.error('pageerror:', e.message));

// Lightweight same-origin harness so we load /src/sfx.js & /src/loop.js from Vite
// without spinning up WebGPU or interfering with main.js.
const harnessUrl = `${baseUrl}/__sfx_reel_harness.html`;
await page.route(harnessUrl, (route) =>
  route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: '<!doctype html><html><body><p>SFX Reel Harness</p></body></html>',
  }),
);
await page.goto(harnessUrl);

const result = await page.evaluate(async () => {
  const v = Date.now();
  const { createSfx } = await import(`/src/sfx.js?v=${v}`);
  const { loopInput, getLoopDrips, LOOP_PHASES, DEFAULT_SAFE_BOX } = await import(`/src/loop.js?v=${v}`);

  const sr = 48000;
  const dur = 20;
  const loopT = 14;
  const ctx = new OfflineAudioContext(2, sr * dur, sr);
  const sfx = createSfx(ctx, { seed: 2026, ambience: true });

  const drips = getLoopDrips({ T: loopT, text: 'merry-christmas', layout: 'two', seed: 31415 });

  // Schedule deterministic drips for every loop period covered by [0, dur]
  for (let period = 0; period * loopT < dur; period++) {
    for (let i = 0; i < drips.length; i++) {
      const d = drips[i];
      const at = period * loopT + d.t;
      if (at >= dur - 0.1) continue;
      // Map pane UV x inside safe box to subtle stereo pan (-0.42 .. +0.30)
      const pan = ((d.x - DEFAULT_SAFE_BOX.u0) / (DEFAULT_SAFE_BOX.u1 - DEFAULT_SAFE_BOX.u0) - 0.5) * 0.72 - 0.06;
      sfx.drip(d.size, { at, pan, seed: 5000 + period * 97 + i * 13 });
    }
  }

  // Step continuous voices at 60 Hz across the 20 s timeline
  const dt = 1 / 60;
  const steps = Math.floor(dur / dt);
  const uSpan = DEFAULT_SAFE_BOX.u1 - DEFAULT_SAFE_BOX.u0;

  for (let i = 0; i <= steps; i++) {
    const t = i * dt;
    const state = loopInput(t, { T: loopT, text: 'merry-christmas', layout: 'two' });

    const bPan = ((state.breath.x - DEFAULT_SAFE_BOX.u0) / uSpan - 0.5) * 0.4;
    sfx.setBreath(state.breath.active ? state.breath.level : 0, { at: t, pan: bPan });

    const fPan = ((state.finger.x - DEFAULT_SAFE_BOX.u0) / uSpan - 0.5) * 0.75 - 0.05;
    sfx.setFinger(state.finger.down ? state.finger.speed : 0, state.finger.down ? 0.9 : 0, {
      at: t,
      pan: fPan,
    });

    sfx.setFrostGrowth(state.regrowRate, { at: t, dt });
    sfx.step(dt, t);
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
        const val = d[i];
        const a = Math.abs(val);
        if (a > pk) pk = a;
        ss += val * val;
        n++;
      }
    }
    const rms = Math.sqrt(ss / Math.max(1, n));
    return {
      rangeSec: [+s.toFixed(2), +e.toFixed(2)],
      peak: +pk.toFixed(4),
      peakDb: +(20 * Math.log10(pk + 1e-12)).toFixed(1),
      rms: +rms.toFixed(4),
      rmsDb: +(20 * Math.log10(rms + 1e-12)).toFixed(1),
    };
  };

  const tBreathStart = LOOP_PHASES.breathStart * loopT;
  const tBreathEnd = LOOP_PHASES.breathEnd * loopT;
  const tWriteStart = LOOP_PHASES.writeStart * loopT;
  const tWriteEnd = LOOP_PHASES.writeEnd * loopT;
  const tSettle = LOOP_PHASES.regrowSettle * loopT;

  return {
    sr,
    dur,
    loopT,
    stats: {
      overall: measure(0, dur),
      frame0Ambience: measure(0, tBreathStart),
      breath: measure(tBreathStart, tBreathEnd),
      writeMerryChristmas: measure(tWriteStart, tWriteEnd),
      dripsAndRegrow: measure(tWriteEnd, tSettle),
      loopWrapAmbience: measure(tSettle, loopT + tBreathStart),
      secondBreath: measure(loopT + tBreathStart, loopT + tBreathEnd),
      secondWriteStart: measure(loopT + tWriteStart, dur),
    },
    L: Array.from(L),
    R: Array.from(R),
  };
});

await browser.close();

// Write 16-bit stereo PCM WAV
const n = result.L.length;
const wav = Buffer.alloc(44 + n * 4);
wav.write('RIFF', 0);
wav.writeUInt32LE(36 + n * 4, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(2, 22);
wav.writeUInt32LE(result.sr, 24);
wav.writeUInt32LE(result.sr * 4, 28);
wav.writeUInt16LE(4, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(n * 4, 40);
for (let i = 0; i < n; i++) {
  wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, result.L[i])) * 32767), 44 + i * 4);
  wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, result.R[i])) * 32767), 46 + i * 4);
}
writeFileSync(outWav, wav);

// Encode AAC .m4a via ffmpeg
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', outWav, '-c:a', 'aac', '-b:a', '192k', outM4a]);

if (result.stats.overall.peak >= 0.9) {
  console.error(`WARNING: overall peak ${result.stats.overall.peak} >= 0.9`);
  process.exitCode = 1;
}

console.log(
  JSON.stringify(
    {
      outWav,
      outM4a,
      durationSec: result.dur,
      loopPeriodSec: result.loopT,
      sampleRate: result.sr,
      stats: result.stats,
    },
    null,
    2,
  ),
);
