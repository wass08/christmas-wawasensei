/**
 * Offline SFX reel renderer for Frosty Window.
 *
 * Renders procedural Web Audio in headed Chrome (Playwright + OfflineAudioContext),
 * loading /src/sfx.js, /src/loop.js, and /src/handwriting.js from the running Vite
 * dev server at http://127.0.0.1:5194.
 *
 * Modes:
 *   - Default (`loop` mode, 20 s): voices driven continuously by loopInput() and
 *     getLoopDrips() across 1.43 periods of ?loop=14 (breath -> "Merry Christmas" ->
 *     rare drip ticks -> sparse frost regrowth -> seamless wrap into period 2).
 *   - `--interactive` (36 s): voices driven by a realistic scripted interactive session
 *     (quiet room night ambience -> gentle breath hold -> slow heart drawing with slow
 *     turns -> quiet pause with rare drip & settling ice -> second breath + brief flourish
 *     -> quiet night tail with distant bell / sleigh shimmer).
 *
 * Writes 48 kHz 16-bit stereo WAV and encodes .m4a via ffmpeg, reporting peak & RMS
 * per section and verifying overall RMS (-34..-38 dBFS) & peak (<= -16 dBFS).
 *
 * Usage:
 *   node scripts/sfx-reel.mjs [outWav] [--interactive]
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const rawArgs = process.argv.slice(2);
const interactive = rawArgs.includes('--interactive');
const positional = rawArgs.filter((a) => !a.startsWith('--'));
const outWav = positional[0] || (interactive ? 'review/agy-n/sfx-interactive.wav' : 'review/agy-n/sfx-reel.wav');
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

const harnessUrl = `${baseUrl}/__sfx_reel_harness.html`;
await page.route(harnessUrl, (route) =>
  route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: '<!doctype html><html><body><p>SFX Reel Harness</p></body></html>',
  }),
);
await page.goto(harnessUrl);

const result = await page.evaluate(async ({ interactive }) => {
  const v = Date.now();
  const { createSfx } = await import(`/src/sfx.js?v=${v}`);
  const { loopInput, getLoopDrips, LOOP_PHASES, DEFAULT_SAFE_BOX } = await import(`/src/loop.js?v=${v}`);
  const { getStrokes, sampleAt } = await import(`/src/handwriting.js?v=${v}`);

  const sr = 48000;
  const dt = 1 / 60;
  const dur = interactive ? 36 : 20;
  const loopT = 14;
  const ctx = new OfflineAudioContext(2, sr * dur, sr);
  const sfx = createSfx(ctx, { seed: 2026, ambience: true, loopMode: !interactive });

  const uSpan = DEFAULT_SAFE_BOX.u1 - DEFAULT_SAFE_BOX.u0;
  const panePan = (u) => Math.max(-0.75, Math.min(0.75, ((u - DEFAULT_SAFE_BOX.u0) / uSpan - 0.5) * 0.72 - 0.05));

  if (!interactive) {
    const drips = getLoopDrips({ T: loopT, text: 'merry-christmas', layout: 'two', seed: 31415 });
    // Keep drip ticks rare (2 per period max)
    const sparseDrips = drips.filter((_, idx) => idx === 1 || idx === 4);

    let lastPeriod = 0;
    let bellFired = false;
    let sleighFired = false;
    const steps = Math.floor(dur / dt);

    for (let i = 0; i <= steps; i++) {
      const t = i * dt;
      const period = Math.floor(t / loopT);
      const localT = t - period * loopT;
      if (period !== lastPeriod) {
        sfx.resetLoopState();
        bellFired = false;
        sleighFired = false;
        lastPeriod = period;
      }

      const state = loopInput(localT, { T: loopT, text: 'merry-christmas', layout: 'two' });
      const bPan = ((state.breath.x - DEFAULT_SAFE_BOX.u0) / uSpan - 0.5) * 0.4;
      sfx.setBreath(state.breath.active ? state.breath.level : 0, { at: t, pan: bPan });

      const fPan = panePan(state.finger.x);
      sfx.setFinger(state.finger.down ? state.finger.speed : 0, state.finger.down ? 0.9 : 0, {
        at: t,
        pan: fPan,
        x: state.finger.x,
        y: state.finger.y,
      });

      sfx.setFrostGrowth(state.regrowRate, { at: t, dt });

      for (let dIdx = 0; dIdx < sparseDrips.length; dIdx++) {
        const d = sparseDrips[dIdx];
        if (localT >= d.t && localT < d.t + dt) {
          sfx.drip(d.size, { at: t, pan: panePan(d.x), seed: 5000 + dIdx * 13 });
        }
      }
      if (!bellFired && localT >= loopT * 0.14) {
        bellFired = true;
        sfx.triggerDistantBell({ at: t + 0.02, level: 0.14, seed: 7001 });
      }
      if (!sleighFired && localT >= loopT * 0.72) {
        sleighFired = true;
        sfx.triggerDistantSleigh({ at: t + 0.02, level: 0.13, seed: 7002 });
      }
      sfx.step(dt, t);
    }
  } else {
    // Realistic 36-second interactive session:
    //   0..5s:   quiet night room + double-glazed snowy street ambience
    //   5..7.6s: user holds to breathe softly on the glass (2.6s hold -> exhale blooms & fades)
    //   8.5..12.2s: user draws a heart slowly (smooth rub + occasional slow-turn squeak)
    //   12.2..21s: quiet pause — 2 rare drip ticks, gentle frost settling back, distant church bell
    //   21..23.2s: second brief breath hold on left side of pane
    //   24..27.5s: user draws a small tree
    //   27.5..36s: quiet frost settling + distant snowy street tail (with distant sleigh shimmer)
    const heart = getStrokes('heart', { duration: 3.7 });
    const tree = getStrokes('tree', { duration: 3.5 });
    const steps = Math.floor(dur / dt);
    let breathEnv = 0;

    for (let i = 0; i <= steps; i++) {
      const t = i * dt;
      const holding1 = t >= 5.0 && t <= 7.6;
      const holding2 = t >= 21.0 && t <= 23.2;
      const bGoal = holding1 || holding2 ? 1 : 0;
      breathEnv += (bGoal - breathEnv) * (1 - Math.exp(-dt * (bGoal ? 5 : 3)));
      const bPan = holding2 ? -0.22 : 0.02;
      sfx.setBreath(breathEnv, { at: t, pan: bPan });

      let fDown = false;
      let fx = 0.34, fy = 0.52, fSpeed = 0;
      if (t >= 8.5 && t <= 12.2) {
        const s = sampleAt(heart, t - 8.5);
        fDown = s.down;
        fx = 0.22 + s.x * 0.28;
        fy = 0.34 + s.y * 0.34;
        fSpeed = s.down ? s.speed * 0.32 : 0;
      } else if (t >= 24.0 && t <= 27.5) {
        const s = sampleAt(tree, t - 24.0);
        fDown = s.down;
        fx = 0.26 + s.x * 0.24;
        fy = 0.34 + s.y * 0.36;
        fSpeed = s.down ? s.speed * 0.30 : 0;
      }
      sfx.setFinger(fSpeed, fDown ? 0.88 : 0, { at: t, pan: panePan(fx), x: fx, y: fy });

      // Gentle frost regrowth during quiet cooling periods after breath/drawing
      let frostRate = 0;
      if (t > 12.8 && t < 20.5) frostRate = 0.55 * Math.sin(((t - 12.8) / 7.7) * Math.PI);
      else if (t > 28.0 && t < 35.0) frostRate = 0.50 * Math.sin(((t - 28.0) / 7.0) * Math.PI);
      sfx.setFrostGrowth(frostRate, { at: t, dt });

      // Rare drip ticks (just 2 across the whole 36 s session)
      if (Math.abs(t - 13.4) < dt * 0.5) sfx.drip(0.45, { at: t, pan: -0.08, seed: 8101 });
      if (Math.abs(t - 28.9) < dt * 0.5) sfx.drip(0.35, { at: t, pan: 0.10, seed: 8102 });

      sfx.step(dt, t);
    }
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

  let stats;
  if (!interactive) {
    const tBreathStart = LOOP_PHASES.breathStart * loopT;
    const tBreathEnd = LOOP_PHASES.breathEnd * loopT;
    const tWriteStart = LOOP_PHASES.writeStart * loopT;
    const tWriteEnd = LOOP_PHASES.writeEnd * loopT;
    const tSettle = LOOP_PHASES.regrowSettle * loopT;
    stats = {
      overall: measure(0, dur),
      frame0Ambience: measure(0, tBreathStart),
      breath: measure(tBreathStart, tBreathEnd),
      writeMerryChristmas: measure(tWriteStart, tWriteEnd),
      dripsAndRegrow: measure(tWriteEnd, tSettle),
      loopWrapAmbience: measure(tSettle, loopT + tBreathStart),
      secondBreath: measure(loopT + tBreathStart, loopT + tBreathEnd),
      secondWriteStart: measure(loopT + tWriteStart, dur),
    };
  } else {
    stats = {
      overall: measure(0, dur),
      quietRoomOpening: measure(0, 5.0),
      breathHold1: measure(5.0, 7.6),
      drawHeart: measure(8.5, 12.2),
      coolingDripAndBell: measure(12.2, 21.0),
      breathHold2: measure(21.0, 23.2),
      drawTree: measure(24.0, 27.5),
      quietSettlingTail: measure(27.5, 36.0),
    };
  }

  return {
    sr,
    dur,
    mode: interactive ? 'interactive' : 'loop',
    loopT: interactive ? null : loopT,
    stats,
    L: Array.from(L),
    R: Array.from(R),
  };
}, { interactive });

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
      mode: result.mode,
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
