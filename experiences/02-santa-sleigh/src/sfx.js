// Procedural Christmas night soundscape (Web Audio API, zero sample files).
// Works identically with a live AudioContext and an OfflineAudioContext (scripts/sfx-reel.mjs).
//
// Voices:
//   - Sleigh bells: warm, gallop-synced jingle with stereo pan, distance attenuation,
//     air-absorption lowpass, and subtle Doppler pitch shift.
//   - Wind & air whoosh: velvety pink-noise night breeze + speed/proximity whoosh
//     strictly in the warm low-mid band (no harsh hiss).
//   - Distant village ambience: quiet warm winter pad, occasional far-off church bell
//     (panned slightly left toward the village church), and faint celesta motif.
//
// Pure spatial/acoustic math is exported as computeSfxParams() for unit tests.
import { snapHz, snapCyclesEven } from './loopMath.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

// F major pentatonic (celesta range F5..A6): warm, gentle, festive without piercing highs
const CELESTA_NOTES = [698.46, 783.99, 880.0, 1046.5, 1174.66, 1396.91, 1567.98, 1760.0];

// Pure spatial / Doppler / attenuation / filter math (unit-tested in node)
export function computeSfxParams({
  distance = 40,
  screenX = 0,
  speed = 7.5,
  radialVel = 0, // positive = approaching camera, negative = receding
  cadence = 0.42,
  onScreen = true,
} = {}) {
  const dist = Math.max(4, Number.isFinite(distance) ? distance : 40);
  const spd = Math.max(0, Number.isFinite(speed) ? speed : 7.5);
  const rVel = clamp(Number.isFinite(radialVel) ? radialVel : 0, -40, 40);
  const sx = Number.isFinite(screenX) ? screenX : 0;

  const pan = clamp(sx * 0.80, -0.88, 0.88);
  // Smooth distance rolloff: strong when close (~15-22 m), gentle fade in distance (~60-100 m)
  const prox = 1 / (1 + Math.pow(dist / 24, 1.65));
  const visMul = onScreen ? 1.0 : 0.58;

  const moveGate = clamp(spd / 3.0, 0, 1);
  const bellGain = clamp(prox * clamp(spd / 9.2, 0.55, 1.3) * visMul * moveGate, 0, 1);
  // Snow & fog absorb highs with distance
  const bellCutoff = clamp(1800 + prox * 5000, 1800, 6800);
  // Subtle physical Doppler factor (speed of sound ~340 m/s)
  const doppler = 1 + clamp(rVel / 340, -0.055, 0.055);
  // Gallop jingle beat rate synced to reindeer stride cadence
  const gallopHz = clamp((Number.isFinite(cadence) ? cadence : 0.42) * 2.5, 1.05, 2.55) * moveGate;

  // Close-pass whoosh & air rush (strictly warm low-mid frequencies)
  const approachBoost = Math.max(0, rVel) * 0.55;
  const whooshGain = clamp(Math.pow(prox, 1.35) * clamp((spd + approachBoost) / 13.5, 0.18, 1.5) * visMul * moveGate, 0, 1);
  const whooshFreq = clamp(250 + prox * 380 + clamp(spd * 12, 0, 180), 240, 820);
  const windBedGain = clamp(0.085 + clamp(spd / 220, 0, 0.035) + prox * 0.025, 0.05, 0.16);

  return { pan, prox, bellGain, bellCutoff, doppler, gallopHz, whooshGain, whooshFreq, windBedGain };
}

export function createSfx(ctx, { seed = 2026, loopT = 0, events = null, beatRate = 0 } = {}) {
  const r = mulberry32(seed);
  const sr = ctx.sampleRate;
  // Loop mode (?loop=T): sustained oscillators/LFOs sit on the 1/T Hz grid and the noise buffer
  // length divides T, so the continuous bed is sample-periodic; bells and village events are
  // scheduled from the loop time with per-event seeded RNG, so every period plays the same notes.
  const F = (f) => snapHz(f, loopT);
  let loop = { events: events ?? [], beatRate };

  // -------------------------------------------------------------------------
  // Master chain: masterGain -> warm DynamicsCompressor -> destination
  // -------------------------------------------------------------------------
  const master = ctx.createGain();
  master.gain.value = 0.82;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 12;
  comp.ratio.value = 4;
  comp.attack.value = 0.004;
  comp.release.value = 0.25;

  master.connect(comp).connect(ctx.destination);

  // -------------------------------------------------------------------------
  // Snowy winter night stereo reverb (deterministic darker tail, ~2.6 s)
  // -------------------------------------------------------------------------
  const verb = ctx.createConvolver();
  {
    const len = Math.floor(sr * 2.6);
    const ir = ctx.createBuffer(2, len, sr);
    const irRng = mulberry32(seed + 7);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const x = i / len;
        // Progressively darker winter tail (snow absorbs high reflections)
        lp += (irRng() * 2 - 1 - lp) * (0.42 - 0.32 * x);
        const env = Math.pow(1 - x, 3.0) * (i < 120 ? i / 120 : 1);
        d[i] = lp * env;
      }
    }
    verb.buffer = ir;
  }
  const wet = ctx.createGain();
  wet.gain.value = 0.34;
  verb.connect(wet).connect(master);

  const bus = ctx.createGain();
  bus.connect(master);
  bus.connect(verb);

  // Deeper reverb send for far-off village ambience (church bell, pad, celesta)
  const farBus = ctx.createGain();
  const farDry = ctx.createGain(); farDry.gain.value = 0.42;
  const farWet = ctx.createGain(); farWet.gain.value = 0.72;
  farBus.connect(farDry).connect(master);
  farBus.connect(farWet).connect(verb);

  // -------------------------------------------------------------------------
  // Seamless looped pink noise buffer (Paul Kellet filter, -3 dB/oct, warm air)
  // -------------------------------------------------------------------------
  const pinkDur = loopT ? loopT / Math.max(1, Math.round(loopT / 4)) : 4;
  const pink = ctx.createBuffer(2, Math.round(sr * pinkDur), sr);
  {
    const pr = mulberry32(seed + 13);
    for (let c = 0; c < 2; c++) {
      const d = pink.getChannelData(c);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < d.length; i++) {
        const w = pr() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.0168980;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      }
      // Crossfade seam so loop is clickless
      const fade = Math.min(2048, d.length >> 3);
      for (let i = 0; i < fade; i++) {
        const k = i / fade;
        d[i] = d[i] * k + d[d.length - fade + i] * (1 - k);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Continuous Voice A: Soft night wind bed (low-mid pink noise, breathing LFO)
  // -------------------------------------------------------------------------
  const windBedGainNode = ctx.createGain();
  windBedGainNode.gain.value = 0.04;
  {
    const src = ctx.createBufferSource();
    src.buffer = pink;
    src.loop = true;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 115; hp.Q.value = 0.5;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 310; bp.Q.value = 0.45;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 880; lp.Q.value = 0.5;

    // Slow natural winter breeze modulation on the bandpass center
    const lfo = ctx.createOscillator(); lfo.frequency.value = F(0.12);
    const lfoAmt = ctx.createGain(); lfoAmt.gain.value = 75;
    lfo.connect(lfoAmt).connect(bp.frequency);

    src.connect(hp).connect(bp).connect(lp).connect(windBedGainNode).connect(bus);
    src.start(0);
    lfo.start(0);
  }

  // -------------------------------------------------------------------------
  // Continuous Voice B: Sleigh air-rush / fly-by whoosh (pink noise, low-mid)
  // -------------------------------------------------------------------------
  const whooshBP = ctx.createBiquadFilter();
  whooshBP.type = 'bandpass'; whooshBP.frequency.value = 340; whooshBP.Q.value = 0.65;
  const whooshGainNode = ctx.createGain();
  whooshGainNode.gain.value = 0;
  const whooshPan = ctx.createStereoPanner();
  whooshPan.pan.value = 0;
  {
    const src = ctx.createBufferSource();
    src.buffer = pink;
    src.loop = true;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 150; hp.Q.value = 0.5;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1180; lp.Q.value = 0.5;
    src.connect(hp).connect(whooshBP).connect(lp).connect(whooshGainNode).connect(whooshPan).connect(bus);
    src.start(0, 1.3);
  }

  // -------------------------------------------------------------------------
  // Continuous Voice C: Distant warm winter choir pad (ultra-quiet, velvety)
  // -------------------------------------------------------------------------
  const padGainNode = ctx.createGain();
  padGainNode.gain.value = 0.048;
  {
    const padLP = ctx.createBiquadFilter();
    padLP.type = 'lowpass'; padLP.frequency.value = 500; padLP.Q.value = 0.4;
    // Open, serene Fmaj9 voicing (F3, C4, G4, A4) with gentle warm chorus detuning
    const freqs = [174.61, 261.63, 392.0, 440.0];
    freqs.forEach((f, idx) => {
      for (const det of [-0.0022, 0.0022]) {
        const osc = ctx.createOscillator();
        osc.type = idx < 2 ? 'triangle' : 'sine';
        osc.frequency.value = F(f * (1 + det));
        const vg = ctx.createGain();
        vg.gain.value = idx < 2 ? 0.18 : 0.11;
        osc.connect(vg).connect(padLP);
        osc.start(0);
      }
    });
    // Very slow breathing swell
    const breath = ctx.createOscillator(); breath.frequency.value = F(0.07);
    const breathAmt = ctx.createGain(); breathAmt.gain.value = 0.015;
    breath.connect(breathAmt).connect(padGainNode.gain);
    padLP.connect(padGainNode).connect(farBus);
    breath.start(0);
  }

  // -------------------------------------------------------------------------
  // Voice D: Sleigh bells bus (distance lowpass, warm highshelf, stereo pan)
  // -------------------------------------------------------------------------
  const bellLP = ctx.createBiquadFilter();
  bellLP.type = 'lowpass'; bellLP.frequency.value = 4200; bellLP.Q.value = 0.5;
  const bellHS = ctx.createBiquadFilter();
  bellHS.type = 'highshelf'; bellHS.frequency.value = 5600; bellHS.gain.value = -7;
  const bellGainNode = ctx.createGain();
  bellGainNode.gain.value = 0.25;
  const bellPan = ctx.createStereoPanner();
  bellPan.pan.value = 0;
  bellLP.connect(bellHS).connect(bellGainNode).connect(bellPan).connect(bus);


  // Loop mode: every scheduled time goes onto a 1/4096 s grid (exact in binary, exact fraction of a
  // 48 kHz sample), so an event at t and t + T lands on the same sub-sample position and every
  // period renders identically. Off the loop this is the identity.
  const q = loopT ? (x) => Math.round(x * 4096) / 4096 : (x) => x;

  // Helper: smooth sine partial with click-free attack and natural exponential tail
  function partial(at, freq, amp, decay, dest, attack = 0.004) {
    if (amp < 1e-5) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    const t0 = q(at), t1 = q(at + attack);
    o.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(amp, t1);
    g.gain.setTargetAtTime(0, t1, decay / 4.6);
    o.connect(g).connect(dest);
    o.start(t0);
    o.stop(q(at + attack + decay * 1.55 + 0.04));
  }

  // Helper: soft bandpassed pink-noise puff (leather/jingle air whisper, never harsh)
  function softPuff(at, dur, amp, freq, qf, dest, offset) {
    if (amp < 1e-5) return;
    const s = ctx.createBufferSource();
    const bp = ctx.createBiquadFilter();
    const g = ctx.createGain();
    s.buffer = pink;
    bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = qf;
    const t0 = q(at);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(amp, q(at + 0.004));
    g.gain.exponentialRampToValueAtTime(1e-4, q(at + dur));
    s.connect(bp).connect(g).connect(dest);
    s.start(t0, offset % (pinkDur - 0.3));
    s.stop(q(at + dur + 0.02));
  }

  // Schedule one gallop-synced sleigh bell stroke (accent: 1.0 primary, 0.58 upbeat)
  function triggerBellStroke(at, intensity, doppler, accent = 1.0, rnd = r) {
    const lvl = clamp(intensity, 0, 1) * accent;
    if (lvl < 0.015) return;
    const count = 3 + Math.round(lvl * 3);
    for (let i = 0; i < count; i++) {
      const t = at + Math.pow(rnd(), 1.6) * 0.072;
      // Warm brass-silver sleigh bell frequencies (2.4 - 4.3 kHz, modulated by Doppler)
      const f0 = (2450 + rnd() * 1850) * doppler;
      const d = 0.15 + rnd() * 0.18;
      const a = lvl * (0.068 + rnd() * 0.024);
      partial(t, f0, a, d, bellLP, 0.0035);
      partial(t, f0 * 1.485, a * 0.42, d * 0.72, bellLP, 0.0035);
      partial(t, f0 * 2.09, a * 0.16, d * 0.45, bellLP, 0.003);
      if (i === 0) softPuff(t, 0.036, lvl * 0.038, f0 * 0.85, 3.8, bellLP, rnd() * 3.2);
    }
  }

  // Schedule one distant village church bell toll (warm, far away, left-panned)
  function triggerChurchBell(at, level = 0.65, rnd = r) {
    const pan = ctx.createStereoPanner();
    pan.pan.value = -0.38; // church landmark sits to the left of the plaza
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 1450; lp.Q.value = 0.5;
    lp.connect(pan).connect(farBus);

    // Warm alpine bronze bell on F3 (174.61 Hz) with classic church-bell partial ratios
    const f0 = 174.61 * (1 + (rnd() - 0.5) * 0.004);
    const modes = [
      [0.5, 0.42, 4.4],   // hum
      [1.0, 0.66, 3.4],   // prime
      [1.19, 0.36, 2.5],  // minor-third tierce
      [1.50, 0.24, 1.9],  // quint
      [2.00, 0.30, 1.5],  // nominal
      [2.51, 0.11, 0.9],  // upper shimmer
    ];
    for (const [ratio, amp, dec] of modes) {
      partial(at, f0 * ratio, amp * level * 0.18, dec, lp, 0.014);
    }
  }

  // Schedule a faint, delicate celesta/music-box winter motif (3-4 notes)
  function triggerCelestaMotif(at, level = 0.55, rnd = r) {
    const pan = ctx.createStereoPanner();
    pan.pan.value = 0.22 + (rnd() - 0.5) * 0.25; // softly right toward the glowing plaza tree
    pan.connect(farBus);

    const patterns = [
      [5, 4, 3, 5],
      [7, 5, 4, 3],
      [3, 5, 6, 5],
      [6, 5, 3, 2],
    ];
    const pat = patterns[Math.floor(rnd() * patterns.length)];
    const stepDur = 0.34 + rnd() * 0.08;
    for (let i = 0; i < pat.length; i++) {
      const f = CELESTA_NOTES[pat[i]] * (1 + (rnd() - 0.5) * 0.003);
      const t = at + i * stepDur;
      const a = level * 0.068 * (1 - i * 0.12);
      partial(t, f, a, 1.9, pan, 0.006);
      partial(t, f * 2.0, a * 0.18, 0.65, pan, 0.004);
    }
  }

  // Parameter setter that works cleanly for both live AudioContext and OfflineAudioContext
  function setParam(param, value, at, tau) {
    if (at !== undefined) {
      param.setTargetAtTime(value, q(at), tau);
    } else {
      param.setTargetAtTime(value, ctx.currentTime, tau);
    }
  }

  let gallopPhase = 0;
  let lastHalfBeat = -1;
  let nextBellTime = 1.1;     // first distant church bell in the quiet winter opening
  let nextCelestaTime = 11.2; // gentle celesta motif in the gap between passes
  let muted = false;
  let targetMaster = 0.86;
  let lastLoopTime = null;
  const eventRng = (salt, idx) => mulberry32((seed * 977 + salt * 104729 + idx * 7919) >>> 0);

  function step(dt, telemetry = {}, explicitAt = undefined) {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    const t = explicitAt !== undefined ? explicitAt : ctx.currentTime;
    const p = computeSfxParams(telemetry);

    // Update continuous filters, pans, and levels smoothly
    setParam(windBedGainNode.gain, p.windBedGain, explicitAt, 0.18);
    setParam(whooshGainNode.gain, p.whooshGain * 0.54, explicitAt, 0.12);
    setParam(whooshBP.frequency, p.whooshFreq, explicitAt, 0.12);
    setParam(whooshPan.pan, p.pan, explicitAt, 0.08);

    // Spatial distance attenuation lives cleanly on bellGainNode (no double-squaring!)
    setParam(bellGainNode.gain, 0.06 + p.bellGain * 0.94, explicitAt, 0.08);
    setParam(bellLP.frequency, p.bellCutoff, explicitAt, 0.08);
    setParam(bellPan.pan, p.pan, explicitAt, 0.07);

    const schedAt = t + (explicitAt !== undefined ? 0 : 0.015);
    const strokeDrive = p.bellGain > 0.01 ? (0.48 + 0.52 * Math.sqrt(p.bellGain)) : 0;

    if (loopT && telemetry.loopTime !== undefined) {
      // Loop timeline: half-beats on a fixed grid (an even number per loop) and village events at
      // fixed loop times, each with its own seeded RNG, so every period is identical.
      const lt = telemetry.loopTime;
      const prev = lastLoopTime ?? lt - safeDt;
      lastLoopTime = lt;
      const rate = loop.beatRate || snapCyclesEven(p.gallopHz * 2 || 2, loopT);
      const n = Math.max(2, Math.round(rate * loopT));
      const halfBeat = Math.floor(lt * rate + 1e-6) % n;
      if (halfBeat !== lastHalfBeat) {
        lastHalfBeat = halfBeat;
        triggerBellStroke(schedAt, strokeDrive, p.doppler, (halfBeat & 1) === 0 ? 1.0 : 0.56, eventRng(1, halfBeat));
      }
      const crossed = (at) => (lt >= prev ? at > prev && at <= lt : at > prev || at <= lt);
      loop.events.forEach((e, i) => {
        if (!crossed(e.at)) return;
        if (e.type === 'church') triggerChurchBell(schedAt + 0.02, e.level ?? 0.68, eventRng(2, i));
        else if (e.type === 'celesta') triggerCelestaMotif(schedAt + 0.02, e.level ?? 0.58, eventRng(3, i));
      });
      return p;
    }

    // Gallop-synced sleigh bell pulses (2 strokes per gallop stride: strong beat + light upbeat)
    gallopPhase += safeDt * p.gallopHz * 2;
    const halfBeat = Math.floor(gallopPhase);
    if (halfBeat > lastHalfBeat) {
      lastHalfBeat = halfBeat;
      const accent = (halfBeat & 1) === 0 ? 1.0 : 0.56;
      triggerBellStroke(schedAt, strokeDrive, p.doppler, accent);
    }

    // Occasional distant village ambience (spaced so it never feels crowded)
    if (t >= nextBellTime) {
      triggerChurchBell(t + 0.02, 0.62 + r() * 0.14);
      nextBellTime = t + 11.0 + r() * 4.5;
    }
    if (t >= nextCelestaTime) {
      // Quietly bloom celesta when sleigh isn't roaring right overhead
      if (p.prox < 0.62) {
        triggerCelestaMotif(t + 0.02, 0.52 + r() * 0.14);
      }
      nextCelestaTime = t + 9.0 + r() * 4.5;
    }

    return p;
  }

  function setMuted(isMuted, at = undefined) {
    muted = Boolean(isMuted);
    const val = muted ? 0 : targetMaster;
    setParam(master.gain, val, at, 0.04);
  }

  return {
    ctx,
    step,
    triggerBellStroke,
    triggerChurchBell,
    triggerCelestaMotif,
    setMuted,
    /** Loop timeline from the page: { events: [{type: 'church'|'celesta', at, level}], beatRate }. */
    setLoop({ events: ev = [], beatRate: br = 0 } = {}) { loop = { events: ev, beatRate: br }; },
    get muted() { return muted; },
    set volume(v) {
      targetMaster = clamp(v, 0, 1);
      if (!muted) setParam(master.gain, targetMaster, undefined, 0.05);
    },
  };
}
