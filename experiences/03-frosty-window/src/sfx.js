/**
 * Procedural Web Audio soundscape for Christmas Experience #3 — Frosty Window.
 * Zero sample files; works identically with a live AudioContext and an
 * OfflineAudioContext (used by scripts/sfx-reel.mjs). All randomness is seeded.
 *
 * Aesthetic: intimate, warm, uncrowded winter evening indoors. No harsh white
 * hiss (all air/friction layers use Paul Kellet pink noise in the low-mid band),
 * no metallic clatter, master dynamics compressor + safety ceiling (peak < 0.9).
 *
 * Public API:
 *   createSfx(ctx, { seed = 2026, ambience = true } = {}) -> {
 *     ctx,
 *     setBreath(level, { at, pan } = {}),             // level 0..1: warm close exhale
 *     setFinger(speed, pressure = 1, { at, pan } = {}),// rub/squeak + wet swish on cold glass
 *     setFrostGrowth(rate, { at, dt } = {}),          // rate 0..1: sparse crystalline ice crackle
 *     drip(size = 0.5, { at, pan, seed } = {}),       // tiny liquid plip when a drop lets go
 *     step(dt, at),                                   // advances frost ticks & distant street events
 *     setAmbience(level, { at } = {}),                // 0..1 muffled street + cozy room bed
 *     triggerDistantBell({ at, level, seed } = {}),   // optional muffled outside church bell
 *     triggerDistantSleigh({ at, level, seed } = {}), // optional muffled outside sleigh jingle
 *     setMuted(bool, at),
 *     setVolume(v, at),
 *     get muted(),
 *     get volume(),
 *     set volume(v),
 *   }
 *
 * Pure acoustic parameter helper (unit-tested in Node):
 *   computeVoiceParams({ breath, fingerSpeed, fingerPressure, frostRate })
 */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const clamp01 = (x) => clamp(Number.isFinite(x) ? x : 0, 0, 1);

/**
 * Pure acoustic mapping from interaction parameters to continuous synthesis controls.
 *
 * @param {object} [input]
 * @param {number} [input.breath=0] - Exhale intensity 0..1
 * @param {number} [input.fingerSpeed=0] - Fingertip stroke speed (UV/s; ~0.04 slow curve .. ~0.45 fast straight)
 * @param {number} [input.fingerPressure=1] - Fingertip contact pressure 0..1
 * @param {number} [input.frostRate=0] - Frost regrowth rate 0..1
 */
export function computeVoiceParams({
  breath = 0,
  fingerSpeed = 0,
  fingerPressure = 1,
  frostRate = 0,
} = {}) {
  const b = clamp01(breath);
  const spd = Math.max(0, Number.isFinite(fingerSpeed) ? fingerSpeed : 0);
  const pres = clamp01(fingerPressure);
  const fr = clamp01(frostRate);

  // Breath: warm close-mic exhale with dual low-mid formants (no high sibilance)
  const breathGain = Math.pow(b, 1.15) * 0.92;
  const breathF1 = 330 + b * 155;  // 330..485 Hz warm chest/mouth resonance
  const breathF2 = 820 + b * 310;  // 820..1130 Hz gentle breathy vowel formant

  // Finger on cold wet glass:
  //   - Slow zone (spd ~ 0.02..0.24): soft rubbery stick-slip squeak
  //   - Fast zone (spd ~ 0.10..0.75): smooth wet swish across frosted glass
  const active = spd > 0.002 && pres > 0.01 ? 1 : 0;
  const pressScale = 0.45 + 0.55 * pres;

  // Bell-shaped speed window peaking at slow curving speeds (~0.10 UV/s), tapering off when fast
  const slowRise = clamp01((spd - 0.008) / 0.055);
  const slowFall = 1 - clamp01((spd - 0.14) / 0.20);
  const squeakAmt = active * slowRise * slowFall * pressScale;
  const squeakGain = squeakAmt * 0.145;
  const squeakFreq = clamp(610 + spd * 1150 + pres * 95, 580, 960);
  const stickSlipHz = clamp(9 + spd * 42, 8, 20);

  // Smooth wet swish rises with speed and stays velvety in low-mid/mid band
  const fastNorm = clamp01(spd / 0.45);
  const swishGain = active * Math.pow(fastNorm, 0.85) * pressScale * 0.58;
  const swishFreq = clamp(460 + fastNorm * 780, 460, 1320);

  // Frost crystal regrowth: sparse micro-ticks per second
  const frostClickRate = fr > 0.02 ? 1.2 + Math.pow(fr, 1.25) * 12.5 : 0;

  return {
    breathGain,
    breathF1,
    breathF2,
    squeakGain,
    squeakFreq,
    stickSlipHz,
    swishGain,
    swishFreq,
    frostClickRate,
  };
}

/**
 * Create the Frosty Window procedural Web Audio engine.
 *
 * @param {BaseAudioContext} ctx - AudioContext or OfflineAudioContext
 * @param {object} [options]
 * @param {number} [options.seed=2026] - Deterministic PRNG seed
 * @param {boolean} [options.ambience=true] - Enable muffled street & cozy room bed
 */
export function createSfx(ctx, { seed = 2026, ambience = true, loopMode = false } = {}) {
  const sr = ctx.sampleRate;
  const rng = mulberry32(seed);

  // -------------------------------------------------------------------------
  // Master chain: masterGain -> warm compressor -> soft ceiling limiter -> out
  // -------------------------------------------------------------------------
  const master = ctx.createGain();
  master.gain.value = 0.86;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 12;
  comp.ratio.value = 4;
  comp.attack.value = 0.004;
  comp.release.value = 0.24;

  // Transparent safety ceiling ensuring output peak stays strictly < 0.9
  const ceiling = ctx.createWaveShaper();
  {
    const n = 2048;
    const curve = new Float32Array(n);
    const limit = 0.86;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = limit * Math.tanh(x / limit);
    }
    ceiling.curve = curve;
    ceiling.oversample = '2x';
  }

  master.connect(comp).connect(ceiling).connect(ctx.destination);

  // -------------------------------------------------------------------------
  // Intimate cozy room stereo reverb (~1.25 s warm plaster/wood decay)
  // -------------------------------------------------------------------------
  const roomVerb = ctx.createConvolver();
  {
    const len = Math.floor(sr * 1.25);
    const ir = ctx.createBuffer(2, len, sr);
    const irRng = mulberry32(seed + 17);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const x = i / len;
        lp += (irRng() * 2 - 1 - lp) * (0.48 - 0.36 * x);
        const env = Math.pow(1 - x, 3.4) * (i < 70 ? i / 70 : 1);
        d[i] = lp * env;
      }
    }
    roomVerb.buffer = ir;
  }
  const verbWet = ctx.createGain();
  verbWet.gain.value = 0.24;
  roomVerb.connect(verbWet).connect(master);

  // Close interior bus (breath, finger, drips, frost crackle)
  const nearBus = ctx.createGain();
  nearBus.connect(master);
  nearBus.connect(roomVerb);

  // Muffled outside-through-window bus (heavy double-pane glass lowpass + extra reverb)
  const outsideBus = ctx.createGain();
  const glassLP = ctx.createBiquadFilter();
  glassLP.type = 'lowpass';
  glassLP.frequency.value = 1150;
  glassLP.Q.value = 0.5;
  const outsideDry = ctx.createGain();
  outsideDry.gain.value = 0.55;
  const outsideWet = ctx.createGain();
  outsideWet.gain.value = 0.55;
  outsideBus.connect(glassLP);
  glassLP.connect(outsideDry).connect(master);
  glassLP.connect(outsideWet).connect(roomVerb);

  // -------------------------------------------------------------------------
  // Seeded seamless stereo pink noise buffer (Paul Kellet -3 dB/oct, 4 s)
  // -------------------------------------------------------------------------
  const pinkDur = 4.0;
  const pinkBuf = ctx.createBuffer(2, Math.round(sr * pinkDur), sr);
  {
    const pr = mulberry32(seed + 31);
    for (let c = 0; c < 2; c++) {
      const d = pinkBuf.getChannelData(c);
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
      const fade = Math.min(2048, d.length >> 3);
      for (let i = 0; i < fade; i++) {
        const k = i / fade;
        d[i] = d[i] * k + d[d.length - fade + i] * (1 - k);
      }
    }
  }

  // Short seeded burst buffer strictly for microscopic filtered crystal ticks
  const tickBuf = ctx.createBuffer(1, Math.round(sr * 1.0), sr);
  {
    const tr = mulberry32(seed + 53);
    const d = tickBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = tr() * 2 - 1;
  }

  // Helper: smooth Web Audio parameter automation for both live and offline contexts
  function setParam(param, value, at, tau) {
    const t = at !== undefined ? at : ctx.currentTime;
    param.setTargetAtTime(value, t, tau);
  }

  // -------------------------------------------------------------------------
  // Voice 1: Breath (soft, warm, close exhale on cold glass)
  // Dual low-mid formants of pink noise + gentle ceiling LP (zero harsh hiss)
  // -------------------------------------------------------------------------
  const breathGainNode = ctx.createGain();
  breathGainNode.gain.value = 0;
  const breathPan = ctx.createStereoPanner();
  breathPan.pan.value = -0.05;
  const breathF1 = ctx.createBiquadFilter();
  breathF1.type = 'bandpass';
  breathF1.frequency.value = 380;
  breathF1.Q.value = 1.4;
  const breathF2 = ctx.createBiquadFilter();
  breathF2.type = 'bandpass';
  breathF2.frequency.value = 960;
  breathF2.Q.value = 2.1;
  {
    const src = ctx.createBufferSource();
    src.buffer = pinkBuf;
    src.loop = true;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 130;
    hp.Q.value = 0.5;

    const f1Mix = ctx.createGain();
    f1Mix.gain.value = 0.85;
    const f2Mix = ctx.createGain();
    f2Mix.gain.value = 0.34;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1480;
    lp.Q.value = 0.5;

    // Subtle slow turbulence so sustained hold breathes organically
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.55;
    const lfoAmt = ctx.createGain();
    lfoAmt.gain.value = 42;
    lfo.connect(lfoAmt).connect(breathF1.frequency);

    src.connect(hp);
    hp.connect(breathF1).connect(f1Mix).connect(lp);
    hp.connect(breathF2).connect(f2Mix).connect(lp);
    lp.connect(breathGainNode).connect(breathPan).connect(nearBus);

    src.start(0, 0.2);
    lfo.start(0);
  }

  // -------------------------------------------------------------------------
  // Voice 2: Fingertip on cold wet glass
  //   A) Slow-speed soft rubbery stick-slip squeak
  //   B) Fast-speed smooth wet swish (warm band-passed pink noise)
  // -------------------------------------------------------------------------
  const fingerPan = ctx.createStereoPanner();
  fingerPan.pan.value = 0;
  fingerPan.connect(nearBus);

  // 2A: Rubbery stick-slip resonance (warm filtered tone + narrow friction air)
  const squeakGainNode = ctx.createGain();
  squeakGainNode.gain.value = 0;
  const squeakOsc = ctx.createOscillator();
  squeakOsc.type = 'triangle';
  squeakOsc.frequency.value = 720;
  const squeakBP = ctx.createBiquadFilter();
  squeakBP.type = 'bandpass';
  squeakBP.frequency.value = 740;
  squeakBP.Q.value = 4.2;
  const slipLfo = ctx.createOscillator();
  slipLfo.type = 'sine';
  slipLfo.frequency.value = 12;
  {
    // Subtle stick-slip pitch + amplitude flutter gives organic rubbery feel
    const pitchMod = ctx.createGain();
    pitchMod.gain.value = 26;
    slipLfo.connect(pitchMod).connect(squeakOsc.frequency);

    const oscMix = ctx.createGain();
    oscMix.gain.value = 0.42;

    const airSrc = ctx.createBufferSource();
    airSrc.buffer = pinkBuf;
    airSrc.loop = true;
    const airMix = ctx.createGain();
    airMix.gain.value = 0.9;

    // Gentle amplitude ripple on the stick-slip voice
    const slipAmp = ctx.createGain();
    slipAmp.gain.value = 0.78;
    const slipDepth = ctx.createGain();
    slipDepth.gain.value = 0.22;
    slipLfo.connect(slipDepth).connect(slipAmp.gain);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1650;
    lp.Q.value = 0.5;

    squeakOsc.connect(oscMix).connect(squeakBP);
    airSrc.connect(airMix).connect(squeakBP);
    squeakBP.connect(slipAmp).connect(lp).connect(squeakGainNode).connect(fingerPan);

    squeakOsc.start(0);
    slipLfo.start(0);
    airSrc.start(0, 1.7);
  }

  // 2B: Smooth wet swish (pink noise swept across warm mid band by stroke speed)
  const swishGainNode = ctx.createGain();
  swishGainNode.gain.value = 0;
  const swishBP = ctx.createBiquadFilter();
  swishBP.type = 'bandpass';
  swishBP.frequency.value = 760;
  swishBP.Q.value = 0.85;
  {
    const src = ctx.createBufferSource();
    src.buffer = pinkBuf;
    src.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 210;
    hp.Q.value = 0.5;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1850;
    lp.Q.value = 0.5;
    src.connect(hp).connect(swishBP).connect(lp).connect(swishGainNode).connect(fingerPan);
    src.start(0, 2.5);
  }

  // -------------------------------------------------------------------------
  // Voice 5: Ambience — muffled snowy street outside + cozy warm room tone
  // -------------------------------------------------------------------------
  const ambienceMaster = ctx.createGain();
  ambienceMaster.gain.value = ambience ? 1.0 : 0.0;
  ambienceMaster.connect(master);

  // 5A: Muffled outside snow/city hush heard through the cold glass
  {
    const src = ctx.createBufferSource();
    src.buffer = pinkBuf;
    src.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 75;
    hp.Q.value = 0.5;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 340;
    lp.Q.value = 0.5;
    const g = ctx.createGain();
    g.gain.value = 0.115;

    const breeze = ctx.createOscillator();
    breeze.frequency.value = 0.085;
    const breezeAmt = ctx.createGain();
    breezeAmt.gain.value = 65;
    breeze.connect(breezeAmt).connect(lp.frequency);

    src.connect(hp).connect(lp).connect(g).connect(ambienceMaster);
    src.start(0, 0.6);
    breeze.start(0);
  }

  // 5B: Intimate warm indoor room tone (very quiet low warmth)
  {
    const src = ctx.createBufferSource();
    src.buffer = pinkBuf;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 195;
    bp.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.value = 0.048;
    src.connect(bp).connect(g).connect(ambienceMaster);
    src.start(0, 2.9);
  }

  // -------------------------------------------------------------------------
  // One-shot & sparse micro-event synthesizers
  // -------------------------------------------------------------------------

  function partial(at, freq, amp, decay, dest, attack = 0.003) {
    if (amp < 1e-5) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq, at);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(amp, at + attack);
    g.gain.setTargetAtTime(0, at + attack, decay / 4.6);
    o.connect(g).connect(dest);
    o.start(at);
    o.stop(at + attack + decay * 1.55 + 0.04);
  }

  /** Tiny crystalline ice-growth click / delicate glass tinkle. */
  function triggerFrostClick(at, intensity, r = rng) {
    const pan = ctx.createStereoPanner();
    pan.pan.value = clamp(-0.1 + (r() - 0.5) * 0.9, -0.75, 0.75);
    pan.connect(nearBus);

    // 1. Microscopic crystalline fracture tick (2..5 ms, bandpassed high-mid)
    const src = ctx.createBufferSource();
    src.buffer = tickBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 3100 + r() * 2700;
    bp.Q.value = 5.5 + r() * 3.5;
    const g = ctx.createGain();
    const amp = (0.028 + r() * 0.042) * (0.5 + 0.5 * intensity);
    const dur = 0.004 + r() * 0.006;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(amp, at + 0.0008);
    g.gain.exponentialRampToValueAtTime(1e-4, at + dur);
    src.connect(bp).connect(g).connect(pan);
    src.start(at, r() * 0.9);
    src.stop(at + dur + 0.01);

    // 2. Occasional fleeting crystalline tinkle harmonic (~38% of ticks)
    if (r() < 0.38) {
      const f = 2600 + r() * 2600;
      partial(at + 0.001, f, amp * 0.42, 0.045 + r() * 0.065, pan, 0.0015);
    }
  }

  /** Cozy subtle fireplace ember micro-pop (very faint, warm low-mid). */
  function triggerHearthPop(at, r = rng) {
    const pan = ctx.createStereoPanner();
    pan.pan.value = 0.42 + (r() - 0.5) * 0.25; // warm interior room behind/right
    pan.connect(ambienceMaster);

    const src = ctx.createBufferSource();
    src.buffer = tickBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 620 + r() * 580;
    bp.Q.value = 3.0;
    const g = ctx.createGain();
    const amp = 0.018 + r() * 0.018;
    const dur = 0.009 + r() * 0.008;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(amp, at + 0.0015);
    g.gain.exponentialRampToValueAtTime(1e-4, at + dur);
    src.connect(bp).connect(g).connect(pan);
    src.start(at, r() * 0.9);
    src.stop(at + dur + 0.01);
  }

  /**
   * Voice 4: Tiny water drop plip/tick when a melt drop lets go and runs down the pane.
   * Uses Minnaert bubble-inspired upward pitch chirp + subtle glass meniscus tap.
   */
  function drip(size = 0.5, { at, pan = undefined, seed: dSeed } = {}) {
    const r = dSeed !== undefined ? mulberry32(dSeed) : rng;
    const s = clamp01(size);
    const t = at !== undefined ? at : ctx.currentTime + 0.005;

    const pNode = ctx.createStereoPanner();
    pNode.pan.value = clamp(pan !== undefined ? pan : -0.12 + (r() - 0.5) * 0.55, -0.75, 0.75);
    pNode.connect(nearBus);

    // Larger drop -> lower rounder plip (~780 Hz); smaller drop -> brighter plip (~1520 Hz)
    const fStart = (1460 - s * 660) * (0.94 + r() * 0.12);
    const fEnd = fStart * (1.38 + r() * 0.18);
    const chirpDur = 0.026 + s * 0.016;
    const amp = 0.14 + s * 0.12;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(fStart, t);
    osc.frequency.exponentialRampToValueAtTime(fEnd, t + chirpDur);

    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp, t + 0.0025);
    g.gain.exponentialRampToValueAtTime(1e-4, t + chirpDur + 0.028);

    osc.connect(g).connect(pNode);
    osc.start(t);
    osc.stop(t + chirpDur + 0.045);

    // Microscopic soft surface-tension tick on release
    const tick = ctx.createBufferSource();
    tick.buffer = tickBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = fStart * 0.75;
    bp.Q.value = 3.2;
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0, t);
    tg.gain.linearRampToValueAtTime(amp * 0.28, t + 0.001);
    tg.gain.exponentialRampToValueAtTime(1e-4, t + 0.010);
    tick.connect(bp).connect(tg).connect(pNode);
    tick.start(t, r() * 0.9);
    tick.stop(t + 0.018);
  }

  /** Faint muffled distant church bell heard through the frosted window glass. */
  function triggerDistantBell({ at, level = 0.32, seed: bSeed } = {}) {
    const r = bSeed !== undefined ? mulberry32(bSeed) : rng;
    const t = at !== undefined ? at : ctx.currentTime + 0.01;
    const lvl = clamp01(level) * ambienceLevel;
    if (lvl < 0.01) return;

    const pan = ctx.createStereoPanner();
    pan.pan.value = -0.36; // outside down the street to the left
    pan.connect(outsideBus);

    // Warm distant bronze bell on G3 (196 Hz), naturally mellowed by glassLP
    const f0 = 196.0 * (1 + (r() - 0.5) * 0.004);
    const modes = [
      [0.5, 0.38, 3.8],
      [1.0, 0.60, 2.9],
      [1.19, 0.30, 2.0],
      [1.50, 0.18, 1.4],
      [2.00, 0.22, 1.0],
    ];
    for (const [ratio, amp, dec] of modes) {
      partial(t, f0 * ratio, amp * lvl * 0.24, dec, pan, 0.018);
    }
  }

  /** Very faint distant sleigh bells jingling along the snowy street outside. */
  function triggerDistantSleigh({ at, level = 0.28, seed: sSeed } = {}) {
    const r = sSeed !== undefined ? mulberry32(sSeed) : rng;
    const t0 = at !== undefined ? at : ctx.currentTime + 0.01;
    const lvl = clamp01(level) * ambienceLevel;
    if (lvl < 0.01) return;

    const pan = ctx.createStereoPanner();
    pan.pan.value = -0.22 + (r() - 0.5) * 0.5;
    // Softly low-passed so sleigh bells sit warmly *behind* the closed glass
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2600;
    lp.Q.value = 0.5;
    lp.connect(pan).connect(outsideBus);

    const strokes = 3;
    for (let s = 0; s < strokes; s++) {
      const st = t0 + s * (0.24 + r() * 0.04);
      const env = (1 - Math.abs(s - 1) * 0.28) * lvl;
      for (let i = 0; i < 3; i++) {
        const ti = st + r() * 0.05;
        const f = 2250 + r() * 1400;
        const d = 0.14 + r() * 0.14;
        partial(ti, f, env * 0.095, d, lp, 0.005);
        partial(ti, f * 1.49, env * 0.042, d * 0.65, lp, 0.005);
      }
    }
  }

  // -------------------------------------------------------------------------
  // State & continuous setters
  // -------------------------------------------------------------------------
  let muted = false;
  let targetVolume = 0.86;
  let ambienceLevel = ambience ? 1.0 : 0.0;

  let curBreath = 0;
  let curFingerSpeed = 0;
  let curFingerPressure = 1;
  let curFrostRate = 0;

  let frostAccum = 0;
  let lastFrostAt = null;
  let simClock = 0;
  let nextBellAt = 1.6;
  let nextSleighAt = 9.4;
  let nextHearthAt = 2.8;

  function advanceFrostClicks(dt, t) {
    if (dt <= 0) return;
    const p = computeVoiceParams({ frostRate: curFrostRate });
    if (p.frostClickRate <= 0) {
      frostAccum = Math.min(frostAccum, 0.3);
      return;
    }
    frostAccum += dt * p.frostClickRate;
    let guard = 0;
    while (frostAccum >= 1 && guard < 4) {
      frostAccum -= 1;
      const jitter = rng() * Math.min(dt, 0.04);
      triggerFrostClick(t + jitter, curFrostRate);
      // Slight stochastic spacing variation so clicks never sound robotic
      frostAccum -= (rng() - 0.5) * 0.45;
      guard++;
    }
  }

  function setBreath(level, { at, pan } = {}) {
    curBreath = clamp01(level);
    const p = computeVoiceParams({ breath: curBreath });
    const attack = curBreath > 0.02 ? 0.14 : 0.19;
    setParam(breathGainNode.gain, p.breathGain, at, attack);
    setParam(breathF1.frequency, p.breathF1, at, 0.18);
    setParam(breathF2.frequency, p.breathF2, at, 0.18);
    if (pan !== undefined) setParam(breathPan.pan, clamp(pan, -0.8, 0.8), at, 0.08);
  }

  function setFinger(speed, pressure = 1, { at, pan } = {}) {
    curFingerSpeed = Math.max(0, Number.isFinite(speed) ? speed : 0);
    curFingerPressure = clamp01(pressure);
    const p = computeVoiceParams({
      fingerSpeed: curFingerSpeed,
      fingerPressure: curFingerPressure,
    });
    const isMoving = curFingerSpeed > 0.002 && curFingerPressure > 0.01;
    const tau = isMoving ? 0.045 : 0.035;
    setParam(squeakGainNode.gain, p.squeakGain, at, tau);
    setParam(squeakOsc.frequency, p.squeakFreq, at, 0.05);
    setParam(squeakBP.frequency, p.squeakFreq * 1.03, at, 0.05);
    setParam(slipLfo.frequency, p.stickSlipHz, at, 0.08);

    setParam(swishGainNode.gain, p.swishGain, at, tau);
    setParam(swishBP.frequency, p.swishFreq, at, 0.06);
    if (pan !== undefined) setParam(fingerPan.pan, clamp(pan, -0.8, 0.8), at, 0.05);
  }

  function setFrostGrowth(rate, { at, dt } = {}) {
    curFrostRate = clamp01(rate);
    if (dt !== undefined) {
      const t = at !== undefined ? at : ctx.currentTime;
      advanceFrostClicks(clamp(dt, 0, 0.1), t);
      lastFrostAt = t;
    } else if (at !== undefined) {
      if (lastFrostAt !== null) {
        advanceFrostClicks(clamp(at - lastFrostAt, 0, 0.1), at);
      }
      lastFrostAt = at;
    }
  }

  /**
   * Advance sparse procedural events (ice crystal growth ticks, distant street
   * church bell / sleigh bells, subtle room hearth warmth). Call once per frame.
   */
  function step(dt, at = undefined) {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    const t = at !== undefined ? at : ctx.currentTime;
    simClock += safeDt;

    // Only advance frost clicks here if setFrostGrowth didn't already advance at this timestamp
    if (lastFrostAt === null || Math.abs(t - lastFrostAt) > 1e-6) {
      advanceFrostClicks(safeDt, t);
      lastFrostAt = t;
    }

    if (ambienceLevel > 0.01 && !loopMode) {
      if (simClock >= nextBellAt) {
        triggerDistantBell({ at: t + 0.02, level: 0.28 + rng() * 0.10 });
        nextBellAt = simClock + 13.5 + rng() * 5.0;
      }
      if (simClock >= nextSleighAt) {
        triggerDistantSleigh({ at: t + 0.02, level: 0.24 + rng() * 0.10 });
        nextSleighAt = simClock + 11.0 + rng() * 5.5;
      }
      if (simClock >= nextHearthAt) {
        triggerHearthPop(t + rng() * safeDt);
        nextHearthAt = simClock + 1.4 + rng() * 2.4;
      }
    }
  }

  function setAmbience(level, { at } = {}) {
    ambienceLevel = clamp01(level);
    setParam(ambienceMaster.gain, ambienceLevel, at, 0.12);
  }

  function setMuted(isMuted, at = undefined) {
    muted = Boolean(isMuted);
    setParam(master.gain, muted ? 0 : targetVolume, at, 0.04);
  }

  function setVolume(v, at = undefined) {
    targetVolume = clamp01(v);
    if (!muted) setParam(master.gain, targetVolume, at, 0.05);
  }

  return {
    ctx,
    setBreath,
    setFinger,
    setFrostGrowth,
    drip,
    step,
    setAmbience,
    triggerDistantBell,
    triggerDistantSleigh,
    setMuted,
    setVolume,
    get muted() { return muted; },
    get volume() { return targetVolume; },
    set volume(v) { setVolume(v); },
  };
}
