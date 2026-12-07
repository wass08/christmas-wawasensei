// Festive village street garlands (catenary bulb strands across streets & plaza),
// wrought-iron street lanterns along main avenues, and lit small front-garden Christmas trees.
// All GPU-animated via uTime in TSL; minimal draw calls for >= 100 fps at 1080p.
import * as THREE from 'three/webgpu';
import {
  vec3, float, mix, sin, abs, fract, smoothstep, step, pow,
  attribute, positionWorld, normalWorld, mx_noise_float,
} from 'three/tsl';
import {
  MAT_TIMBER, MAT_SNOW, MAT_ACCENT, MAT_FESTIVE,
  makeBox, tagGeo, mergeTagged, buildFirGeometry,
} from './geometry.js';
import { createPineMaterial } from './pines.js';
import { rad as lrad, cyc as lcyc } from '../loopNodes.js';

const IRON = [0.05, 0.055, 0.068];
const SNOW = [0.76, 0.82, 0.91];
const WIRE_DARK = [0.03, 0.035, 0.045];
const GARLAND_GREEN = [0.03, 0.14, 0.06];
const BOW_RED = [0.74, 0.07, 0.06];

// Classic European Christmas-market bulb colours:
// mostly warm white / amber, with festive clusters of red, green, gold, and a little blue.
// Luminance-balanced so saturated colours sparkle clearly alongside warm white from the sky.
const COL_WARM_WHITE = [1.0, 0.80, 0.44];
const COL_WARM_AMBER = [1.0, 0.58, 0.18];
const COL_GOLD       = [1.14, 0.78, 0.22];
const COL_RED        = [1.38, 0.16, 0.09];
const COL_GREEN      = [0.15, 1.12, 0.32];
const COL_BLUE       = [0.30, 0.64, 1.38];

function pickStrandColor(idx, count, theme, r) {
  // Clustered festive look: warm white/amber backbone with intentional colour clusters
  const clusterIdx = Math.floor(idx / 2);
  if (theme === 'warm_gold') {
    if (idx % 5 === 2) return COL_GOLD;
    return idx % 2 === 0 ? COL_WARM_WHITE : COL_WARM_AMBER;
  }
  if (theme === 'warm_ruby') {
    // Mostly warm white/amber with ruby & gold accent pairs
    if (clusterIdx % 4 === 1) return COL_RED;
    if (clusterIdx % 4 === 3) return COL_GOLD;
    return idx % 2 === 0 ? COL_WARM_WHITE : COL_WARM_AMBER;
  }
  if (theme === 'classic_market') {
    // Warm white/amber base with clusters of red, green, gold
    const m = clusterIdx % 6;
    if (m === 1) return COL_RED;
    if (m === 3) return COL_GREEN;
    if (m === 5) return COL_GOLD;
    return idx % 2 === 0 ? COL_WARM_WHITE : COL_WARM_AMBER;
  }
  // 'festive_multi': warm white/amber + clusters of red, green, gold, and a little sapphire blue
  const m = clusterIdx % 8;
  if (m === 1) return COL_RED;
  if (m === 3) return COL_GREEN;
  if (m === 5) return COL_GOLD;
  if (m === 7 && r() < 0.75) return COL_BLUE;
  return idx % 2 === 0 ? COL_WARM_WHITE : COL_WARM_AMBER;
}

// Helper: sample catenary point between p0 and p1 with downward sag
function catenaryPt(p0, p1, u, sag) {
  const drop = 4 * u * (1 - u) * sag;
  return [
    p0[0] + (p1[0] - p0[0]) * u,
    p0[1] + (p1[1] - p0[1]) * u - drop,
    p0[2] + (p1[2] - p0[2]) * u,
  ];
}

// Build thin dark wire segment cylinder/box between two 3D points
function makeWireSeg(a, b, thickness = 0.032) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 0.01) return null;
  const g = new THREE.BoxGeometry(thickness, thickness, len + 0.02);
  const mx = (a[0] + b[0]) * 0.5;
  const my = (a[1] + b[1]) * 0.5;
  const mz = (a[2] + b[2]) * 0.5;
  const dir = new THREE.Vector3(dx, dy, dz).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
  const m = new THREE.Matrix4().compose(new THREE.Vector3(mx, my, mz), q, new THREE.Vector3(1, 1, 1));
  g.applyMatrix4(m);
  return tagGeo(g, WIRE_DARK, MAT_TIMBER);
}

// Build wrought-iron streetlamp post with curved lantern arm & warm lantern glass
function pushStreetLantern(structParts, glassParts, x, y, z, faceYaw, poleH = 3.55, hasGarlandHook = true) {
  // Fluted iron base & tapered shaft
  structParts.push(makeBox(0.24, 0.36, 0.24, x, y + 0.18, z, IRON, MAT_TIMBER, faceYaw));
  structParts.push(makeBox(0.11, poleH, 0.11, x, y + poleH * 0.5, z, IRON, MAT_TIMBER, faceYaw));

  // Decorative side bracket arm facing street (+local Z rotated by faceYaw)
  const fx = Math.sin(faceYaw), fz = Math.cos(faceYaw);
  const armLen = 0.58;
  const armY = y + poleH - 0.18;
  structParts.push(makeBox(0.07, 0.07, armLen, x + fx * armLen * 0.5, armY, z + fz * armLen * 0.5, IRON, MAT_TIMBER, faceYaw));
  // Diagonal wrought-iron scroll brace
  structParts.push(makeBox(0.05, 0.05, 0.45, x + fx * 0.22, armY - 0.16, z + fz * 0.22, IRON, MAT_TIMBER, faceYaw, 0.65, 0));

  // Lantern hanging beneath tip of arm
  const lx = x + fx * (armLen - 0.04);
  const lz = z + fz * (armLen - 0.04);
  const ly = armY - 0.24;

  // Peaked dark iron cap + tiny snow tuft
  const cap = new THREE.ConeGeometry(0.24, 0.20, 4);
  cap.rotateY(Math.PI / 4);
  cap.translate(lx, ly + 0.24, lz);
  structParts.push(tagGeo(cap, IRON, MAT_TIMBER));

  const capSnow = new THREE.ConeGeometry(0.22, 0.11, 4);
  capSnow.rotateY(Math.PI / 4);
  capSnow.translate(lx, ly + 0.30, lz);
  structParts.push(tagGeo(capSnow, SNOW, MAT_SNOW));

  // Base iron rim
  structParts.push(makeBox(0.22, 0.05, 0.22, lx, ly - 0.18, lz, IRON, MAT_TIMBER, faceYaw));

  // Glowing lantern glass core
  const lg = new THREE.BoxGeometry(0.20, 0.30, 0.20);
  lg.translate(lx, ly, lz);
  glassParts.push(tagGeo(lg, [1.0, 0.64, 0.24], MAT_ACCENT));

  // Optional taller garland mast finial above lantern arm
  const hookY = hasGarlandHook ? (y + poleH + 0.72) : (y + poleH);
  if (hasGarlandHook) {
    structParts.push(makeBox(0.075, 0.78, 0.075, x, y + poleH + 0.36, z, IRON, MAT_TIMBER, faceYaw));
    structParts.push(makeBox(0.16, 0.09, 0.16, x, hookY, z, IRON, MAT_TIMBER, faceYaw));
  }
  return [x, hookY, z];
}

export function buildGarlandsAndDecor({
  scene, uTime, moonDir, r, groundY, streets, houses, eaveAnchors, plazaPos, churchPos, occupied, free,
}) {
  const [px, pz] = plazaPos;
  const [cx, cz] = churchPos;

  const structParts = [];   // wires, streetlamp posts, garland bows/boughs
  const lanternGlass = [];  // streetlamp warm glass
  const bulbData = [];      // single unified instanced bulb batch!
  const lightSpills = [];   // subtle warm snow pools under street lanterns & garlands
  const strands = [];       // { p0, p1, sag, theme, isHero, hasGreenery }

  // Helper: test if a line segment in XZ passes too close to the big tree core or church body
  const clearsLandmarks = (a, b) => {
    const segDist = (tx, tz) => {
      const dx = b[0] - a[0], dz = b[2] - a[2];
      const l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((tx - a[0]) * dx + (tz - a[2]) * dz) / l2));
      return Math.hypot(a[0] + dx * t - tx, a[2] + dz * t - tz);
    };
    if (segDist(px, pz) < 4.9) return false;
    if (segDist(cx, cz) < 8.8) return false;
    return true;
  };

  // Helper: check if a ground point is clear of houses, plaza, church
  const isClearOfBuildings = (x, z, pad = 1.1) => {
    if (Math.hypot(x - px, z - pz) < 7.8) return false;
    if (Math.hypot(x - cx, z - cz) < 11.2) return false;
    for (const h of houses) {
      if (Math.hypot(x - h.x, z - h.z) < (h.w * 0.62 + pad)) return false;
    }
    return true;
  };

  // -------------------------------------------------------------------------
  // 1. Plaza festive market garlands (around the plaza lantern ring + surrounding houses)
  // -------------------------------------------------------------------------
  const RING_R = 6.2;
  const N_POSTS = 12;
  const plazaHooks = [];
  for (let i = 0; i < N_POSTS; i += 2) {
    const a = (i / N_POSTS) * Math.PI * 2;
    const lx = px + Math.cos(a) * RING_R;
    const lz = pz + Math.sin(a) * RING_R;
    // Anchor cleanly right beneath the wrought-iron lantern collar (below the glass & snow cap)
    const ly = groundY(lx, lz) - 0.15 + 2.52;
    plazaHooks.push([lx, ly, lz]);
  }
  // Connect the plaza lantern posts around the ring, keeping the front (+Z, i===1) entrance cleanly open!
  for (let i = 0; i < plazaHooks.length; i++) {
    if (i === 1) continue;
    const next = (i + 1) % plazaHooks.length;
    strands.push({
      p0: plazaHooks[i],
      p1: plazaHooks[next],
      sag: 0.58,
      theme: i % 2 === 0 ? 'classic_market' : 'warm_ruby',
      isHero: true,
      hasBow: true,
    });
  }

  // Shared deduplication so no pair of houses ever gets double-strung
  const usedHousePairs = new Set();
  const houseStrandCount = new Int32Array(eaveAnchors.length);
  const pairKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);

  // Helper: pick the best eave anchor pair between house index i and j (strictly attached to real eaves,
  // high enough above snow, and roughly level so garlands drape gracefully across streets, never steeply!)
  const bestHouseSpan = (i, j) => {
    let best = null, bestD = 1e9;
    for (const pa of eaveAnchors[i].pts) {
      if (pa[1] < groundY(pa[0], pa[2]) + 2.55) continue;
      for (const pb of eaveAnchors[j].pts) {
        if (pb[1] < groundY(pb[0], pb[2]) + 2.55) continue;
        if (Math.abs(pa[1] - pb[1]) > 2.1) continue;
        const d = Math.hypot(pa[0] - pb[0], pa[2] - pb[2]);
        if (d < bestD) { bestD = d; best = [pa, pb]; }
      }
    }
    return best ? { p0: best[0], p1: best[1], dist: bestD } : null;
  };

  // Compute safe catenary sag so lowest point clears pedestrians/snow cleanly without moving endpoints
  const safeSag = (p0, p1, desiredSag) => {
    const mx = (p0[0] + p1[0]) * 0.5, mz = (p0[2] + p1[2]) * 0.5;
    const midY = (p0[1] + p1[1]) * 0.5;
    const minClear = groundY(mx, mz) + 2.65;
    return Math.max(0.32, Math.min(desiredSag, midY - minClear));
  };

  // Outer plaza overhead market ring: connect surrounding houses around the square
  const plazaNeighborIndices = [];
  for (let i = 0; i < eaveAnchors.length; i++) {
    const d = Math.hypot(eaveAnchors[i].house.x - px, eaveAnchors[i].house.z - pz);
    if (d > 10.5 && d < 23.5) plazaNeighborIndices.push(i);
  }
  plazaNeighborIndices.sort((ia, ib) => {
    const ha = eaveAnchors[ia].house, hb = eaveAnchors[ib].house;
    return Math.atan2(ha.z - pz, ha.x - px) - Math.atan2(hb.z - pz, hb.x - px);
  });

  for (let k = 0; k < plazaNeighborIndices.length; k++) {
    const ia = plazaNeighborIndices[k];
    const ib = plazaNeighborIndices[(k + 1) % plazaNeighborIndices.length];
    const key = pairKey(ia, ib);
    if (usedHousePairs.has(key)) continue;
    const spanInfo = bestHouseSpan(ia, ib);
    if (!spanInfo || spanInfo.dist < 7.5 || spanInfo.dist > 22.5) continue;
    if (!clearsLandmarks(spanInfo.p0, spanInfo.p1)) continue;

    const theme = k % 3 === 0 ? 'festive_multi' : (k % 2 === 0 ? 'classic_market' : 'warm_ruby');
    strands.push({
      p0: spanInfo.p0,
      p1: spanInfo.p1,
      sag: safeSag(spanInfo.p0, spanInfo.p1, 0.70 + spanInfo.dist * 0.05),
      theme,
      isHero: true,
      hasBow: spanInfo.dist < 15,
    });
    usedHousePairs.add(key);
    houseStrandCount[ia]++;
    houseStrandCount[ib]++;
  }

  // -------------------------------------------------------------------------
  // 2. Wrought-iron street lanterns + cross-street catenary garlands along main streets
  // -------------------------------------------------------------------------
  // Place street lanterns cleanly along key visible streets:
  //   streets[4]: main north-south avenue approaching the plaza
  //   streets[0]: front east-west street (z ~ -22)
  //   streets[1]: mid east-west street (z ~ -42)
  //   streets[2]: upper east-west street (z ~ -66)
  const streetLanternSpecs = [
    { idx: 4, us: [0.06, 0.15, 0.24, 0.43, 0.56, 0.70, 0.84], sideOff: 2.35, zigZag: true },
    { idx: 0, us: [0.14, 0.27, 0.40, 0.66, 0.79, 0.90], sideOff: 2.35, zigZag: true },
    { idx: 1, us: [0.16, 0.29, 0.62, 0.75, 0.87], sideOff: 2.35, zigZag: true },
    { idx: 2, us: [0.22, 0.44, 0.64, 0.80], sideOff: 2.35, zigZag: true },
  ];

  const placedPoles = [];
  for (const spec of streetLanternSpecs) {
    const st = streets[spec.idx];
    if (!st) continue;
    let prevHook = null;
    spec.us.forEach((u, k) => {
      const [sx, sz] = st(u);
      const [sx2, sz2] = st(Math.min(1, u + 0.015));
      const tx = sx2 - sx, tz = sz2 - sz;
      const tLen = Math.hypot(tx, tz) || 1;
      const nx = -tz / tLen, nz = tx / tLen;
      const side = (spec.zigZag && k % 2 === 1) ? -1 : 1;

      const lx = sx + nx * side * spec.sideOff;
      const lz = sz + nz * side * spec.sideOff;
      if (Math.abs(lx) > 54 || lz > 4 || lz < -86) { prevHook = null; return; }
      if (!isClearOfBuildings(lx, lz, 1.0)) { prevHook = null; return; }
      if (placedPoles.some((p) => Math.hypot(p[0] - lx, p[2] - lz) < 5.5)) { prevHook = null; return; }

      const ly = groundY(lx, lz) - 0.12;
      const faceYaw = Math.atan2(-nx * side, -nz * side);
      const hook = pushStreetLantern(structParts, lanternGlass, lx, ly, lz, faceYaw, 3.55, true);
      placedPoles.push(hook);

      // Soft warm snow pool under every street lantern
      lightSpills.push({ x: lx, z: lz, radius: 4.8, intensity: 0.62, color: [1.0, 0.56, 0.20] });

      // String a zigzag festive garland across the street to the previous streetlamp pole!
      if (prevHook) {
        const span = Math.hypot(hook[0] - prevHook[0], hook[2] - prevHook[2]);
        if (span >= 6.0 && span <= 19.5 && clearsLandmarks(prevHook, hook)) {
          const themes = ['classic_market', 'warm_ruby', 'festive_multi', 'warm_gold'];
          const theme = themes[(spec.idx + k) % themes.length];
          strands.push({
            p0: prevHook,
            p1: hook,
            sag: safeSag(prevHook, hook, 0.65 + span * 0.05),
            theme,
            isHero: spec.idx === 4 || spec.idx === 0,
            hasBow: (spec.idx === 4 && k < 4),
          });
        }
      }
      prevHook = hook;
    });
  }

  // -------------------------------------------------------------------------
  // 3. House-to-house catenary garlands across streets throughout the village!
  // -------------------------------------------------------------------------
  // Sample points along streets to know if a segment actually crosses a street corridor
  const streetSamples = [];
  for (const st of streets) {
    for (let i = 0; i <= 24; i++) streetSamples.push(st(i / 24));
  }
  const nearStreet = (mx, mz) => streetSamples.some(([sx, sz]) => Math.hypot(mx - sx, mz - sz) < 5.2);

  const themesAll = ['warm_ruby', 'classic_market', 'festive_multi', 'warm_gold'];

  // Sort candidate house pairs by closeness to the plaza/foreground so hero views get rich garlands first
  const candidates = [];
  for (let i = 0; i < eaveAnchors.length; i++) {
    const ha = eaveAnchors[i].house;
    if (Math.abs(ha.x) > 52 || ha.z > 2 || ha.z < -84) continue;
    for (let j = i + 1; j < eaveAnchors.length; j++) {
      const hb = eaveAnchors[j].house;
      if (Math.abs(hb.x) > 52 || hb.z > 2 || hb.z < -84) continue;
      // Don't string garlands between two completely dark sleeping houses
      if (ha.isDarkHouse && hb.isDarkHouse) continue;
      const dist = Math.hypot(ha.x - hb.x, ha.z - hb.z);
      if (dist < 8.5 || dist > 21.5) continue;

      const mx = (ha.x + hb.x) * 0.5, mz = (ha.z + hb.z) * 0.5;
      if (!nearStreet(mx, mz)) continue;

      // Prefer pairs whose front faces roughly greet each other or look onto the same street
      const dx = (hb.x - ha.x) / dist, dz = (hb.z - ha.z) / dist;
      const fa = eaveAnchors[i].frontDir, fb = eaveAnchors[j].frontDir;
      const dotA = fa[0] * dx + fa[1] * dz;
      const dotB = -(fb[0] * dx + fb[1] * dz);
      if (dotA < -0.25 && dotB < -0.25) continue;

      const score = Math.hypot(mx - px, mz - pz) + r() * 8.0;
      candidates.push({ i, j, score });
    }
  }
  candidates.sort((a, b) => a.score - b.score);

  let houseGarlandsAdded = 0;
  for (const cand of candidates) {
    if (houseGarlandsAdded >= 28) break;
    const { i, j } = cand;
    if (houseStrandCount[i] >= 2 || houseStrandCount[j] >= 2) continue;
    const key = pairKey(i, j);
    if (usedHousePairs.has(key)) continue;

    // Pick closest pair of real eave anchors between house i and house j (never lifted into mid-air!)
    const spanInfo = bestHouseSpan(i, j);
    if (!spanInfo || spanInfo.dist < 6.5 || spanInfo.dist > 19.5) continue;
    if (!clearsLandmarks(spanInfo.p0, spanInfo.p1)) continue;

    // Ensure midpoint doesn't cut through a third house
    const mx = (spanInfo.p0[0] + spanInfo.p1[0]) * 0.5;
    const mz = (spanInfo.p0[2] + spanInfo.p1[2]) * 0.5;
    let blocked = false;
    for (let k = 0; k < eaveAnchors.length; k++) {
      if (k === i || k === j) continue;
      const hk = eaveAnchors[k].house;
      if (Math.hypot(mx - hk.x, mz - hk.z) < hk.w * 0.58) { blocked = true; break; }
    }
    if (blocked) continue;

    const theme = themesAll[Math.floor(r() * themesAll.length)];
    const sag = safeSag(spanInfo.p0, spanInfo.p1, 0.62 + spanInfo.dist * 0.05);

    strands.push({
      p0: spanInfo.p0,
      p1: spanInfo.p1,
      sag,
      theme,
      isHero: spanInfo.dist < 15 && Math.hypot(mx - px, mz - pz) < 30,
      hasBow: false,
    });
    usedHousePairs.add(key);
    houseStrandCount[i]++;
    houseStrandCount[j]++;
    houseGarlandsAdded++;

    // Subtle soft warm tint on the snow beneath street garlands
    lightSpills.push({ x: mx, z: mz, radius: 5.2, intensity: 0.26, color: [1.0, 0.54, 0.22] });
  }

  // -------------------------------------------------------------------------
  // 4. Materialize every catenary strand: sleek dark wire + optional crimson center bow + instanced bulbs
  // -------------------------------------------------------------------------
  strands.forEach((st, strandIdx) => {
    const { p0, p1, sag, theme, isHero, hasBow } = st;
    const span = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]);
    const wireSegs = Math.max(6, Math.min(12, Math.round(span * 0.75)));
    let prev = p0;
    for (let s = 1; s <= wireSegs; s++) {
      const u = s / wireSegs;
      const cur = catenaryPt(p0, p1, u, sag);
      const segGeo = makeWireSeg(prev, cur, isHero ? 0.032 : 0.025);
      if (segGeo) structParts.push(segGeo);
      prev = cur;
    }

    // Delicate crimson ribbon bow accent at the center of hero plaza/main-street swags
    if (hasBow) {
      const mid = catenaryPt(p0, p1, 0.5, sag);
      const bowYaw = Math.atan2(p1[0] - p0[0], p1[2] - p0[2]);
      structParts.push(makeBox(0.10, 0.12, 0.24, mid[0], mid[1] - 0.02, mid[2], BOW_RED, MAT_FESTIVE, bowYaw));
    }

    // Place bulbs evenly along the catenary curve (~0.72 m spacing)
    const bulbCount = Math.max(7, Math.min(24, Math.round(span / 0.72)));
    const strandId = (strandIdx + 1) * 0.137;
    for (let b = 1; b < bulbCount; b++) {
      const u = b / bulbCount;
      const pt = catenaryPt(p0, p1, u, sag);
      const col = pickStrandColor(b, bulbCount, theme, r);
      const size = (isHero ? 0.102 : 0.092) + r() * 0.016;
      bulbData.push({
        x: pt[0],
        y: pt[1] - 0.06, // hang slightly below wire
        z: pt[2],
        size,
        col,
        seed: r(),
        strandId,
        u,
        type: 0, // street/plaza garland bulb
      });
    }
  });

  // -------------------------------------------------------------------------
  // 5. Charming small lit Christmas trees in front gardens of selected active houses
  // -------------------------------------------------------------------------
  const gardenTrees = [];
  for (const ea of eaveAnchors) {
    if (gardenTrees.length >= 26) break;
    const h = ea.house;
    if (h.isDarkHouse) continue;
    if (Math.abs(h.x) > 52 || h.z > 2 || h.z < -78) continue;
    if (r() > (0.36 + h.plazaProx * 0.30)) continue;

    // Place in front yard offset slightly left or right of front door
    const [fx, fz] = ea.frontDir;
    const rx = -fz, rz = fx;
    const side = r() < 0.5 ? -1 : 1;
    const fwdDist = h.d * 0.55 + 1.05 + r() * 0.65;
    const sideOff = side * (1.3 + r() * 1.1);
    const gx = h.x + fx * fwdDist + rx * sideOff;
    const gz = h.z + fz * fwdDist + rz * sideOff;

    if (!isClearOfBuildings(gx, gz, 0.75)) continue;
    if (streetSamples.some(([sx, sz]) => Math.hypot(gx - sx, gz - sz) < 2.15)) continue;
    if (gardenTrees.some((gt) => Math.hypot(gt.x - gx, gt.z - gz) < 2.8)) continue;

    const scaleY = 1.05 + r() * 0.42; // unit fir height 2.08 -> ~2.2..3.0 m tall
    const scaleXZ = scaleY * 0.85;
    const gy = groundY(gx, gz) - 0.18;
    gardenTrees.push({ x: gx, y: gy, z: gz, scaleY, scaleXZ, yaw: r() * Math.PI * 2, tint: r(), snowLoad: 0.42, phase: r() });

    // Subtle warm glow pool beneath the front-yard tree
    lightSpills.push({ x: gx, z: gz, radius: 3.2, intensity: 0.36, color: [1.0, 0.58, 0.22] });
  }

  if (gardenTrees.length > 0) {
    const miniFirGeo = buildFirGeometry({
      tiers: 5,
      baseRadius: 0.70,
      height: 2.08,
      trunkHeight: 0.26,
      lobesBase: 6,
      droopStrength: 0.11,
      jagged: 0.14,
      seed: 417,
    });
    const N = gardenTrees.length;
    const aPine = new Float32Array(N * 3);
    gardenTrees.forEach((gt, i) => {
      aPine[i * 3] = gt.tint;
      aPine[i * 3 + 1] = gt.snowLoad;
      aPine[i * 3 + 2] = gt.phase;
    });
    miniFirGeo.setAttribute('aPine', new THREE.InstancedBufferAttribute(aPine, 3));
    const miniMat = createPineMaterial({ uTime, moonDir, enableSway: true, isHero: false });
    const miniMesh = new THREE.InstancedMesh(miniFirGeo, miniMat, N);

    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), Sc = new THREE.Vector3();
    const Y = new THREE.Vector3(0, 1, 0);
    const miniPal = [COL_WARM_WHITE, COL_RED, COL_GOLD, COL_GREEN, COL_WARM_AMBER, COL_BLUE];

    gardenTrees.forEach((gt, i) => {
      Q.setFromAxisAngle(Y, gt.yaw);
      M.compose(P.set(gt.x, gt.y, gt.z), Q, Sc.set(gt.scaleXZ, gt.scaleY, gt.scaleXZ));
      miniMesh.setMatrixAt(i, M);

      // Spiral 11 tiny festive bulbs + 1 golden crown bulb onto each front-yard tree
      const treeId = 50 + i * 0.27;
      for (let b = 0; b < 11; b++) {
        const u = (b + 0.5) / 11;
        const ang = u * Math.PI * 6.5 + gt.yaw;
        const rad = 0.72 * (1 - u * 0.84) * gt.scaleXZ;
        const by = (0.34 + u * 1.56) * gt.scaleY;
        const col = (b % 3 === 0) ? COL_WARM_WHITE : miniPal[(i + b) % miniPal.length];
        bulbData.push({
          x: gt.x + Math.cos(ang) * rad,
          y: gt.y + by,
          z: gt.z + Math.sin(ang) * rad,
          size: 0.072,
          col,
          seed: r(),
          strandId: treeId,
          u,
          type: 1, // garden tree bulb
        });
      }
      // Mini golden star/topper bulb
      bulbData.push({
        x: gt.x,
        y: gt.y + 2.09 * gt.scaleY,
        z: gt.z,
        size: 0.105,
        col: COL_GOLD,
        seed: r(),
        strandId: treeId,
        u: 1.0,
        type: 1,
      });
    });

    scene.add(miniMesh);
  }

  // -------------------------------------------------------------------------
  // 6. Commit merged structure, street lantern glass, and unified instanced bulbs
  // -------------------------------------------------------------------------
  if (structParts.length > 0) {
    const geo = mergeTagged(structParts);
    const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.86, metalness: 0.14 });
    const vCol = attribute('color', 'vec3');
    const aMat = attribute('aMat', 'float');
    const isSnow = smoothstep(1.5, 2.0, aMat).mul(smoothstep(2.5, 2.0, aMat));
    const isFestive = step(4.5, aMat);
    const up = smoothstep(0.1, 0.85, normalWorld.y);
    const n = mx_noise_float(positionWorld.mul(1.8)).mul(0.14).add(0.92);
    const snowCol = mix(vec3(0.42, 0.49, 0.63), vec3(0.66, 0.73, 0.85), up);
    mat.colorNode = mix(vCol.mul(n), snowCol, isSnow);
    mat.emissiveNode = vCol.mul(isFestive).mul(0.24);
    scene.add(new THREE.Mesh(geo, mat));
  }

  if (lanternGlass.length > 0) {
    const lGeo = mergeTagged(lanternGlass);
    const lMat = new THREE.MeshBasicNodeMaterial();
    const flick = sin(uTime.mul(lrad(2.3)).add(positionWorld.x.mul(1.3)).add(positionWorld.z.mul(0.9))).mul(0.06).add(0.95);
    lMat.colorNode = vec3(1.0, 0.60, 0.20).mul(flick).mul(2.85);
    scene.add(new THREE.Mesh(lGeo, lMat));
  }

  if (bulbData.length > 0) {
    const N = bulbData.length;
    const bGeo = new THREE.OctahedronGeometry(1.0, 0);
    const cols = new Float32Array(N * 3);
    const meta = new Float32Array(N * 4); // x=seed, y=strandId, z=u, w=type
    const bMat = new THREE.MeshBasicNodeMaterial();
    const bMesh = new THREE.InstancedMesh(bGeo, bMat, N);

    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), Sc = new THREE.Vector3();
    for (let i = 0; i < N; i++) {
      const b = bulbData[i];
      M.compose(P.set(b.x, b.y, b.z), Q.identity(), Sc.set(b.size, b.size, b.size));
      bMesh.setMatrixAt(i, M);
      cols.set(b.col, i * 3);
      meta[i * 4] = b.seed;
      meta[i * 4 + 1] = b.strandId;
      meta[i * 4 + 2] = b.u;
      meta[i * 4 + 3] = b.type;
    }
    bGeo.setAttribute('aCol', new THREE.InstancedBufferAttribute(cols, 3));
    bGeo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(meta, 4));

    const aMeta = attribute('aMeta', 'vec4');
    const sd = aMeta.x;
    const strandId = aMeta.y;
    const uAlong = aMeta.z;

    // Gentle organic twinkle on every bulb
    const twinkle = sin(uTime.mul(lrad(sd.mul(1.7).add(0.85))).add(sd.mul(62.8))).mul(0.22).add(0.84);
    const sparkle = pow(sin(uTime.mul(lrad(2.1)).add(sd.mul(93.7))).mul(0.5).add(0.5), 14.0).mul(0.65);

    // Occasional slow chase wave travelling along a strand (~every 11s per strand, staggered by strandId)
    const chaseCycle = fract(uTime.mul(lcyc(0.095)).add(strandId.mul(4.73)));
    // Wave travels across u in [0, 1] during the first 35% of the cycle, then rests calmly
    const wavePos = chaseCycle.mul(3.2).sub(0.25);
    const waveDist = abs(uAlong.sub(wavePos));
    const chaseWave = smoothstep(0.18, 0.0, waveDist).mul(step(chaseCycle, 0.45)).mul(0.95);

    // Rich saturated emissive: stays vivid ruby/emerald/sapphire/warm-gold under ACES & blooms softly
    bMat.colorNode = attribute('aCol', 'vec3').mul(twinkle.add(sparkle).add(chaseWave)).mul(2.35);
    scene.add(bMesh);
  }

  return {
    lightSpills,
    strandCount: strands.length,
    bulbCount: bulbData.length,
    gardenTreeCount: gardenTrees.length,
    lanternCount: placedPoles.length,
  };
}
