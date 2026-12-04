// Procedural Christmas SFX (Web Audio, no samples): glass-bauble chime, sleigh bells,
// snow-globe swish, glitter sparkle, celesta twinkle, satin-ribbon rustle while dragging.
//
// createSfx(ctx) works with a live AudioContext or an OfflineAudioContext (tests / previews).
// Every trigger takes an optional seed: same seed -> sample-identical sound, so a ?loop
// recording sounds the same every period.

const TAU = Math.PI * 2;
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// C major pentatonic, celesta range (C6..E7): bright, unmistakably "Christmas music box"
const CELESTA = [1046.5, 1174.66, 1318.51, 1567.98, 1760.0, 2093.0, 2349.32, 2637.02];

export function createSfx(ctx) {
  const out = ctx.createGain(); out.gain.value = 0.9;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16; comp.knee.value = 10; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.25;
  out.connect(comp).connect(ctx.destination);

  // small warm room: generated stereo impulse, ~2.4 s, darker tail
  const verb = ctx.createConvolver();
  {
    const len = Math.floor(ctx.sampleRate * 2.4), ir = ctx.createBuffer(2, len, ctx.sampleRate), r = mulberry32(7);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c); let lp = 0;
      for (let i = 0; i < len; i++) { const x = i / len; lp += (r() * 2 - 1 - lp) * (0.55 - 0.4 * x); d[i] = lp * Math.pow(1 - x, 3.2) * (i < 90 ? i / 90 : 1); }
    }
    verb.buffer = ir;
  }
  const wet = ctx.createGain(); wet.gain.value = 0.32;
  verb.connect(wet).connect(out);
  const bus = ctx.createGain(); bus.connect(out); bus.connect(verb);

  const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  { const d = noise.getChannelData(0), r = mulberry32(11); for (let i = 0; i < d.length; i++) d[i] = r() * 2 - 1; }

  // pink noise (-3 dB/oct, Paul Kellet filter): soft air instead of white hiss
  const pink = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  {
    const d = pink.getChannelData(0), r = mulberry32(13); let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < d.length; i++) {
      const w = r() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
    }
  }
  const panNode = (p) => { const n = ctx.createStereoPanner(); n.pan.value = Math.max(-1, Math.min(1, p)); n.connect(bus); return n; };
  function partial(at, f, amp, decay, dest, attack = 0.002) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(amp, at + attack);
    g.gain.setTargetAtTime(0, at + attack, decay / 4.6);    // ~-40 dB after `decay` s
    o.connect(g).connect(dest); o.start(at); o.stop(at + attack + decay * 1.6 + 0.05);
  }
  function noiseBurst(at, dur, amp, type, f, q, dest, offset = 0) {
    const s = ctx.createBufferSource(), flt = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noise; flt.type = type; flt.frequency.value = f; flt.Q.value = q;
    g.gain.setValueAtTime(amp, at); g.gain.exponentialRampToValueAtTime(1e-4, at + dur);
    s.connect(flt).connect(g).connect(dest); s.start(at, offset % 1.8); s.stop(at + dur + 0.02);
  }

  // Thin blown-glass sphere: high, inharmonic partials with slow beating pairs (the shimmer
  // of a real bauble ring), a tiny bright "tink" transient on the strike.
  // Blown glass: an almost pure tone with a slow shimmer (detuned pair) and only faint
  // upper modes (thin glass shell ~1 : 2.71 : 5.15). Soft attack, no metallic strike.
  const GLASS = {
    // fingertip on the glass: high, tiny, quick
    touch: { f0: 2350, attack: 0.004, level: 0.08, modes: [[1, 1, 0.75], [2.71, 0.1, 0.3]] },
    // the bauble ringing free on release: lower, rounder, long soft tail
    ring: { f0: 1480, attack: 0.007, level: 0.075, modes: [[1, 1, 2.6], [2.71, 0.14, 1.1], [5.15, 0.035, 0.45]] },
  };
  function chime(at, v, r, { voice = 'ring', decayScale = 1, pitch = 1 } = {}) {
    const V = GLASS[voice], f0 = V.f0 * pitch * (1 + (r() - 0.5) * 0.012);
    const dest = panNode((r() - 0.5) * 0.25);
    for (const [ratio, a, d] of V.modes) {
      const beat = 0.5 + r() * 0.9;
      partial(at, f0 * ratio - beat / 2, a * v * V.level, d * decayScale, dest, V.attack);
      partial(at, f0 * ratio + beat / 2, a * v * V.level * 0.8, d * decayScale * 0.93, dest, V.attack * 1.3);
    }
  }


  // Sleigh bells: clusters of tiny bells (3 inharmonic partials + rattle), shaken in 1-3 strokes
  function bells(at, v, r, dur = 0.5) {
    const strokes = 1 + Math.round(v), per = 2 + Math.round(v * 3);
    for (let s = 0; s < strokes; s++) {
      const st = at + (s / strokes) * dur * (0.9 + r() * 0.2), a = v * (1 - s * 0.22);
      for (let i = 0; i < per; i++) {
        const t = st + Math.pow(r(), 1.8) * 0.09, f = 2900 + r() * 2600, dest = panNode((r() - 0.5) * 0.9);
        const d = 0.12 + r() * 0.22;
        partial(t, f, a * 0.022, d, dest, 0.002);
        partial(t, f * 1.51, a * 0.012, d * 0.7, dest, 0.002);
        partial(t, f * 2.14, a * 0.005, d * 0.45, dest, 0.002);
        noiseBurst(t, 0.02, a * 0.012, 'bandpass', f * 1.3, 4, dest, r() * 1.8);
      }
    }
  }

  // Glitter sparkle: soft high pings whose density thins out as the flakes slow down
  function sparkle(at, v, r, dur) {
    const n = Math.round(6 + v * 16);
    for (let i = 0; i < n; i++) {
      const u = r(), t = at + dur * (-Math.log(1 - u * (1 - Math.exp(-3))) / 3);
      const f = CELESTA[Math.floor(r() * CELESTA.length)] * (r() < 0.6 ? 2 : 4) * (1 + (r() - 0.5) * 0.004);
      partial(t, f, (0.005 + r() * 0.01) * v * (1 - (t - at) / dur * 0.6), 0.12 + r() * 0.3, panNode(r() * 1.6 - 0.8), 0.003);
    }
  }

  // Snow-globe swish: two band-passed noise layers sweeping up then settling, slowly
  // circling left/right like the swirl of flakes
  function swish(at, v, r, dur) {
    // a soft breath of air in the low-mids (pink noise, ~300-900 Hz, nothing above ~1.6 kHz):
    // blooms in, then fades quickly so it never sits under the ring
    for (const side of [-1, 1]) {
      const s = ctx.createBufferSource(), hp = ctx.createBiquadFilter(), bp = ctx.createBiquadFilter(), lp = ctx.createBiquadFilter(), g = ctx.createGain(), p = ctx.createStereoPanner();
      s.buffer = pink; s.loop = true;
      hp.type = 'highpass'; hp.frequency.value = 180; hp.Q.value = 0.5;
      bp.type = 'bandpass'; bp.Q.value = 0.5;
      const fPeak = 820 + side * 90 + r() * 80;
      bp.frequency.setValueAtTime(320, at);
      bp.frequency.exponentialRampToValueAtTime(fPeak, at + 0.35);
      bp.frequency.setTargetAtTime(380, at + 0.4, dur / 3);
      lp.type = 'lowpass'; lp.frequency.value = 1600; lp.Q.value = 0.5;
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(v * 0.09, at + 0.3);
      g.gain.setTargetAtTime(0, at + 0.35, dur / 5);
      const lfo = ctx.createOscillator(), lg = ctx.createGain();
      lfo.frequency.value = 0.5 + r() * 0.2; lg.gain.value = 0.3 * side;
      lfo.connect(lg).connect(p.pan);
      s.connect(hp).connect(bp).connect(lp).connect(g).connect(p).connect(bus);
      const end = at + 0.35 + dur + 0.2;
      s.start(at, r() * 1.8); s.stop(end); lfo.start(at); lfo.stop(end);
    }
  }

  // Music-box / celesta twinkle: a short pentatonic run down from the top
  function celesta(at, v, r) {
    const start = CELESTA.length - 1 - Math.floor(r() * 2), notes = 3;
    for (let i = 0; i < notes; i++) {
      const f = CELESTA[Math.max(0, start - i * 2)], t = at + i * (0.13 + r() * 0.02);
      const dest = panNode(0.25 - i * 0.2), a = v * 0.04 * (1 - i * 0.15);
      partial(t, f, a, 1.7, dest, 0.003);
      partial(t, f * 2, a * 0.22, 0.5, dest, 0.002);
      partial(t, f * 4.02, a * 0.08, 0.18, dest, 0.001);
    }
  }

  // Satin ribbon: continuous soft rustle, level follows drag speed (+ a hint of stretch tension)
  const rustle = ctx.createGain(); rustle.gain.value = 0;
  {
    const s = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), hs = ctx.createBiquadFilter();
    s.buffer = noise; s.loop = true;
    bp.type = 'bandpass'; bp.frequency.value = 2400; bp.Q.value = 0.5;
    hs.type = 'highshelf'; hs.frequency.value = 6000; hs.gain.value = -9;
    s.connect(bp).connect(hs).connect(rustle).connect(bus); s.start();
  }

  const rng = (seed) => mulberry32(seed ?? Math.floor(Math.random() * 2 ** 31));
  const now = () => ctx.currentTime + 0.01;
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  return {
    ctx,
    /** Fingers touch the glass: a light tap of the bauble + one tiny bell. */
    grab({ seed, at = now() } = {}) {
      const r = rng(seed);
      chime(at, 0.3, r, { voice: 'touch' });
    },
    /** Quick click (yank on the ribbon): brighter ring, a short jingle, a little glitter. */
    yank({ seed, at = now() } = {}) {
      const r = rng(seed);
      chime(at, 0.6, r, { voice: 'ring', decayScale: 0.6 });
      bells(at + 0.04, 0.1, r, 0.2);
    },
    /** Let go after a pull. pull = 0..1 (how far it was stretched). */
    release(pull, { seed, at = now() } = {}) {
      const r = rng(seed), s = clamp01(pull);
      // staggered so each layer has its own moment: ring -> breath of snow -> twinkle -> glitter
      chime(at, 0.7 + 0.3 * s, r, { voice: 'ring' });
      bells(at + 0.06, 0.15 + 0.2 * s, r, 0.3);
      swish(at + 0.08, 0.5 + 0.5 * s, r, 1.3 + 1.2 * s);
      celesta(at + 0.45, 0.5 + 0.4 * s, r);
      sparkle(at + 0.9, 0.4 + 0.5 * s, r, 2.5 + 3.5 * s);
    },
    /** Called every frame while held: drag speed (world units/s) and stretch 0..1. */
    drag(speed, stretch) {
      const lvl = clamp01(speed * 0.6) * 0.045 + clamp01(stretch) * 0.006;
      rustle.gain.setTargetAtTime(lvl, ctx.currentTime, 0.06);
    },
    stopDrag() { rustle.gain.setTargetAtTime(0, ctx.currentTime, 0.08); },
    set volume(v) { out.gain.setTargetAtTime(v, ctx.currentTime, 0.05); },
  };
}
