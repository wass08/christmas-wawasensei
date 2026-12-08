/**
 * Pure, deterministic recording-loop timeline (?loop=T) for the frosty window.
 *
 * Timeline story (default T = 12 s, scales proportionally for any T > 0):
 *   1. Frame 0 (t = 0):
 *      Pane is already fully frosted & sparkling (instant visual payoff).
 *   2. Breath hook (0.025*T .. 0.185*T, i.e. 0.30 s .. 2.22 s at T = 12 s):
 *      Warm close exhale starts within ~0.3 s, fogging & softening the center
 *      of the safe box so viewers see immediate action well before 1.3 s.
 *   3. Cursive writing (0.195*T .. 0.645*T, i.e. 2.34 s .. 7.74 s at T = 12 s):
 *      A fingertip writes "Merry Christmas" (or 'heart' / 'tree') inside the
 *      main glass pane safe box with natural human speed variation & lifts.
 *   4. Drops & frost regrowth (0.645*T .. 1.0*T, i.e. 7.74 s .. 12.0 s):
 *      Brief hold while melt drops release and run down the wet strokes, then
 *      ice crystals creep back across the writing, settling smoothly to 0
 *      before T so the final frames match Frame 0 seamlessly.
 *
 * Integration ideas for matching Frame 0 on the GPU frost simulation:
 *   - Snapshot the pre-rolled GPU frost state right after pre-roll as `frost0`.
 *   - During 'regrow', boost `frost.u.cool` / `thickRate` proportionally to
 *     `state.regrowRate` so real Kobayashi dendrites fill the cleared strokes.
 *   - Over the final ~8% of the loop (smoothstep on progress 0.90..0.99),
 *     blend the residual phase/thickness field gently toward `frost0` so the
 *     loop seam at t = T -> 0 is pixel-identical with zero visible jump.
 *
 * Public API:
 *   - LOOP_DEFAULTS: { T, text, layout }
 *   - LOOP_PHASES: normalized [0..1] phase boundaries
 *   - DEFAULT_SAFE_BOX: { u0, u1, v0, v1, paneAspect } inside main left glass pane
 *   - loopInput(t, { T, text, layout, box } = {}) ->
 *       {
 *         breath: { active: boolean, x: number, y: number, level: number },
 *         finger: { down: boolean, x: number, y: number, speed: number },
 *         phase: 'breath' | 'write' | 'regrow',
 *         loopTime: number,
 *         progress: number,
 *         regrowRate: number,
 *         strokeIndex: number,
 *       }
 *   - getLoopDrips({ T, text, layout, box, seed } = {}) ->
 *       Array<{ t: number, x: number, y: number, size: number }>
 */

import { getStrokes, getBounds, sampleAt } from './handwriting.js';

export const LOOP_DEFAULTS = Object.freeze({
  T: 12,
  text: 'merry-christmas',
  layout: 'two',
});

/** Normalized phase boundaries in [0, 1] of loop period T. */
export const LOOP_PHASES = Object.freeze({
  breathStart: 0.025, // 0.30 s at T = 12 s (instant visual hook)
  breathPeak: 0.095,  // 1.14 s at T = 12 s
  breathHoldEnd: 0.145, // 1.74 s at T = 12 s
  breathEnd: 0.185,   // 2.22 s at T = 12 s
  writeStart: 0.195,  // 2.34 s at T = 12 s
  writeEnd: 0.645,    // 7.74 s at T = 12 s (5.40 s writing window)
  regrowStart: 0.645, // 7.74 s at T = 12 s (drops run, then frost creeps back)
  regrowRampStart: 0.70, // 8.40 s at T = 12 s
  regrowPeak: 0.83,   // 9.96 s at T = 12 s
  regrowSettle: 0.975, // 11.70 s at T = 12 s (0.30 s settled sparkling buffer)
});

/**
 * Default pane-UV safe box placed inside the left main glass pane of src/main.js:
 *   - Left stile inner edge: u = 0.0
 *   - Vertical glazing bar (muntin): u = 0.630 .. 0.664
 *   - Bottom rail / foreground mug clearance: v >= 0.24
 *   - Top rail clearance: v <= 0.78
 *   - Physical glass aspect ratio: regionW / regionH = 0.78 / 0.455
 */
export const DEFAULT_SAFE_BOX = Object.freeze({
  u0: 0.08,
  u1: 0.56,
  v0: 0.24,
  v1: 0.78,
  paneAspect: 0.78 / 0.455,
});

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(edge1 - edge0, 1e-9), 0, 1);
  return t * t * (3 - 2 * t);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Small pure memo cache for stroke geometry (avoids re-sampling Bezier paths at 60+ fps)
const strokeCache = new Map();

function getCachedStrokes(text, layout, writeDuration) {
  const key = `${text}|${layout}|${writeDuration.toFixed(6)}`;
  let entry = strokeCache.get(key);
  if (!entry) {
    const strokes = getStrokes(text, { layout, duration: writeDuration });
    const bounds = getBounds(strokes);
    entry = { strokes, bounds };
    if (strokeCache.size > 32) {
      const firstKey = strokeCache.keys().next().value;
      strokeCache.delete(firstKey);
    }
    strokeCache.set(key, entry);
  }
  return entry;
}

function resolveBox(box) {
  const u0 = clamp(box?.u0 ?? DEFAULT_SAFE_BOX.u0, 0, 1);
  const u1 = clamp(box?.u1 ?? DEFAULT_SAFE_BOX.u1, u0 + 1e-4, 1);
  const v0 = clamp(box?.v0 ?? DEFAULT_SAFE_BOX.v0, 0, 1);
  const v1 = clamp(box?.v1 ?? DEFAULT_SAFE_BOX.v1, v0 + 1e-4, 1);
  const paneAspect = Number.isFinite(box?.paneAspect) && box.paneAspect > 0
    ? box.paneAspect
    : DEFAULT_SAFE_BOX.paneAspect;
  return { u0, u1, v0, v1, paneAspect };
}

/** Map a handwriting-space point (x, y) into pane UV inside `box` without aspect distortion. */
function mapToBox(x, y, bounds, box) {
  const availW = (box.u1 - box.u0) * box.paneAspect;
  const availH = box.v1 - box.v0;
  const hwW = Math.max(bounds.width, 1e-4);
  const hwH = Math.max(bounds.height, 1e-4);
  const scaleV = Math.min(availW / hwW, availH / hwH);
  const scaleU = scaleV / box.paneAspect;

  const uCenter = 0.5 * (box.u0 + box.u1);
  const vCenter = 0.5 * (box.v0 + box.v1);
  const xCenter = 0.5 * (bounds.minX + bounds.maxX);
  const yCenter = 0.5 * (bounds.minY + bounds.maxY);

  return {
    u: clamp(uCenter + (x - xCenter) * scaleU, box.u0, box.u1),
    v: clamp(vCenter + (y - yCenter) * scaleV, box.v0, box.v1),
    scaleU,
    scaleV,
  };
}

/**
 * Compute deterministic scripted loop input at time `t` (wraps seamlessly modulo `T`).
 *
 * @param {number} t - Elapsed time in seconds (any real number; wraps mod T)
 * @param {object} [options]
 * @param {number} [options.T=12] - Loop period in seconds
 * @param {string} [options.text='merry-christmas'] - Handwriting preset ('merry-christmas'|'heart'|'tree')
 * @param {'two'|'one'} [options.layout='two'] - Layout for 'merry-christmas'
 * @param {{ u0?: number, u1?: number, v0?: number, v1?: number, paneAspect?: number }} [options.box] - Pane UV safe box
 */
export function loopInput(
  t,
  {
    T = LOOP_DEFAULTS.T,
    text = LOOP_DEFAULTS.text,
    layout = LOOP_DEFAULTS.layout,
    box = DEFAULT_SAFE_BOX,
  } = {},
) {
  const period = Number.isFinite(T) && T > 0 ? T : LOOP_DEFAULTS.T;
  const safeT = Number.isFinite(t) ? t : 0;
  const loopTime = ((safeT % period) + period) % period;
  const progress = loopTime / period;
  const uvBox = resolveBox(box);

  const writeStart = LOOP_PHASES.writeStart * period;
  const writeEnd = LOOP_PHASES.writeEnd * period;
  const writeDur = Math.max(writeEnd - writeStart, 1e-4);
  const { strokes, bounds } = getCachedStrokes(text, layout, writeDur);

  // Determine current phase
  let phase;
  if (progress < LOOP_PHASES.writeStart) {
    phase = 'breath';
  } else if (progress < LOOP_PHASES.writeEnd) {
    phase = 'write';
  } else {
    phase = 'regrow';
  }

  // ---- 1. Breath envelope & subtle natural exhale drift across center of safe box ----
  const bStart = LOOP_PHASES.breathStart;
  const bPeak = LOOP_PHASES.breathPeak;
  const bHoldEnd = LOOP_PHASES.breathHoldEnd;
  const bEnd = LOOP_PHASES.breathEnd;

  let breathLevel = 0;
  if (progress > bStart && progress < bEnd) {
    const attack = smoothstep(bStart, bPeak, progress);
    const release = 1 - smoothstep(bHoldEnd, bEnd, progress);
    breathLevel = attack * release;
  }
  const breathActive = breathLevel > 1e-3;
  const breathU0 = 0.5 * (uvBox.u0 + uvBox.u1);
  const breathV0 = 0.5 * (uvBox.v0 + uvBox.v1) + 0.02 * (uvBox.v1 - uvBox.v0);
  const breathSpan = clamp((progress - bStart) / Math.max(bEnd - bStart, 1e-6), 0, 1);
  // Gentle figure-8 warmth drift so breath fog covers the writing zone organically
  const breathX = clamp(
    breathU0 + Math.sin(breathSpan * Math.PI * 2) * 0.06 * (uvBox.u1 - uvBox.u0),
    uvBox.u0,
    uvBox.u1,
  );
  const breathY = clamp(
    breathV0 + Math.sin(breathSpan * Math.PI) * 0.035 * (uvBox.v1 - uvBox.v0),
    uvBox.v0,
    uvBox.v1,
  );

  // ---- 2. Finger writing state ----
  let fingerDown = false;
  let fingerX = breathU0;
  let fingerY = breathV0;
  let fingerSpeed = 0;
  let strokeIndex = -1;

  if (phase === 'write') {
    const localT = loopTime - writeStart;
    const sample = sampleAt(strokes, localT);
    const mapped = mapToBox(sample.x, sample.y, bounds, uvBox);
    fingerDown = sample.down;
    fingerX = mapped.u;
    fingerY = mapped.v;
    // Scale handwriting speed (normalized-width units / s) into physical pane-height UV speed
    fingerSpeed = sample.down ? sample.speed * mapped.scaleV : 0;
    strokeIndex = sample.strokeIndex;
  } else {
    // Keep lifted finger parked cleanly near start (before write) or end (after write)
    const anchor = phase === 'breath'
      ? strokes[0].points[0]
      : strokes[strokes.length - 1].points[strokes[strokes.length - 1].points.length - 1];
    const mapped = mapToBox(anchor[0], anchor[1], bounds, uvBox);
    fingerX = mapped.u;
    fingerY = mapped.v;
  }

  // ---- 3. Frost regrowth activity envelope (0..1) ----
  let regrowRate = 0;
  if (progress > LOOP_PHASES.regrowRampStart && progress < LOOP_PHASES.regrowSettle) {
    const rise = smoothstep(LOOP_PHASES.regrowRampStart, LOOP_PHASES.regrowPeak, progress);
    const settle = 1 - smoothstep(LOOP_PHASES.regrowPeak, LOOP_PHASES.regrowSettle, progress);
    regrowRate = rise * settle;
  }

  return {
    breath: {
      active: breathActive,
      x: breathX,
      y: breathY,
      level: breathLevel,
    },
    finger: {
      down: fingerDown,
      x: fingerX,
      y: fingerY,
      speed: fingerSpeed,
    },
    phase,
    loopTime,
    progress,
    regrowRate,
    strokeIndex,
  };
}

/**
 * Deterministic schedule of melt-water drip events triggered during the writing
 * and early regrowth phases of one loop period. Useful for synchronizing subtle
 * audio plips (`sfx.drip(size)`) and scripted visual drops.
 *
 * @returns {Array<{ t: number, x: number, y: number, size: number }>}
 */
export function getLoopDrips({
  T = LOOP_DEFAULTS.T,
  text = LOOP_DEFAULTS.text,
  layout = LOOP_DEFAULTS.layout,
  box = DEFAULT_SAFE_BOX,
  seed = 31415,
} = {}) {
  const period = Number.isFinite(T) && T > 0 ? T : LOOP_DEFAULTS.T;
  const uvBox = resolveBox(box);
  const writeStart = LOOP_PHASES.writeStart * period;
  const writeEnd = LOOP_PHASES.writeEnd * period;
  const writeDur = Math.max(writeEnd - writeStart, 1e-4);
  const { strokes, bounds } = getCachedStrokes(text, layout, writeDur);
  const r = mulberry32(seed);

  // 5-7 delicate drips released as water pools on the lower curves of strokes
  const count = 6;
  const drips = [];
  for (let i = 0; i < count; i++) {
    // Sample a point on the drawn strokes, then delay the drip release by 0.4..1.4 s
    const frac = (i + 0.35 + r() * 0.4) / count;
    const sampleT = frac * writeDur;
    const s = sampleAt(strokes, sampleT);
    const mapped = mapToBox(s.x, s.y, bounds, uvBox);
    const releaseDelay = (0.04 + r() * 0.10) * period;
    const t = Math.min(LOOP_PHASES.regrowPeak * period, writeStart + sampleT + releaseDelay);
    const size = 0.32 + r() * 0.58;
    drips.push({ t, x: mapped.u, y: mapped.v, size });
  }
  drips.sort((a, b) => a.t - b.t);
  return drips;
}
