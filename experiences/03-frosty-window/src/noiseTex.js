// Deterministic precomputed procedural textures (zero per-frame 3D noise / Voronoi ALU cost).
// All randomness is strictly seeded (no Math.random()) for 100% reproducible renders & recordings.
import * as THREE from 'three/webgpu';

function hash2i(ix, iy, p, seed) {
  const x = ((ix % p) + p) % p;
  const y = ((iy % p) + p) % p;
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileValueNoise(u, v, period, seed) {
  const fx = u * period;
  const fy = v * period;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const n00 = hash2i(x0, y0, period, seed);
  const n10 = hash2i(x0 + 1, y0, period, seed);
  const n01 = hash2i(x0, y0 + 1, period, seed);
  const n11 = hash2i(x0 + 1, y0 + 1, period, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function fbm2(u, v, baseP, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = baseP;
  for (let o = 0; o < octaves; o++) {
    sum += tileValueNoise(u, v, p, seed + o * 37) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Tileable 256x256 RGBA smooth noise texture (4 independent periodic octaves: R=4, G=8, B=16, A=32).
 * Shared across glass.js, steam.js, bokeh.js, and cup materials to eliminate per-frame 3D Perlin ALU.
 */
export function createNoiseTile(size = 256, seed = 101) {
  const data = new Uint8Array(size * size * 4);
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) * inv;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) * inv;
      const idx = (y * size + x) * 4;
      data[idx] = Math.round(tileValueNoise(u, v, 4, seed) * 255);
      data[idx + 1] = Math.round(tileValueNoise(u, v, 8, seed + 17) * 255);
      data[idx + 2] = Math.round(tileValueNoise(u, v, 16, seed + 53) * 255);
      data[idx + 3] = Math.round(tileValueNoise(u, v, 32, seed + 97) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Tileable jittered Voronoi micro-crystal texture:
 *   R = f1 distance (0..1), G = cell id (0..1), B = facet tilt X (0..1), A = facet tilt Y (0..1).
 * Replaces the 9-cell per-pixel Voronoi loop in glass.js with a single hardware bilinear fetch.
 */
export function createHoarTile(size = 384, cells = 64, seed = 207) {
  const ptsX = new Float32Array(cells * cells);
  const ptsY = new Float32Array(cells * cells);
  const ptsId = new Float32Array(cells * cells);
  const ptsTX = new Float32Array(cells * cells);
  const ptsTY = new Float32Array(cells * cells);

  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const k = cy * cells + cx;
      const rx = hash2i(cx, cy, cells, seed);
      const ry = hash2i(cx, cy, cells, seed + 41);
      ptsX[k] = 0.10 + rx * 0.80;
      ptsY[k] = 0.10 + ry * 0.80;
      ptsId[k] = rx;
      const ang = rx * Math.PI * 2;
      const mag = 0.35 + rx * 0.65;
      ptsTX[k] = Math.cos(ang) * mag * 0.5 + 0.5;
      ptsTY[k] = Math.sin(ang) * mag * 0.5 + 0.5;
    }
  }

  const data = new Uint8Array(size * size * 4);
  const scale = cells / size;
  for (let y = 0; y < size; y++) {
    const py = (y + 0.5) * scale;
    const ipy = Math.floor(py);
    const fpy = py - ipy;
    for (let x = 0; x < size; x++) {
      const px = (x + 0.5) * scale;
      const ipx = Math.floor(px);
      const fpx = px - ipx;

      let bestD2 = 8.0;
      let bestK = 0;
      for (let j = -1; j <= 1; j++) {
        const ny = ((ipy + j) % cells + cells) % cells;
        const row = ny * cells;
        for (let i = -1; i <= 1; i++) {
          const nx = ((ipx + i) % cells + cells) % cells;
          const k = row + nx;
          const dx = i + ptsX[k] - fpx;
          const dy = j + ptsY[k] - fpy;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestK = k;
          }
        }
      }

      const idx = (y * size + x) * 4;
      data[idx] = Math.min(255, Math.round(Math.sqrt(bestD2) * 255));
      data[idx + 1] = Math.round(ptsId[bestK] * 255);
      data[idx + 2] = Math.round(ptsTX[bestK] * 255);
      data[idx + 3] = Math.round(ptsTY[bestK] * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Pane-aligned photographic frost veil variation map (non-repeating across the entire window):
 *   R = macro veil thickness variation (soft organic frost patches, thinner luminous pockets,
 *       and subtle days-old curved hand/cloth wipe smears)
 *   G = mid-scale wispy condensation veins & subtle wipe-arc streaks
 *   B = grain roughness mask (smooth silky condensation in thin/wiped zones vs granular frost patches)
 *   A = cold-edge rime & fern proximity organic modulation noise
 */
export function createVeilMap(w = 384, h = 224, seed = 313) {
  const data = new Uint8Array(w * h * 4);
  const invW = 1 / w;
  const invH = 1 / h;

  // 3 subtle, curved "days-old wipe smears" (arc center, radius, angular span, width, strength)
  // Positioned organically across the main pane (x in 0..0.64) and slight trace on right pane
  const smears = [
    // Broad sweeping diagonal-arc cloth wipe across upper-middle pane
    { cx: 0.44, cy: 0.14, r: 0.43, a0: 1.05, a1: 2.08, halfW: 0.088, strength: 0.34, streakFreq: 72 },
    // Secondary softer palm/sleeve arc slightly lower-left of center
    { cx: 0.10, cy: 0.20, r: 0.34, a0: 0.32, a1: 1.24, halfW: 0.072, strength: 0.26, streakFreq: 95 },
    // Subtle fainter diagonal smear across mid-right toward muntin
    { cx: 0.62, cy: 0.72, r: 0.32, a0: 3.45, a1: 4.35, halfW: 0.065, strength: 0.22, streakFreq: 84 },
  ];

  // Soft thinner luminous zones where warm street bokeh glows through more clearly
  const thinZones = [
    { x: 0.31, y: 0.54, rx: 0.17, ry: 0.15, depth: 0.30 },
    { x: 0.48, y: 0.42, rx: 0.14, ry: 0.16, depth: 0.26 },
    { x: 0.22, y: 0.68, rx: 0.13, ry: 0.12, depth: 0.20 },
    { x: 0.84, y: 0.56, rx: 0.12, ry: 0.16, depth: 0.24 },
  ];

  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) * invH;
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) * invW;

      // Gentle domain warp so clouds never align to axes
      const wx = (fbm2(u, v, 3, 2, seed) - 0.5) * 0.12;
      const wy = (fbm2(u, v, 3, 2, seed + 19) - 0.5) * 0.12;
      const wu = u + wx;
      const wv = v + wy;

      // Macro organic frost thickness patches (10–25 cm scale)
      const macroCloud = fbm2(wu, wv, 3, 4, seed + 41);
      const midPatch = fbm2(wu, wv, 7, 3, seed + 89);

      // Subtle days-old wipe smears: slightly thinner veil + delicate arc-aligned micro-streaks
      let smearThin = 0;
      let smearStreak = 0;
      for (let s = 0; s < smears.length; s++) {
        const sm = smears[s];
        const dx = (u - sm.cx) * 1.45; // account for ~1.71 pane aspect so arcs stay gently curved
        const dy = v - sm.cy;
        const dist = Math.hypot(dx, dy);
        let ang = Math.atan2(dy, dx);
        if (ang < 0) ang += Math.PI * 2;
        const inAng = smoothstep(sm.a0 - 0.18, sm.a0 + 0.14, ang)
          * smoothstep(sm.a1 + 0.18, sm.a1 - 0.14, ang);
        const radOff = dist - sm.r;
        const inRad = Math.exp(-(radOff * radOff) / (2 * sm.halfW * sm.halfW));
        const mask = inAng * inRad;
        // Faint streaky cloth lines running along the curved wipe direction
        const sLine = Math.sin(radOff * sm.streakFreq + tileValueNoise(u, v, 10, seed + s * 23) * 2.8) * 0.5 + 0.5;
        smearThin = Math.max(smearThin, mask * sm.strength * (0.72 + 0.28 * sLine));
        smearStreak = Math.max(smearStreak, mask * sLine * 0.65);
      }

      // Soft thinner glowing pockets in the middle of the glass
      let thinPocket = 0;
      for (let k = 0; k < thinZones.length; k++) {
        const tz = thinZones[k];
        const dx = (u - tz.x) / tz.rx;
        const dy = (v - tz.y) / tz.ry;
        const g = Math.exp(-(dx * dx + dy * dy));
        thinPocket = Math.max(thinPocket, g * tz.depth);
      }

      // R: overall macro veil thickness modulation (0.18..1.0)
      const thickMod = Math.max(
        0.14,
        Math.min(1.0, 0.34 + macroCloud * 0.52 + (midPatch - 0.5) * 0.24 - smearThin - thinPocket),
      );

      // G: wispy condensation veins & gentle wipe-arc streaks
      const ridgeA = 1.0 - Math.min(1.0, Math.abs(fbm2(wu, wv, 6, 3, seed + 131) - 0.5) * 3.8);
      const ridgeB = 1.0 - Math.min(1.0, Math.abs(fbm2(u, v, 14, 2, seed + 173) - 0.5) * 3.4);
      const wispy = Math.max(0, Math.min(1, ridgeA * 0.52 + ridgeB * 0.30 + smearStreak * 0.35));

      // B: grain roughness mask — silky smooth in thinner/wiped zones, crisp granular in thicker frost drifts!
      const grainPatch = fbm2(wu, wv, 5, 3, seed + 211);
      const roughRaw = smoothstep(0.24, 0.78, thickMod * 0.62 + grainPatch * 0.52)
        * (1.0 - smearThin * 1.45);
      const grainRough = Math.max(0.08, Math.min(1.0, roughRaw));

      // A: rime / edge frost / smudge organic noise
      const rimeN = fbm2(u, v, 5, 3, seed + 263);

      const idx = (y * w + x) * 4;
      data[idx] = Math.round(thickMod * 255);
      data[idx + 1] = Math.round(wispy * 255);
      data[idx + 2] = Math.round(grainRough * 255);
      data[idx + 3] = Math.round(rimeN * 255);
    }
  }

  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

let cachedBundle = null;

/** Shared singleton procedural texture bundle (deterministic, created once in ~12ms). */
export function getSharedNoiseTextures() {
  if (!cachedBundle) {
    cachedBundle = {
      noiseTile: createNoiseTile(256, 101),
      hoarTile: createHoarTile(384, 64, 207),
      veilMap: createVeilMap(384, 224, 313),
    };
  }
  return cachedBundle;
}
