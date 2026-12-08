/**
 * Procedural Web Audio location-soundscape for Christmas Experience #3 — Frosty Window.
 * Zero sample files; works identically with a live AudioContext and an
 * OfflineAudioContext (used by scripts/sfx-reel.mjs). All randomness is seeded.
 *
 * Aesthetic: quiet night room next to a cold double-glazed window — location sound,
 * not "sound effects". Delicate, uncrowded, non-synthy, realistic spectra and sparse
 * events. Target overall RMS around -34 to -38 dBFS, peaks <= -16 dBFS.
 *
 * Public API:
 *   createSfx(ctx, { seed = 2026, ambience = true, loopMode = false } = {}) -> {
 *     ctx,
 *     setBreath(level, { at, pan } = {}),                  // soft airy close exhale, fades after hold start
 *     setFinger(speed, pressure = 1, { at, pan, x, y } = {}), // faint smooth rub + rare high squeaks on slow turns
 *     setFrostGrowth(rate, { at, dt } = {}),               // barely audible sparse ice-settling micro-crackles
 *     drip(size = 0.5, { at, pan, seed } = {}),            // rare barely audible soft wet tick
 *     step(dt, at),                                        // advances exhale decay, micro-crackles & distant events
 *     setAmbience(level, { at } = {}),                     // 0..1 quiet room tone + double-glazed snowy town hush
 *     triggerDistantBell({ at, level, seed } = {}),        // distant low-passed church bell outside glass
 *     triggerDistantSleigh({ at, level, seed } = {}),      // distant low-passed sleigh-bell shimmer outside glass
 *     resetLoopState(),                                    // resets per-period voice tracking in ?loop mode
 *     setMuted(bool, at),
 *     setVolume(v, at),
 *     get muted(),
 *     get volume(),
 *     set volume(v),
 *   }
 *
 * Pure acoustic parameter helper (unit-tested in Node):
 *   computeVoiceParams({ breath, breathAge, fingerSpeed, fingerPressure, frostRate })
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
 * @param {number} [input.breath=0] - Exhale hold level 0..1
 * @param {number} [input.breathAge=0] - Seconds elapsed since breath hold began
 * @param {number} [input.fingerSpeed=0] - Fingertip stroke speed (UV/s; ~0.03 slow curve .. ~0.45 fast straight)
 * @param {number} [input.fingerPressure=1] - Fingertip contact pressure 0..1
 * @param {number} [input.frostRate=0] - Frost regrowth rate 0..1
 */
export function computeVoiceParams({
  breath = 0,
  breathAge = 0,
  fingerSpeed = 0,
  fingerPressure = 1,
  frostRate = 0,
} = {}) {
  const b = clamp01(breath);
  const age = Math.max(0, Number.isFinite(breathAge) ? breathAge : 0);
  const spd = Math.max(0, Number.isFinite(fingerSpeed) ? fingerSpeed : 0);
  const pres = clamp01(fingerPressure);
  const fr = clamp01(frostRate);

  // Breath: short, soft, airy close human exhale — blooms at start of hold, then naturally fades
  // as the lungs empty (no tonal formant buzz, no roaring sustained whoosh).
  const exhaleFade = age <= 0.26 ? 1.0 : Math.exp(-(age - 0.26) / 0.50);
  const breathGain = b > 0.01 ? Math.pow(b, 1.1) * exhaleFade * 0.118 : 0;
  // Subtle broad air-cutoff brightness shift (stays soft and non-resonant)
  const breathCutoff = 1320 + b * 440 * exhaleFade;

  // Finger on cold wet glass:
  // Mostly a very faint smooth skin-on-wet-glass rub (zero continuous squeal or noise bed).
  // Occasional tiny high squeaks are triggered discretely on slow direction changes inside createSfx().
  const active = spd > 0.004 && pres > 0.01 ? 1 : 0;
  const pressScale = 0.5 + 0.5 * pres;
  const speedNorm = clamp01((spd - 0.004) / 0.48);
  const rubGain = active * Math.pow(speedNorm, 1.15) * pressScale * 0.042;
  const rubFreq = clamp(620 + speedNorm * 460, 620, 1120);

  // Frost crystal regrowth: very sparse micro-crackles (ice settling), never a continuous fizz
  const frostClickRate = fr > 0.04 ? 0.30 + Math.pow(fr, 1.35) * 1.65 : 0;

  return {
    breathGain,
    breathCutoff,
    rubGain,
    rubFreq,
    frostClickRate,
  };
}

/**
 * Generate a long seamless stereo Paul Kellet pink-noise buffer with an equal-power
 * wrap crossfade so looping is completely inaudible.
 */
function createSeamlessPinkBuffer(ctx, durationSec, seed) {
  const sr = ctx.sampleRate;
  const len = Math.max(4096, Math.round(sr * durationSec));
  const fade = Math.min(Math.round(sr * 1.2), len >> 2);
  const total = len + fade;
  const buf = ctx.createBuffer(2, len, sr);
  const pr = mulberry32(seed);

  for (let c = 0; c < 2; c++) {
    const raw = new Float32Array(total);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    // Pre-warm filter state for 256 samples
    for (let i = 0; i < 256; i++) {
      const w = pr() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      b6 = w * 0.115926;
    }
    for (let i = 0; i < total; i++) {
      const w = pr() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    const out = buf.getChannelData(c);
    out.set(raw.subarray(0, len));
    // Equal-power cosine crossfade between tail [len..len+fade) and head [0..fade)
    for (let i = 0; i < fade; i++) {
      const u = i / fade;
      const gHead = Math.sin(u * Math.PI * 0.5);
      const gTail = Math.cos(u * Math.PI * 0.5);
      out[i] = raw[i] * gHead + raw[len + i] * gTail;
    }
  }
  return buf;
}

/**
 * Create the Frosty Window procedural Web Audio engine.
 *
 * @param {BaseAudioContext} ctx - AudioContext or OfflineAudioContext
 * @param {object} [options]
 * @param {number} [options.seed=2026] - Deterministic PRNG seed
 * @param {boolean} [options.ambience=true] - Enable room tone & double-glazed outside bed
 * @param {boolean} [options.loopMode=false] - Suppress free-running distant events (driven by loop)
 */
export function createSfx(ctx, { seed = 2026, ambience = true, loopMode = false } = {}) {
  const sr = ctx.sampleRate;
  let rng = mulberry32(seed);

  // -------------------------------------------------------------------------
  // Master chain: masterGain -> gentle compressor -> transparent safety ceiling
  // -------------------------------------------------------------------------
  const master = ctx.createGain();
  master.gain.value = 1.0;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.knee.value = 14;
  comp.ratio.value = 2.5;
  comp.attack.value = 0.008;
  comp.release.value = 0.28;

  // Transparent safety ceiling well above target peaks (keeps peaks strictly < 0.9)
  const ceiling = ctx.createWaveShaper();
  {
    const n = 2048;
    const curve = new Float32Array(n);
    const limit = 0.45;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = limit * Math.tanh(x / limit);
    }
    ceiling.curve = curve;
    ceiling.oversample = '2x';
  }

  master.connect(comp).connect(ceiling).connect(ctx.destination);

  // -------------------------------------------------------------------------
  // Small, softly furnished night-room impulse response (~0.42 s)
  // Sparse early wall/window reflections + dark, heavily damped diffuse tail.
  // -------------------------------------------------------------------------
  const roomVerb = ctx.createConvolver();
  {
    const len = Math.floor(sr * 0.42);
    const ir = ctx.createBuffer(2, len, sr);
    const irRng = mulberry32(seed + 17);
    const earlyMs = [
      [4.2, 0.22, 0.16],
      [8.9, 0.14, 0.19],
      [13.7, 0.11, 0.09],
      [19.4, 0.07, 0.10],
      [26.8, 0.05, 0.06],
    ];
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      // Early discrete small-room reflections (softened by curtains/carpet)
      for (const [ms, ampL, ampR] of earlyMs) {
        const idx = Math.min(len - 4, Math.floor((ms / 1000) * sr) + (c === 1 ? 19 : 0));
        const a = (c === 0 ? ampL : ampR) * (irRng() > 0.5 ? 1 : -1);
        d[idx] += a * 0.35;
        d[idx + 1] += a * 0.45;
        d[idx + 2] += a * 0.20;
      }
      // Dark diffuse tail
      let lp = 0;
      const tailStart = Math.floor(sr * 0.012);
      for (let i = tailStart; i < len; i++) {
        const x = (i - tailStart) / (len - tailStart);
        const coeff = 0.22 - 0.16 * x; // dark warm domestic absorption
        lp += (irRng() * 2 - 1 - lp) * coeff;
        const env = Math.pow(1 - x, 4.0) * Math.min(1, (i - tailStart) / (sr * 0.018));
        d[i] += lp * env * 0.28;
      }
    }
    roomVerb.buffer = ir;
  }
  const verbWet = ctx.createGain();
  verbWet.gain.value = 0.14;
  roomVerb.connect(verbWet).connect(master);

  // Close interior bus (breath, fingertip rub/squeaks, drips, ice micro-crackles)
  const nearBus = ctx.createGain();
  nearBus.connect(master);
  nearBus.connect(roomVerb);

  // Outside-through-double-glazing bus: 2-stage lowpass attenuates exterior highs realistically
  const outsideBus = ctx.createGain();
  const glassLP1 = ctx.createBiquadFilter();
  glassLP1.type = 'lowpass';
  glassLP1.frequency.value = 920;
  glassLP1.Q.value = 0.5;
  const glassLP2 = ctx.createBiquadFilter();
  glassLP2.type = 'lowpass';
  glassLP2.frequency.value = 1180;
  glassLP2.Q.value = 0.5;
  const outsideDry = ctx.createGain();
  outsideDry.gain.value = 0.55;
  const outsideWet = ctx.createGain();
  outsideWet.gain.value = 0.45;
  outsideBus.connect(glassLP1).connect(glassLP2);
  glassLP2.connect(outsideDry).connect(master);
  glassLP2.connect(outsideWet).connect(roomVerb);

  // -------------------------------------------------------------------------
  // Long non-commensurate seamless stereo pink noise buffers (zero audible loop)
  // -------------------------------------------------------------------------
  const roomNoiseBuf = createSeamlessPinkBuffer(ctx, 13.7, seed + 31);
  const airNoiseBuf = createSeamlessPinkBuffer(ctx, 17.3, seed + 47);

  // Seeded broadband buffer for microscopic ice fractures and tiny wet ticks
  const tickBuf = ctx.createBuffer(1, Math.round(sr * 3.0), sr);
  {
    const tr = mulberry32(seed + 53);
    const d = tickBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = tr() * 2 - 1;
  }

  function setParam(param, value, at, tau) {
    const t = at !== undefined ? at : ctx.currentTime;
    param.setTargetAtTime(value, t, tau);
  }

  // -------------------------------------------------------------------------
  // Voice 1: Breath — close human exhale onto cold glass
  // Soft, airy, slightly warm, broad non-resonant spectrum (no formant buzz).
  // Blooms gently at hold onset and fades naturally as lungs empty.
  // -------------------------------------------------------------------------
  const breathGainNode = ctx.createGain();
  breathGainNode.gain.value = 0;
  const breathPan = ctx.createStereoPanner();
  breathPan.pan.value = -0.04;
  const breathLP = ctx.createBiquadFilter();
  breathLP.type = 'lowpass';
  breathLP.frequency.value = 1550;
  breathLP.Q.value = 0.45;
  {
    const src = ctx.createBufferSource();
    src.buffer = airNoiseBuf;
    src.loop = true;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 240;
    hp.Q.value = 0.5;

    // Gentle broad warm proximity tilt (zero resonant formant peak)
    const warmth = ctx.createBiquadFilter();
    warmth.type = 'peaking';
    warmth.frequency.value = 520;
    warmth.Q.value = 0.5;
    warmth.gain.value = 1.5;

    // Second gentle rolloff keeps air soft and papery against cold glass
    const airTilt = ctx.createBiquadFilter();
    airTilt.type = 'highshelf';
    airTilt.frequency.value = 2000;
    airTilt.gain.value = -10;

    src.connect(hp).connect(warmth).connect(breathLP).connect(airTilt).connect(breathGainNode).connect(breathPan).connect(nearBus);
    src.start(0, 1.3);
  }

  // -------------------------------------------------------------------------
  // Voice 2: Fingertip on cold wet glass
  //   A) Very faint smooth skin-on-wet-glass rub (broad filtered pink noise, strictly gated)
  //   B) Rare tiny high stick-slip squeaks ONLY on slow direction changes (one-shot micro-chirp)
  // -------------------------------------------------------------------------
  const fingerPan = ctx.createStereoPanner();
  fingerPan.pan.value = 0;
  fingerPan.connect(nearBus);

  const rubGainNode = ctx.createGain();
  rubGainNode.gain.value = 0;
  const rubBP = ctx.createBiquadFilter();
  rubBP.type = 'bandpass';
  rubBP.frequency.value = 820;
  rubBP.Q.value = 0.85;
  {
    const src = ctx.createBufferSource();
    src.buffer = airNoiseBuf;
    src.loop = true;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 280;
    hp.Q.value = 0.5;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1380;
    lp.Q.value = 0.5;

    src.connect(hp).connect(rubBP).connect(lp).connect(rubGainNode).connect(fingerPan);
    src.start(0, 6.4);
  }

  /** Tiny, brief high stick-slip squeak on a slow direction change on wet glass. */
  function triggerMicroSqueak(at, intensity, panVal, r = rng) {
    const dur = 0.026 + r() * 0.030; // 26..56 ms, very brief
    const f0 = 2450 + r() * 1250;    // 2.45..3.7 kHz delicate wet-glass high squeak
    const drift = 1 + (r() - 0.35) * 0.08; // slight organic tension bend
    const amp = (0.010 + r() * 0.008) * clamp(intensity, 0.4, 1.0);

    const pNode = ctx.createStereoPanner();
    pNode.pan.value = clamp(panVal, -0.75, 0.75);
    pNode.connect(nearBus);

    // Pure delicate glass stick-slip fundamental
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, at);
    osc.frequency.exponentialRampToValueAtTime(f0 * drift, at + dur);

    const g = ctx.createGain();
    const atk = Math.min(0.009, dur * 0.3);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(amp, at + atk);
    g.gain.exponentialRampToValueAtTime(1e-5, at + dur);

    osc.connect(g).connect(pNode);
    osc.start(at);
    osc.stop(at + dur + 0.015);

    // Subtle accompanying narrow friction whisper so the chirp feels skin-coupled, not synthetic
    const air = ctx.createBufferSource();
    air.buffer = tickBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = f0 * 0.96;
    bp.Q.value = 7.0;
    const ag = ctx.createGain();
    ag.gain.setValueAtTime(0, at);
    ag.gain.linearRampToValueAtTime(amp * 0.55, at + atk);
    ag.gain.exponentialRampToValueAtTime(1e-5, at + dur);
    air.connect(bp).connect(ag).connect(pNode);
    air.start(at, r() * 2.5);
    air.stop(at + dur + 0.015);
  }

  // -------------------------------------------------------------------------
  // Voice 5: Quiet Room Tone + Muffled Snowy Town Outside Double Glazing
  // -------------------------------------------------------------------------
  const ambienceMaster = ctx.createGain();
  ambienceMaster.gain.value = ambience ? 1.0 : 0.0;
  ambienceMaster.connect(master);

  // 5A: Warm, quiet interior room tone (very low broadband, slightly dark, zero sub-bass rumble)
  {
    const src = ctx.createBufferSource();
    src.buffer = roomNoiseBuf;
    src.loop = true;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 78;
    hp.Q.value = 0.5;

    const subTrim = ctx.createBiquadFilter();
    subTrim.type = 'lowshelf';
    subTrim.frequency.value = 130;
    subTrim.gain.value = -3.5;

    const tilt = ctx.createBiquadFilter();
    tilt.type = 'highshelf';
    tilt.frequency.value = 420;
    tilt.gain.value = -4.8;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1350;
    lp.Q.value = 0.45;

    const g = ctx.createGain();
    g.gain.value = 0.046;

    src.connect(hp).connect(subTrim).connect(tilt).connect(lp).connect(g).connect(ambienceMaster);
    src.start(0, 0.4);
  }

  // 5B: Muffled outside snowy-town hush heard through double glazing
  // Two cascaded lowpass stages replicate double-pane glass transmission loss (zero rhythmic LFO)
  {
    const src = ctx.createBufferSource();
    src.buffer = airNoiseBuf;
    src.loop = true;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 88;
    hp.Q.value = 0.5;

    const lp1 = ctx.createBiquadFilter();
    lp1.type = 'lowpass';
    lp1.frequency.value = 290;
    lp1.Q.value = 0.5;

    const lp2 = ctx.createBiquadFilter();
    lp2.type = 'lowpass';
    lp2.frequency.value = 390;
    lp2.Q.value = 0.5;

    const g = ctx.createGain();
    g.gain.value = 0.068;

    src.connect(hp).connect(lp1).connect(lp2).connect(g).connect(ambienceMaster);
    src.start(0, 4.1);
  }

  // -------------------------------------------------------------------------
  // One-shot & ultra-sparse micro-event synthesizers
  // -------------------------------------------------------------------------

  function partial(at, freq, amp, decay, dest, attack = 0.015) {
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
    o.stop(at + attack + decay * 1.55 + 0.05);
  }

  /**
   * Extremely faint, dry crystalline micro-crackle (ice settling on cold glass),
   * almost at the threshold of hearing — never a musical tinkle or fizz.
   */
  function triggerFrostClick(at, intensity, r = rng) {
    const pan = ctx.createStereoPanner();
    pan.pan.value = clamp(-0.08 + (r() - 0.5) * 0.85, -0.75, 0.75);
    pan.connect(nearBus);

    // Dry 2.5..5 ms high-frequency ice micro-fracture (threshold-of-hearing ice settling)
    const src = ctx.createBufferSource();
    src.buffer = tickBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 3400 + r() * 2800;
    bp.Q.value = 3.2 + r() * 2.4;

    const g = ctx.createGain();
    const amp = (0.020 + r() * 0.018) * (0.55 + 0.45 * intensity);
    const dur = 0.0028 + r() * 0.0038;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(amp, at + 0.0006);
    g.gain.exponentialRampToValueAtTime(1e-5, at + dur);

    src.connect(bp).connect(g).connect(pan);
    src.start(at, r() * 2.8);
    src.stop(at + dur + 0.01);
  }

  /**
   * Voice 4: Barely audible soft wet tick when a melt drop detaches/lands, rare.
   * Throttled so drops never clatter or sound like a dripping faucet.
   */
  let lastDripAt = -10;
  function drip(size = 0.5, { at, pan = undefined, seed: dSeed } = {}) {
    const r = dSeed !== undefined ? mulberry32(dSeed) : rng;
    const s = clamp01(size);
    const t = at !== undefined ? at : ctx.currentTime + 0.005;

    // Keep drips rare and uncrowded (minimum ~1.1 s between ticks)
    if (t - lastDripAt < 1.1) return;
    lastDripAt = t;

    const pNode = ctx.createStereoPanner();
    pNode.pan.value = clamp(pan !== undefined ? pan : -0.10 + (r() - 0.5) * 0.5, -0.75, 0.75);
    pNode.connect(nearBus);

    // Very soft, muted wet surface-tension tick (no cartoonish loud sine bloop)
    const tick = ctx.createBufferSource();
    tick.buffer = tickBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = (1350 - s * 320) * (0.9 + r() * 0.2);
    bp.Q.value = 2.6;

    const tg = ctx.createGain();
    const amp = 0.022 + s * 0.018;
    tg.gain.setValueAtTime(0, t);
    tg.gain.linearRampToValueAtTime(amp, t + 0.0012);
    tg.gain.exponentialRampToValueAtTime(1e-5, t + 0.0095);
    tick.connect(bp).connect(tg).connect(pNode);
    tick.start(t, r() * 2.8);
    tick.stop(t + 0.016);

    // Whisper-faint damped water-bead body (barely perceptible)
    const f0 = (1050 - s * 280) * (0.94 + r() * 0.12);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.12, t + 0.014);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0, t);
    og.gain.linearRampToValueAtTime(amp * 0.36, t + 0.002);
    og.gain.exponentialRampToValueAtTime(1e-5, t + 0.018);
    osc.connect(og).connect(pNode);
    osc.start(t);
    osc.stop(t + 0.025);
  }

  /** Very distant, muffled church bell heard through double glazing across a snowy town. */
  function triggerDistantBell({ at, level = 0.22, seed: bSeed } = {}) {
    const r = bSeed !== undefined ? mulberry32(bSeed) : rng;
    const t = at !== undefined ? at : ctx.currentTime + 0.01;
    const lvl = clamp01(level) * ambienceLevel;
    if (lvl < 0.01) return;

    const pan = ctx.createStereoPanner();
    pan.pan.value = -0.34;
    const distLP = ctx.createBiquadFilter();
    distLP.type = 'lowpass';
    distLP.frequency.value = 540;
    distLP.Q.value = 0.5;
    distLP.connect(pan).connect(outsideBus);

    // Distant bronze bell on G3 (196 Hz), distance-softened attack & muffled overtones
    const f0 = 196.0 * (1 + (r() - 0.5) * 0.003);
    const modes = [
      [0.5, 0.36, 4.2],
      [1.0, 0.56, 3.1],
      [1.19, 0.24, 2.1],
      [1.50, 0.12, 1.5],
      [2.00, 0.10, 1.0],
    ];
    for (const [ratio, amp, dec] of modes) {
      partial(t, f0 * ratio, amp * lvl * 0.085, dec, distLP, 0.036);
    }
  }

  /** Very distant, soft low-passed sleigh-bell shimmer outside the snowy window. */
  function triggerDistantSleigh({ at, level = 0.20, seed: sSeed } = {}) {
    const r = sSeed !== undefined ? mulberry32(sSeed) : rng;
    const t0 = at !== undefined ? at : ctx.currentTime + 0.01;
    const lvl = clamp01(level) * ambienceLevel;
    if (lvl < 0.01) return;

    const pan = ctx.createStereoPanner();
    pan.pan.value = -0.18 + (r() - 0.5) * 0.45;
    // Heavy double-glazing attenuation: only a warm dreamy distant shimmer gets through
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1350;
    lp.Q.value = 0.5;
    lp.connect(pan).connect(outsideBus);

    const strokes = 2;
    for (let s = 0; s < strokes; s++) {
      const st = t0 + s * (0.30 + r() * 0.05);
      const env = (1 - s * 0.28) * lvl;
      for (let i = 0; i < 3; i++) {
        const ti = st + r() * 0.055;
        const f = 1750 + r() * 1150;
        const d = 0.14 + r() * 0.14;
        partial(ti, f, env * 0.042, d, lp, 0.012);
        partial(ti, f * 1.48, env * 0.018, d * 0.6, lp, 0.012);
      }
    }
  }

  // -------------------------------------------------------------------------
  // State & continuous setters
  // -------------------------------------------------------------------------
  let muted = false;
  let targetVolume = 1.0;
  let ambienceLevel = ambience ? 1.0 : 0.0;

  let curBreath = 0;
  let breathHolding = false;
  let breathAge = 0;
  let breathCutoffJitter = 0;
  let lastBreathAt = null;

  let curFingerSpeed = 0;
  let curFingerPressure = 0;
  let prevFingerX = null;
  let prevFingerY = null;
  let smoothDirX = 0;
  let smoothDirY = 0;
  let hasSmoothDir = false;
  let lastSqueakAt = -10;
  let prevSpeedForTurn = 0;

  let curFrostRate = 0;
  let frostNextWait = 0.65;
  let lastFrostAt = null;

  let simClock = 0;
  // Distant exterior events spaced tens of seconds apart in live interactive mode
  let nextBellAt = 16.0 + rng() * 8.0;
  let nextSleighAt = 32.0 + rng() * 12.0;

  function resetLoopState() {
    rng = mulberry32(seed);
    curBreath = 0;
    breathHolding = false;
    breathAge = 0;
    breathCutoffJitter = 0;
    lastBreathAt = null;
    curFingerSpeed = 0;
    curFingerPressure = 0;
    prevFingerX = null;
    prevFingerY = null;
    smoothDirX = 0;
    smoothDirY = 0;
    hasSmoothDir = false;
    lastSqueakAt = -10;
    prevSpeedForTurn = 0;
    curFrostRate = 0;
    frostNextWait = 0.65;
    lastFrostAt = null;
    lastDripAt = -10;
  }

  function advanceFrostClicks(dt, t) {
    if (dt <= 0) return;
    const p = computeVoiceParams({ frostRate: curFrostRate });
    if (p.frostClickRate <= 0) {
      frostNextWait = Math.min(frostNextWait, 0.45);
      return;
    }
    frostNextWait -= dt * p.frostClickRate;
    let guard = 0;
    while (frostNextWait <= 0 && guard < 2) {
      const jitter = rng() * Math.min(dt, 0.04);
      triggerFrostClick(t + jitter, curFrostRate);
      // Exponential inter-arrival (Poisson process) -> organic sparse settling crackles
      frostNextWait += -Math.log(Math.max(1e-4, 1 - rng() * 0.96));
      guard++;
    }
  }

  function setBreath(level, { at, pan } = {}) {
    const t = at !== undefined ? at : ctx.currentTime;
    const dt = lastBreathAt !== null ? clamp(t - lastBreathAt, 0, 0.1) : 0;
    lastBreathAt = t;

    curBreath = clamp01(level);
    if (curBreath > 0.03) {
      if (!breathHolding) {
        breathHolding = true;
        breathAge = 0;
        breathCutoffJitter = (rng() - 0.5) * 220;
      } else {
        breathAge += dt;
      }
    } else {
      breathHolding = false;
      breathAge = 0;
    }

    const p = computeVoiceParams({ breath: curBreath, breathAge });
    const tau = curBreath > 0.03 ? 0.125 : 0.15;
    setParam(breathGainNode.gain, p.breathGain, t, tau);
    setParam(breathLP.frequency, clamp(p.breathCutoff + breathCutoffJitter, 1050, 2100), t, 0.14);
    if (pan !== undefined) setParam(breathPan.pan, clamp(pan, -0.8, 0.8), t, 0.08);
  }

  function setFinger(speed, pressure = 1, { at, pan, x, y } = {}) {
    const t = at !== undefined ? at : ctx.currentTime;
    curFingerSpeed = Math.max(0, Number.isFinite(speed) ? speed : 0);
    curFingerPressure = clamp01(pressure);

    const p = computeVoiceParams({
      fingerSpeed: curFingerSpeed,
      fingerPressure: curFingerPressure,
    });
    const isMoving = curFingerSpeed > 0.004 && curFingerPressure > 0.01;
    const tau = isMoving ? 0.032 : 0.022;
    setParam(rubGainNode.gain, p.rubGain, t, tau);
    setParam(rubBP.frequency, p.rubFreq, t, 0.045);

    const panVal = pan !== undefined ? clamp(pan, -0.8, 0.8) : fingerPan.pan.value;
    if (pan !== undefined) setParam(fingerPan.pan, panVal, t, 0.04);

    // Detect occasional slow direction changes -> rare tiny high wet-glass squeak
    if (!isMoving) {
      prevFingerX = null;
      prevFingerY = null;
      hasSmoothDir = false;
      prevSpeedForTurn = 0;
      return;
    }

    let sharpSlowTurn = false;
    const inSlowZone = curFingerSpeed >= 0.018 && curFingerSpeed <= 0.22;

    if (Number.isFinite(x) && Number.isFinite(y)) {
      if (prevFingerX !== null && prevFingerY !== null) {
        const dx = x - prevFingerX;
        const dy = y - prevFingerY;
        const dist = Math.hypot(dx, dy);
        if (dist > 0.00025) {
          const ux = dx / dist;
          const uy = dy / dist;
          if (hasSmoothDir) {
            const dot = ux * smoothDirX + uy * smoothDirY;
            // Meaningful direction change relative to ~0.12 s smoothed travel vector while moving slowly
            if (inSlowZone && dot < 0.50) sharpSlowTurn = true;
            // Exponentially smooth travel direction over ~8 frames so slow loops & reversals register
            const sx = smoothDirX * 0.86 + ux * 0.14;
            const sy = smoothDirY * 0.86 + uy * 0.14;
            const sl = Math.hypot(sx, sy);
            if (sl > 1e-4) {
              smoothDirX = sx / sl;
              smoothDirY = sy / sl;
            }
          } else {
            smoothDirX = ux;
            smoothDirY = uy;
            hasSmoothDir = true;
          }
          prevFingerX = x;
          prevFingerY = y;
        }
      } else {
        prevFingerX = x;
        prevFingerY = y;
        hasSmoothDir = false;
      }
    } else if (inSlowZone && prevSpeedForTurn > curFingerSpeed * 1.35 && prevSpeedForTurn > 0.11) {
      // Fallback proxy when (x, y) is omitted: noticeable deceleration into a slow corner
      sharpSlowTurn = true;
    }
    prevSpeedForTurn = curFingerSpeed;

    if (sharpSlowTurn && t - lastSqueakAt > 1.05) {
      // Rare (~28%) so squeaks feel incidental and authentic, never repetitive
      if (rng() < 0.28) {
        lastSqueakAt = t;
        const intensity = clamp01(1 - (curFingerSpeed - 0.02) / 0.22) * curFingerPressure;
        triggerMicroSqueak(t + 0.004, intensity, panVal);
      } else {
        // Short refractory period even when a turn stays silent
        lastSqueakAt = t - 0.65;
      }
    }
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
   * Advance sparse procedural events (ice-settling micro-crackles and very spaced-out
   * distant street church bell / sleigh shimmer). Call once per frame.
   */
  function step(dt, at = undefined) {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    const t = at !== undefined ? at : ctx.currentTime;
    simClock += safeDt;

    if (lastFrostAt === null || Math.abs(t - lastFrostAt) > 1e-6) {
      advanceFrostClicks(safeDt, t);
      lastFrostAt = t;
    }

    if (ambienceLevel > 0.01 && !loopMode) {
      if (simClock >= nextBellAt) {
        triggerDistantBell({ at: t + 0.02, level: 0.18 + rng() * 0.08 });
        nextBellAt = simClock + 36.0 + rng() * 18.0;
      }
      if (simClock >= nextSleighAt) {
        triggerDistantSleigh({ at: t + 0.02, level: 0.16 + rng() * 0.08 });
        nextSleighAt = simClock + 40.0 + rng() * 20.0;
      }
    }
  }

  function setAmbience(level, { at } = {}) {
    ambienceLevel = clamp01(level);
    setParam(ambienceMaster.gain, ambienceLevel, at, 0.14);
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
    resetLoopState,
    setMuted,
    setVolume,
    get muted() { return muted; },
    get volume() { return targetVolume; },
    set volume(v) { setVolume(v); },
  };
}
