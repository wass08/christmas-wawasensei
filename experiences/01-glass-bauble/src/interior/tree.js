import * as THREE from 'three/webgpu';
import {
  vec2, vec3, float, mix, smoothstep as tslSmoothstep, hash,
  positionLocal, normalLocal, uv, sin, cos, atan, instanceIndex,
  mx_noise_float, instancedBufferAttribute, uniform, fract, abs, pow, max, clamp,
  length, normalize, exp
} from 'three/tsl';

/** Shake energy (0..~4) — makes the fairy lights flash/flicker when the globe is shaken. */
export const uLightShake = uniform(0);
/** Shared animation clock (seconds) set by interior.update so lights, foliage bounce, and point lights stay phase-locked. */
import { rad, cyc as cyc_, radNode, drift, LIGHT_HOLD, LIGHT_CYCLE_RATE } from '../loop.js';
export const uLightTime = uniform(0);
/** Damped 2D inertial bend at tree tip (x, z in ornament-local metres), driven by accLocal spring. */
export const uTreeBend = uniform(new THREE.Vector2(0, 0));
import {
  mulberry32, safeMerge, buildTaperedBranchGeo, createRibbonBowGeometry
} from './utils.js';

/**
 * Create a realistic 3D bottle-brush fir sprig geometry.
 * Runs along +Z from 0..1 with 18 angled, slightly curved tapered diamond needle blades
 * fanning in 3D so light catches pine needles naturally from any angle.
 * 40 triangles per sprig -> ~4500 sprigs = ~180k tris in 1 draw call.
 */
function createFirSprigGeometry() {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  let vOffset = 0;

  const addNeedle = (zBase, yaw, pitch, len, halfW, roll) => {
    // Local blade: base (0,0,0), left mid (-halfW, lift, len*0.42), right mid (+halfW, lift, len*0.42), tip (0, droop, len)
    const dir = new THREE.Vector3(0, 0, 1);
    const e = new THREE.Euler(pitch, yaw, roll, 'YXZ');
    const q = new THREE.Quaternion().setFromEuler(e);

    const pts = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(-halfW, halfW * 0.35, len * 0.42),
      new THREE.Vector3(halfW, halfW * 0.35, len * 0.42),
      new THREE.Vector3(0, -len * 0.04, len)
    ];

    // Slightly upward-outward biased normal for soft lush foliage lighting
    const nBase = new THREE.Vector3(0, 0.85, 0.35).normalize().applyQuaternion(q);
    dir.applyQuaternion(q);

    for (let i = 0; i < 4; i++) {
      pts[i].applyQuaternion(q);
      pts[i].z += zBase;
      positions.push(pts[i].x, pts[i].y, pts[i].z);
      // Tip normal leans slightly along needle direction for sheen highlight
      const n = i === 3 ? nBase.clone().lerp(dir, 0.4).normalize() : nBase;
      normals.push(n.x, n.y, n.z);
    }
    uvs.push(0.5, 0.0, 0.0, 0.45, 1.0, 0.45, 0.5, 1.0);
    indices.push(vOffset + 0, vOffset + 1, vOffset + 3);
    indices.push(vOffset + 0, vOffset + 3, vOffset + 2);
    vOffset += 4;
  };

  // 9 staggered herringbone pairs + 2 apical tip needles = 20 needles (40 tris)
  const rng = mulberry32(411);
  const pairs = 9;
  for (let i = 0; i < pairs; i++) {
    const t = i / (pairs - 1);
    const zBase = 0.04 + t * 0.82;
    const taper = 1.0 - 0.36 * t;
    const len = (0.34 + (rng() - 0.5) * 0.05) * taper;
    const hw = 0.056 * taper;

    // Alternating upper/side splay like real Fraser fir shoots
    for (const side of [-1, 1]) {
      const yaw = side * (0.68 + (rng() - 0.5) * 0.22);
      const pitch = -0.28 + (i % 2 === 0 ? -0.18 : 0.14) + (rng() - 0.5) * 0.14;
      const roll = side * (0.38 + (rng() - 0.5) * 0.25);
      addNeedle(zBase + (side > 0 ? 0.025 : 0), yaw, pitch, len, hw, roll);
    }
  }
  // Crown tip pair pointing forward
  addNeedle(0.86, 0.22, -0.18, 0.24, 0.042, 0.2);
  addNeedle(0.86, -0.22, 0.10, 0.24, 0.042, -0.2);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Create a 3D faceted heirloom Bethlehem / Moravian star (two intersecting faceted
 * 5-point stars at 90° + 8 diagonal 3D filigree rays + central faceted jewel + coiled mount)
 * so the topper reads with an iconic crisp silhouette from every azimuth angle.
 */
function createHeirloomStarGeometry() {
  const parts = [];

  // Helper to build one faceted 5-point star pyramid pair in the XY plane
  const makeStarPlane = (outerR, innerR, thick) => {
    const pos = [];
    const uvs = [];
    const ring = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const a = Math.PI / 2 + (i * Math.PI) / 5;
      ring.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    for (const zSign of [1, -1]) {
      const apex = [0, 0, zSign * thick];
      for (let i = 0; i < 10; i++) {
        const p0 = ring[i];
        const p1 = ring[(i + 1) % 10];
        if (zSign > 0) {
          pos.push(apex[0], apex[1], apex[2], p0[0], p0[1], 0, p1[0], p1[1], 0);
        } else {
          pos.push(apex[0], apex[1], apex[2], p1[0], p1[1], 0, p0[0], p0[1], 0);
        }
        uvs.push(0.5, 0.5, i / 10, 0, (i + 1) / 10, 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.computeVertexNormals();
    return g;
  };

  // Two intersecting 3D 5-point stars at 0° and 90° around Y (sharing the vertical apex)
  const starA = makeStarPlane(0.058, 0.023, 0.017);
  parts.push(starA);

  const starB = makeStarPlane(0.055, 0.022, 0.016);
  starB.rotateY(Math.PI / 2);
  parts.push(starB);

  // Faceted octahedral core jewel anchoring the intersection
  const core = new THREE.OctahedronGeometry(0.022, 0);
  parts.push(core);

  // 8 diagonal 3D Moravian filigree rays radiating into the octants between main arms
  const diagDirs = [
    [1, 1, 1], [-1, 1, 1], [1, 1, -1], [-1, 1, -1],
    [1, -1, 1], [-1, -1, 1], [1, -1, -1], [-1, -1, -1]
  ];
  const yAxis = new THREE.Vector3(0, 1, 0);
  const dVec = new THREE.Vector3();
  const dQuat = new THREE.Quaternion();
  for (const [dx, dy, dz] of diagDirs) {
    dVec.set(dx, dy * 0.85, dz).normalize();
    dQuat.setFromUnitVectors(yAxis, dVec);
    const ray = new THREE.ConeGeometry(0.0062, 0.044, 4);
    ray.translate(0, 0.022, 0);
    ray.applyQuaternion(dQuat);
    parts.push(ray);
  }

  // Coiled spring topper mount below the star
  const coilPts = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const a = t * Math.PI * 2 * 3.0;
    const r = 0.0085 + t * 0.005;
    coilPts.push(new THREE.Vector3(Math.cos(a) * r, -0.036 - t * 0.034, Math.sin(a) * r));
  }
  const coil = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(coilPts), 36, 0.0022, 6, false);
  parts.push(coil);

  const merged = safeMerge(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

/**
 * Create a tiny ribbed gold ornament cap + wire hanging eyelet (for tree & snow baubles).
 */
export function createBaubleCapGeometry() {
  const parts = [];
  const cap = new THREE.CylinderGeometry(0.24, 0.30, 0.24, 10);
  cap.translate(0, 1.02, 0);
  parts.push(cap);

  const rim = new THREE.TorusGeometry(0.27, 0.045, 6, 12);
  rim.rotateX(Math.PI / 2);
  rim.translate(0, 0.93, 0);
  parts.push(rim);

  const loop = new THREE.TorusGeometry(0.14, 0.032, 6, 12);
  loop.translate(0, 1.24, 0);
  parts.push(loop);

  const merged = safeMerge(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

/**
 * Build the hero procedural branched fir tree, optional baby saplings (sharing the
 * instanced fir foliage mesh for 0 extra draw calls), draped fairy-light wire + bulbs,
 * beaded gold garland, capped glossy ornaments, velvet bows, and heirloom star.
 */
export function buildFirTree({
  baseY = -0.45,
  treeHeight = 0.84,
  baseRadius = 0.355,
  saplings = [] // [{ x, y, z, height, radius, seed }]
} = {}) {
  const group = new THREE.Group();
  const rng = mulberry32(2026);

  const barkGeos = [];
  const sprigTransforms = []; // { pos, quat, scale, color: [r,g,b], snow: 0..1 }

  const _up = new THREE.Vector3(0, 1, 0);
  const _fwd = new THREE.Vector3(0, 0, 1);
  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _qExtra = new THREE.Quaternion();
  const _v = new THREE.Vector3();
  const _dir = new THREE.Vector3();
  const _side = new THREE.Vector3();

  // Helper to push a fir sprig aligned to `dir` with organic roll & scale
  function addSprig(pos, dir, lengthScale, widthScale, rNorm, hNorm, snowBias, localRng) {
    _dir.copy(dir).normalize();
    _q.setFromUnitVectors(_fwd, _dir);
    // Keep sprig mostly horizontal-flattened around its shoot axis with slight natural twist
    const roll = (localRng() - 0.5) * 0.7;
    _qExtra.setFromAxisAngle(_fwd, roll);
    _q.multiply(_qExtra);

    // Deep spruce color gradient: darker & warmer-deep inside near trunk -> richer vibrant fir-emerald outside
    const ao = 0.30 + 0.70 * Math.pow(rNorm, 0.65);
    const heightLight = 0.82 + 0.28 * hNorm;
    const varTone = (localRng() - 0.5) * 0.14;
    const blueShift = (localRng() - 0.5) * 0.08;

    // Linear-space rich pine/spruce greens (dark moody pine, never neon/plastic)
    const cr = Math.max(0.004, (0.015 + varTone * 0.02) * ao * heightLight);
    const cg = Math.max(0.016, (0.095 + varTone * 0.05) * ao * heightLight);
    const cb = Math.max(0.008, (0.036 + blueShift * 0.03) * ao * heightLight);

    // Outer & upper tips catch snow flocking; deep interior stays dark green
    const snowExp = Math.max(0, Math.min(1, (rNorm * 0.9 + hNorm * 0.35 - 0.25) * snowBias));

    sprigTransforms.push({
      pos: pos.clone(),
      quat: _q.clone(),
      scale: new THREE.Vector3(widthScale, widthScale * 0.9, lengthScale),
      color: [cr, cg, cb],
      snow: snowExp
    });
  }

  // --- 1. Main Tree Trunk ---------------------------------------------------
  const trunkPts = [
    new THREE.Vector3(0, baseY - 0.03, 0),
    new THREE.Vector3(0.005, baseY + treeHeight * 0.30, -0.004),
    new THREE.Vector3(-0.004, baseY + treeHeight * 0.65, 0.004),
    new THREE.Vector3(0, baseY + treeHeight * 0.96, 0)
  ];
  const trunkCurve = new THREE.CatmullRomCurve3(trunkPts);
  barkGeos.push(
    buildTaperedBranchGeo(
      trunkCurve,
      14,
      10,
      (u) => {
        const rootFlare = u < 0.12 ? (1 - u / 0.12) * 0.014 : 0;
        return 0.030 * (1 - u * 0.84) + rootFlare;
      },
      true
    )
  );

  // --- 2. Procedural Whorled Branches + Secondary Twigs + Sprigs ------------
  // Track outer branch tips per tier for natural ornament / fairy light / bow placement
  const branchTips = []; // { pos, dir, tierFrac, angle, radius }
  const outerProfileAt = (hFrac) => {
    // Classic conifer silhouette with slight full-skirt bottom flare and crisp pointed crown
    const cone = Math.pow(Math.max(0, 1 - hFrac), 0.92);
    const skirt = 1.0 + 0.08 * Math.sin(hFrac * Math.PI * 1.1);
    return baseRadius * cone * skirt;
  };

  const whorls = 16;
  const foliageStart = baseY + 0.080;
  const foliageSpan = treeHeight - 0.090;

  for (let w = 0; w < whorls; w++) {
    const wf = w / (whorls - 1); // 0 bottom -> 1 near apex
    const yBase = foliageStart + wf * foliageSpan;
    const tierR = outerProfileAt(wf);
    const branchCount = Math.max(4, Math.round(9.5 - wf * 5.2));
    const goldenOffset = w * 2.39996 + (rng() - 0.5) * 0.25;

    for (let b = 0; b < branchCount; b++) {
      const angle = goldenOffset + (b / branchCount) * Math.PI * 2 + (rng() - 0.5) * (0.42 / branchCount * 4);
      const lenJitter = 0.86 + rng() * 0.26;
      const bLen = Math.max(0.032, tierR * lenJitter);
      const yOff = (rng() - 0.5) * (foliageSpan / whorls) * 0.55;
      const y0 = yBase + yOff;

      // Trunk attachment point
      const tParam = Math.max(0, Math.min(1, (y0 - baseY) / treeHeight));
      const p0 = trunkCurve.getPointAt(tParam);
      p0.y = y0;

      // Branch sweep: lower branches droop gently under snow then swoop slightly upward at tips;
      // upper branches angle more upward toward the crown
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const droopMid = -0.055 * (1 - wf * 1.15) * (bLen / baseRadius);
      const tipLift = (0.012 + wf * 0.045) * (bLen / Math.max(0.08, tierR));

      const p1 = new THREE.Vector3(
        p0.x + cosA * bLen * 0.42,
        p0.y + droopMid * 0.85,
        p0.z + sinA * bLen * 0.42
      );
      const p2 = new THREE.Vector3(
        p0.x + cosA * bLen * 0.78,
        p0.y + droopMid * 1.05 + tipLift * 0.35,
        p0.z + sinA * bLen * 0.78
      );
      const p3 = new THREE.Vector3(
        p0.x + cosA * bLen,
        p0.y + droopMid * 0.65 + tipLift,
        p0.z + sinA * bLen
      );

      const bCurve = new THREE.CatmullRomCurve3([p0, p1, p2, p3]);
      const baseThick = 0.0085 * (1 - wf * 0.65) + 0.0022;
      barkGeos.push(
        buildTaperedBranchGeo(bCurve, 6, 5, (u) => baseThick * (1 - u * 0.78), true)
      );

      // Save tip metadata for ornaments/bows/lights
      branchTips.push({
        pos: p3.clone(),
        midPos: p2.clone(),
        dir: new THREE.Vector3(cosA, 0.15, sinA).normalize(),
        tierFrac: wf,
        angle,
        radius: Math.hypot(p3.x, p3.z)
      });

      // Populate primary branch with dense layered needle sprigs
      const sprigSteps = Math.max(3, Math.round(4 + bLen * 28));
      for (let s = 1; s <= sprigSteps; s++) {
        const u = s / sprigSteps;
        const pt = bCurve.getPointAt(u);
        const tang = bCurve.getTangentAt(u);
        _side.set(-sinA, 0, cosA);

        const sprigLen = (0.044 + 0.032 * (1 - wf * 0.45)) * (0.72 + 0.40 * (1 - u * 0.35));
        const sprigW = sprigLen * 0.95;
        const rNorm = Math.min(1, Math.hypot(pt.x, pt.z) / Math.max(0.05, tierR));

        // Left & right fanning shoots off the main bough (creates realistic flat-tiered fir bough pads!)
        for (const side of [-1, 1]) {
          _v.copy(tang)
            .addScaledVector(_side, side * (0.62 + (rng() - 0.5) * 0.25))
            .addScaledVector(_up, (rng() - 0.35) * 0.32)
            .normalize();
          addSprig(pt, _v, sprigLen, sprigW, rNorm, wf, 1.05, rng);
        }

        // Upper ridge sprig along the branch back to make each bough full & plush
        if (s % 2 === 0 || s === sprigSteps) {
          _v.copy(tang)
            .addScaledVector(_up, 0.25 + (rng() - 0.5) * 0.18)
            .addScaledVector(_side, (rng() - 0.5) * 0.28)
            .normalize();
          addSprig(pt, _v, sprigLen * 0.92, sprigW * 0.92, rNorm, wf, 1.25, rng);
        }
      }

      // Secondary lateral sub-branches (on lower & middle boughs for authentic branching depth)
      if (bLen > 0.11) {
        const subCount = bLen > 0.23 ? 4 : 2;
        for (let sb = 0; sb < subCount; sb++) {
          const uAttach = 0.30 + (sb / subCount) * 0.46;
          const side = sb % 2 === 0 ? 1 : -1;
          const sp0 = bCurve.getPointAt(uAttach);
          const subAngle = angle + side * (0.58 + rng() * 0.24);
          const subLen = bLen * (0.44 - uAttach * 0.22) * (0.85 + rng() * 0.28);
          const spMid = new THREE.Vector3(
            sp0.x + Math.cos(subAngle) * subLen * 0.55,
            sp0.y - 0.012 * (1 - wf),
            sp0.z + Math.sin(subAngle) * subLen * 0.55
          );
          const spEnd = new THREE.Vector3(
            sp0.x + Math.cos(subAngle) * subLen,
            sp0.y + 0.006,
            sp0.z + Math.sin(subAngle) * subLen
          );
          const sCurve = new THREE.CatmullRomCurve3([sp0, spMid, spEnd]);

          // Include woody twig for larger sub-branches
          if (subLen > 0.065) {
            barkGeos.push(buildTaperedBranchGeo(sCurve, 3, 4, (u) => baseThick * 0.55 * (1 - u * 0.7), true));
          }

          const subSprigs = Math.max(2, Math.round(subLen * 36));
          const subSideVec = new THREE.Vector3(-Math.sin(subAngle), 0, Math.cos(subAngle));
          for (let k = 1; k <= subSprigs; k++) {
            const su = k / subSprigs;
            const spt = sCurve.getPointAt(su);
            const stang = sCurve.getTangentAt(su);
            const rNorm = Math.min(1, Math.hypot(spt.x, spt.z) / Math.max(0.06, tierR));
            const sLen = (0.038 + 0.022 * (1 - wf * 0.4)) * (0.8 + 0.3 * (1 - su * 0.3));
            for (const ss of [-1, 1]) {
              _v.copy(stang)
                .addScaledVector(subSideVec, ss * 0.55)
                .addScaledVector(_up, (rng() - 0.3) * 0.25)
                .normalize();
              addSprig(spt, _v, sLen, sLen * 0.92, rNorm, wf, 1.15, rng);
            }
          }
        }
      }
    }
  }

  // Dense inner filler sprigs + crisp bristling apical leader tip
  for (let i = 0; i < 64; i++) {
    const tf = 0.72 + (i / 63) * 0.28;
    const y = foliageStart + tf * foliageSpan;
    const a = i * 2.39996;
    const r = Math.max(0.004, outerProfileAt(tf) * 0.42);
    const pt = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
    const spread = Math.max(0.15, 1 - (tf - 0.72) * 3.0);
    _v.set(Math.cos(a) * spread, 0.55 + (tf - 0.72) * 2.4, Math.sin(a) * spread).normalize();
    const sLen = 0.048 * (1 - (tf - 0.72) * 1.9);
    addSprig(pt, _v, Math.max(0.022, sLen), Math.max(0.020, sLen * 0.92), 0.92, tf, 1.35, rng);
  }

  // --- 2b. Optional Miniature Snowy Pine Saplings (lush bushy evergreens!) ---
  for (const sap of saplings) {
    const srng = mulberry32(sap.seed || 77);
    const sBase = new THREE.Vector3(sap.x, sap.y - 0.012, sap.z);
    const sH = sap.height || 0.20;
    const sR = sap.radius || 0.072;

    const sTrunk = new THREE.CatmullRomCurve3([
      sBase,
      new THREE.Vector3(sap.x + (srng() - 0.5) * 0.006, sap.y + sH * 0.5, sap.z + (srng() - 0.5) * 0.006),
      new THREE.Vector3(sap.x, sap.y + sH * 0.92, sap.z)
    ]);
    barkGeos.push(buildTaperedBranchGeo(sTrunk, 5, 5, (u) => 0.0065 * (1 - u * 0.78), true));

    const sWhorls = 10;
    for (let w = 0; w < sWhorls; w++) {
      const wf = w / (sWhorls - 1);
      const wy = sap.y + 0.018 + wf * (sH - 0.026);
      const wr = sR * Math.pow(1 - wf, 0.85);
      const nB = Math.max(4, Math.round(7.5 - wf * 3.2));
      for (let b = 0; b < nB; b++) {
        const a = w * 2.39996 + (b / nB) * Math.PI * 2 + (srng() - 0.5) * 0.35;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        const bl = Math.max(0.016, wr * (0.85 + srng() * 0.3));
        const steps = Math.max(2, Math.round(bl * 42));
        _side.set(-sinA, 0, cosA);

        for (let k = 1; k <= steps; k++) {
          const u = k / steps;
          const pt = new THREE.Vector3(
            sap.x + cosA * bl * u,
            wy - 0.010 * u * (1 - wf),
            sap.z + sinA * bl * u
          );
          const len = (0.032 + 0.016 * (1 - wf)) * (0.85 + 0.3 * srng());
          // Left & right fanning side shoots + upper shoot for dense lush boughs!
          for (const side of [-1, 1]) {
            _v.set(cosA, -0.08 + wf * 0.48, sinA)
              .addScaledVector(_side, side * 0.58)
              .normalize();
            addSprig(pt, _v, len, len * 0.96, 0.35 + 0.65 * u, wf, 1.45, srng);
          }
          if (k === steps) {
            _v.set(cosA, 0.25 + wf * 0.45, sinA).normalize();
            addSprig(pt, _v, len * 0.9, len * 0.9, 1.0, wf, 1.65, srng);
          }
        }
      }
    }
    // Lush apical crown tuft on sapling
    for (let k = 0; k < 5; k++) {
      const a = k * 1.256;
      _v.set(Math.cos(a) * 0.35, 0.92, Math.sin(a) * 0.35).normalize();
      addSprig(new THREE.Vector3(sap.x, sap.y + sH - 0.022, sap.z), _v, 0.030, 0.026, 1.0, 1.0, 1.6, srng);
    }
  }

  // --- Shared TSL inertial tree-bend helper (base fixed, tip moves most) ----
  const bendOffsetAt = (p) => {
    const hNorm = clamp(p.y.sub(float(baseY)).div(float(treeHeight)), 0.0, 1.15);
    const w = pow(hNorm, float(1.85));
    const dx = uTreeBend.x.mul(w);
    const dz = uTreeBend.y.mul(w);
    // Tiny arc-length droop so bent tree doesn't stretch vertically
    const dy = uTreeBend.x.mul(uTreeBend.x).add(uTreeBend.y.mul(uTreeBend.y)).mul(w).mul(-0.45);
    return vec3(dx, dy, dz);
  };
  const applyTreeBend = (mat) => {
    const p = positionLocal;
    mat.positionNode = p.add(bendOffsetAt(p));
  };

  // --- Shared TSL light-show program weights (7 s per program, 28 s cycle) --
  const T = uLightTime;
  const cyc = (LIGHT_HOLD === null ? fract(T.mul(LIGHT_CYCLE_RATE)).mul(4.0) : float(LIGHT_HOLD));
  const wOf = (k) => {
    const d = abs(fract(cyc.sub(k + 0.5).add(2.0).div(4.0)).mul(4.0).sub(2.0));
    return tslSmoothstep(float(0.62), float(0.38), d);
  };
  const wA = wOf(0), wB = wOf(1), wC = wOf(2), wD = wOf(3);
  const wSum = wA.add(wB).add(wC).add(wD).max(0.001);
  const shk = clamp(uLightShake.div(3.0), 0.0, 1.0);

  // --- Merge Bark Mesh (1 draw call) ----------------------------------------
  const mergedBark = safeMerge(barkGeos, false);
  for (const g of barkGeos) g.dispose();
  const barkMat = new THREE.MeshStandardNodeMaterial({
    color: 0x26150c,
    roughness: 0.92,
    metalness: 0.0
  });
  applyTreeBend(barkMat);
  const barkRestPos = positionLocal.sub(bendOffsetAt(positionLocal));
  const barkGrain = mx_noise_float(barkRestPos.mul(vec3(55.0, 16.0, 55.0))).mul(0.5).add(0.5);
  barkMat.colorNode = mix(vec3(0.042, 0.020, 0.010), vec3(0.11, 0.055, 0.028), barkGrain);
  barkMat.roughnessNode = mix(float(0.84), float(0.96), barkGrain);
  const barkMesh = new THREE.Mesh(mergedBark, barkMat);
  barkMesh.name = 'fir-bark';
  group.add(barkMesh);

  // --- Instanced Fir Foliage Mesh (1 draw call!) ----------------------------
  const sprigGeo = createFirSprigGeometry();
  const count = sprigTransforms.length;
  const foliageAttrData = new Float32Array(count * 4);
  const foliageMesh = new THREE.InstancedMesh(sprigGeo, null, count);

  for (let i = 0; i < count; i++) {
    const item = sprigTransforms[i];
    _m.compose(item.pos, item.quat, item.scale);
    foliageMesh.setMatrixAt(i, _m);
    foliageAttrData[i * 4 + 0] = item.color[0];
    foliageAttrData[i * 4 + 1] = item.color[1];
    foliageAttrData[i * 4 + 2] = item.color[2];
    foliageAttrData[i * 4 + 3] = item.snow;
  }
  foliageMesh.instanceMatrix.needsUpdate = true;

  const aFoliage = instancedBufferAttribute(new THREE.InstancedBufferAttribute(foliageAttrData, 4));
  const foliageMat = new THREE.MeshPhysicalNodeMaterial({
    color: 0xffffff,
    roughness: 0.68,
    metalness: 0.0,
    sheen: 0.35,
    sheenColor: new THREE.Color(0.18, 0.38, 0.22),
    sheenRoughness: 0.6,
    side: THREE.DoubleSide
  });
  applyTreeBend(foliageMat);

  // Use rest-pose ornament-local position so procedural noise & bounce never swim when bending
  const restPos = positionLocal.sub(bendOffsetAt(positionLocal));
  const needleTip = tslSmoothstep(float(0.15), float(0.95), uv().y);
  const microNoise = mx_noise_float(restPos.mul(65.0)).mul(0.5).add(0.5);
  const flockNoise = mx_noise_float(restPos.mul(16.0).add(vec3(3.1, -1.7, 5.2))).mul(0.5).add(0.5);
  const greenCol = aFoliage.xyz.mul(mix(float(0.78), float(1.22), needleTip)).mul(mix(float(0.86), float(1.14), microNoise));

  // Snow settles on upward-facing outer needles in ornament-local space (never shifts on tilt!)
  const upFacing = tslSmoothstep(float(0.24), float(0.74), normalize(normalLocal).y);
  const snowMask = upFacing
    .mul(aFoliage.w)
    .mul(tslSmoothstep(float(0.30), float(0.72), flockNoise))
    .mul(mix(float(0.55), float(1.0), needleTip));
  const snowColor = vec3(0.90, 0.93, 0.98);

  foliageMat.colorNode = mix(greenCol, snowColor, snowMask);
  foliageMat.roughnessNode = mix(float(0.64), float(0.76), snowMask);

  // Subtle analytic TSL fairy-light warm bounce on central fir tree needles (synced to the 4 programs)
  const rTreeXZ = length(restPos.xz);
  // Mask out the outlying baby saplings so only the central lit fir catches fairy-light bounce
  const heroMask = tslSmoothstep(float(0.46), float(0.32), rTreeXZ);
  const hTree = clamp(restPos.y.sub(float(foliageStart)).div(float(foliageSpan)), 0.0, 1.0);
  // Radial proximity to the outer fairy-light shell
  const expectedR = pow(float(1.0).sub(hTree).max(0.0), float(0.92)).mul(float(baseRadius * 0.90)).add(0.015);
  const shellProx = exp(pow(rTreeXZ.sub(expectedR), float(2.0)).mul(-95.0));
  const ang = atan(restPos.z, restPos.x);
  // Program A: spiral chase bounce
  const spiralS = clamp(hTree, 0.0, 1.0);
  const chaseBounceWave = fract(spiralS.mul(5.0).sub(T.mul(cyc_(0.55))));
  const spiralHighlight = cos(ang.sub(hTree.mul(float(6.8 * Math.PI * 2)).add(0.5))).mul(0.32).add(0.68);
  const bounceA = pow(tslSmoothstep(float(0.42), float(1.0), chaseBounceWave), float(1.6)).mul(spiralHighlight).mul(0.95).add(0.14);
  // Program B: organic warm twinkle bounce across outer clusters
  const twCell = mx_noise_float(restPos.mul(13.0).add(drift(T, 0.55))).mul(0.5).add(0.5);
  const bounceB = pow(twCell, float(2.0)).mul(0.80).add(0.22);
  // Program C: sweeping rise band bottom -> top
  const riseF = fract(T.mul(cyc_(0.28)));
  const dRiseF = riseF.sub(hTree);
  const bounceC = tslSmoothstep(float(-0.10), float(0.02), dRiseF).mul(tslSmoothstep(float(0.46), float(0.0), dRiseF)).mul(1.05).add(0.10);
  // Program D: breathing red / gold / warm-white alternate glow
  const altBreath = sin(T.mul(rad(2.4)).add(hTree.mul(3.1416))).mul(0.5).add(0.5);
  const bounceD = altBreath.mul(0.75).add(0.20);
  let bounceLevel = bounceA.mul(wA).add(bounceB.mul(wB)).add(bounceC.mul(wC)).add(bounceD.mul(wD)).div(wSum);
  // Shake sparkle surge
  const shakeFlick = sin(T.mul(rad(22.0)).add(restPos.y.mul(28.0)).add(ang.mul(3.0))).mul(0.5).add(0.5);
  bounceLevel = mix(bounceLevel, shakeFlick.mul(1.35).add(0.35), shk.mul(0.75));
  // Subtle warm incandescent colour (gently shifts toward red-gold during Alternate)
  const altHue = fract(hTree.mul(3.0).sub(T.mul(cyc_(0.12))));
  const altGlowCol = mix(
    mix(vec3(1.0, 0.20, 0.08), vec3(1.0, 0.62, 0.22), tslSmoothstep(float(0.0), float(0.5), altHue)),
    vec3(1.0, 0.80, 0.44),
    tslSmoothstep(float(0.5), float(1.0), altHue)
  );
  const baseGlowCol = vec3(1.0, 0.68, 0.28);
  const glowTint = mix(baseGlowCol, altGlowCol, wD.div(wSum).mul(0.72));
  // Outer needle tips & snow-flocked tips catch soft tasteful bounce (never disco or blown out)
  const bounceWeight = heroMask.mul(mix(float(0.22), float(1.0), shellProx)).mul(mix(float(0.35), float(1.0), needleTip));
  foliageMat.emissiveNode = glowTint.mul(bounceLevel).mul(bounceWeight).mul(0.16);

  foliageMesh.material = foliageMat;
  foliageMesh.name = 'fir-needles';
  group.add(foliageMesh);

  // --- 3. Draped Fairy-Light String (Wire + Sockets + Teardrop Bulbs) -------
  const lightTurns = 6.8;
  const wireSamples = 128;
  const wirePts = [];
  for (let i = 0; i <= wireSamples; i++) {
    const t = i / wireSamples;
    const yBase = foliageStart + 0.025 + t * (foliageSpan - 0.012);
    const angle = t * Math.PI * 2 * lightTurns + 0.5;
    // Slight catenary droop between branch anchors (6–8 swags per turn)
    const swagPhase = Math.sin(angle * 3.5 + t * 5.0);
    const droop = -0.013 * (1 - t * 0.58) * Math.max(0, swagPhase);
    const rOuter = outerProfileAt(t) * (0.86 + 0.07 * Math.cos(angle * 3.5 + t * 5.0)) + 0.011;
    wirePts.push(new THREE.Vector3(Math.cos(angle) * rOuter, yBase + droop, Math.sin(angle) * rOuter));
  }
  const wireCurve = new THREE.CatmullRomCurve3(wirePts);

  // Dark insulated fairy-light wire (1 draw call)
  const wireGeo = new THREE.TubeGeometry(wireCurve, 300, 0.0021, 5, false);
  const wireMat = new THREE.MeshStandardNodeMaterial({ color: 0x0d150e, roughness: 0.78, metalness: 0.05 });
  applyTreeBend(wireMat);
  const wireMesh = new THREE.Mesh(wireGeo, wireMat);
  wireMesh.name = 'fairy-wire';
  group.add(wireMesh);

  // Mini sockets + sculpted teardrop incandescent bulbs (2 draw calls)
  // Increased to 104 bulbs with height-balanced curve sampling so the top ~15% crown sparkles too
  const BULB_COUNT = 104;
  const socketGeo = new THREE.CylinderGeometry(0.0028, 0.0023, 0.0085, 6);
  const socketMat = new THREE.MeshStandardNodeMaterial({ color: 0x162218, roughness: 0.65, metalness: 0.25 });
  applyTreeBend(socketMat);
  const sockets = new THREE.InstancedMesh(socketGeo, socketMat, BULB_COUNT);

  // Teardrop mini fairy bulb LatheGeometry
  const bulbProfile = [
    new THREE.Vector2(0.0001, 0.0),
    new THREE.Vector2(0.0026, 0.001),
    new THREE.Vector2(0.0052, 0.0055),
    new THREE.Vector2(0.0056, 0.0095),
    new THREE.Vector2(0.0034, 0.0135),
    new THREE.Vector2(0.0001, 0.0155)
  ];
  const bulbGeo = new THREE.LatheGeometry(bulbProfile, 10);
  const bulbMat = new THREE.MeshBasicNodeMaterial();
  applyTreeBend(bulbMat);
  const bulbColors = new Float32Array(BULB_COUNT * 3);
  const bulbHeightFrac = new Float32Array(BULB_COUNT);

  // --- Animated light show: 4 programs cross-fading on a 7 s cycle ---------
  const idx = instanceIndex.toFloat();
  const aBulbH = instancedBufferAttribute(new THREE.InstancedBufferAttribute(bulbHeightFrac, 1));
  const sAlong = aBulbH;                                    // 0..1 normalized tree height (bottom -> top)
  const rnd = hash(idx.add(0.41));
  const rnd2 = hash(idx.add(11.3));
  // A: chase — bright comets running up the spiral
  const chaseWave = fract(sAlong.mul(5.0).sub(T.mul(cyc_(0.55))));
  const progChase = pow(tslSmoothstep(float(0.55), float(1.0), chaseWave), float(1.5)).mul(0.95).add(0.12);
  // B: twinkle — random incandescent sparkle
  const tw = sin(T.mul(radNode(rnd2.mul(2.2).add(1.2))).add(rnd.mul(6.2831))).mul(0.5).add(0.5);
  const progTwinkle = pow(tw, float(3.0)).mul(0.85).add(0.2);
  // C: rise — a band of light sweeping bottom -> top, leaving a fading trail
  const rise = fract(T.mul(cyc_(0.28)));
  const dRise = rise.sub(sAlong);
  const progRise = tslSmoothstep(float(-0.06), float(0.0), dRise).mul(tslSmoothstep(float(0.45), float(0.0), dRise)).mul(0.95).add(0.1);
  // D: alternate — odd / even groups breathing in counter-phase
  const odd = fract(idx.mul(0.5)).mul(2.0);                 // 0 or 1
  const breathe = sin(T.mul(rad(2.4))).mul(0.5).add(0.5);
  const progAlt = mix(breathe, breathe.oneMinus(), odd).mul(0.9).add(0.12);
  // cross-fade weights (shared wA..wD)
  let level = progChase.mul(wA).add(progTwinkle.mul(wB)).add(progRise.mul(wC)).add(progAlt.mul(wD)).div(wSum);
  // shaken: excited flicker + flash
  const flick = sin(T.mul(radNode(rnd.mul(25.0).add(18.0))).add(rnd2.mul(30.0))).mul(0.5).add(0.5);
  level = mix(level, flick.mul(1.4).add(0.25), shk.mul(0.8));
  const aBulbCol = instancedBufferAttribute(new THREE.InstancedBufferAttribute(bulbColors, 3));
  // during the 'alternate' program the colours drift through a red / gold / white palette
  const hueT = fract(sAlong.mul(3.0).sub(T.mul(cyc_(0.12))));
  const palette = mix(mix(vec3(1.0, 0.09, 0.05), vec3(1.0, 0.56, 0.18), tslSmoothstep(float(0.0), float(0.5), hueT)),
    vec3(1.0, 0.8, 0.46), tslSmoothstep(float(0.5), float(1.0), hueT));
  const bulbCol = mix(aBulbCol, palette, wD.div(wSum).mul(0.85));
  bulbMat.colorNode = bulbCol.mul(level).mul(6.0);

  const bulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, BULB_COUNT);
  const cWarmWhite = new THREE.Color(1.0, 0.80, 0.46);
  const cWarmGold = new THREE.Color(1.0, 0.56, 0.18);
  const cRubyRed = new THREE.Color(1.0, 0.09, 0.05);
  const _yUp = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i < BULB_COUNT; i++) {
    const u = (i + 0.5) / BULB_COUNT;
    // Blend arc-length and parametric curve position so the tapered top ~15% gets plenty of lights
    const ptArc = wireCurve.getPointAt(u);
    const ptParam = wireCurve.getPoint(u);
    const pt = ptArc.lerp(ptParam, 0.42);
    const outDir = new THREE.Vector3(pt.x, -0.32 + (rng() - 0.5) * 0.42, pt.z).normalize();
    _q.setFromUnitVectors(_yUp, outDir);

    // Socket at wire
    const sPos = pt.clone().addScaledVector(outDir, 0.003);
    _m.compose(sPos, _q, new THREE.Vector3(1, 1, 1));
    sockets.setMatrixAt(i, _m);

    // Bulb extending from socket (slightly daintier near the crown)
    const hNorm = Math.max(0, Math.min(1, (pt.y - foliageStart) / foliageSpan));
    bulbHeightFrac[i] = hNorm;
    const bPos = pt.clone().addScaledVector(outDir, 0.006);
    const bScale = (0.85 + rng() * 0.28) * (1.0 - hNorm * 0.18);
    _m.compose(bPos, _q, new THREE.Vector3(bScale, bScale, bScale));
    bulbs.setMatrixAt(i, _m);

    const pick = rng();
    const col = pick < 0.52 ? cWarmWhite : pick < 0.82 ? cWarmGold : cRubyRed;
    bulbColors[i * 3 + 0] = col.r;
    bulbColors[i * 3 + 1] = col.g;
    bulbColors[i * 3 + 2] = col.b;
  }
  sockets.instanceMatrix.needsUpdate = true;
  bulbs.instanceMatrix.needsUpdate = true;
  sockets.name = 'fairy-sockets';
  bulbs.name = 'fairy-bulbs';
  group.add(sockets, bulbs);

  // --- 4. Draped Gold Beaded Garland (1 draw call) --------------------------
  const BEAD_COUNT = 236;
  const beadGeo = new THREE.SphereGeometry(0.0058, 8, 6);
  const beadMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color(1.0, 0.76, 0.36),
    metalness: 0.96,
    roughness: 0.16,
    clearcoat: 0.6,
    clearcoatRoughness: 0.1
  });
  applyTreeBend(beadMat);
  const beads = new THREE.InstancedMesh(beadGeo, beadMat, BEAD_COUNT);
  const garlandTurns = 4.9;
  for (let i = 0; i < BEAD_COUNT; i++) {
    const t = i / (BEAD_COUNT - 1);
    const yBase = foliageStart + 0.05 + t * (foliageSpan - 0.075);
    const angle = t * Math.PI * 2 * garlandTurns + 2.1;
    // Festive U-shaped garland swags between branches
    const swagsPerTurn = 5.0;
    const swagU = ((angle / (Math.PI * 2)) * swagsPerTurn) % 1;
    const catenary = -0.024 * (1 - t * 0.55) * (4 * swagU * (1 - swagU));
    const r = outerProfileAt(t) * (0.91 + 0.04 * (4 * swagU * (1 - swagU))) + 0.008;
    _m.makeTranslation(Math.cos(angle) * r, yBase + catenary, Math.sin(angle) * r);
    beads.setMatrixAt(i, _m);
  }
  beads.instanceMatrix.needsUpdate = true;
  beads.name = 'gold-garland';
  group.add(beads);

  // --- 5. Capped Glossy Mini Tree Ornaments (2 draw calls) ------------------
  const ORN_COUNT = 46;
  const ornSphereGeo = new THREE.SphereGeometry(1, 20, 14);
  const ornMat = new THREE.MeshPhysicalNodeMaterial({
    color: 0xffffff,
    metalness: 0.62,
    roughness: 0.09,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04
  });
  applyTreeBend(ornMat);
  const ornCapsGeo = createBaubleCapGeometry();
  const ornCapMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color(1.0, 0.76, 0.36),
    metalness: 0.95,
    roughness: 0.22
  });
  applyTreeBend(ornCapMat);

  const ornMesh = new THREE.InstancedMesh(ornSphereGeo, ornMat, ORN_COUNT);
  const ornCaps = new THREE.InstancedMesh(ornCapsGeo, ornCapMat, ORN_COUNT);

  const palCrimson = new THREE.Color(0.76, 0.012, 0.025);
  const palBurgundy = new THREE.Color(0.36, 0.005, 0.018);
  const palGold = new THREE.Color(0.98, 0.68, 0.24);
  const palPearl = new THREE.Color(0.92, 0.87, 0.78);

  // Pick well-distributed branch tips across bottom 82% + dedicated petite crown ornaments in top ~18%
  const lowerTips = branchTips.filter((t) => t.tierFrac >= 0.02 && t.tierFrac <= 0.82);
  const crownTips = branchTips.filter((t) => t.tierFrac > 0.82 && t.tierFrac <= 0.97);
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
  };
  shuffle(lowerTips);
  shuffle(crownTips);

  const chosenOrn = [];
  const CROWN_TARGET = 7;
  // First select petite upper-crown ornaments so the top 15% is never bare
  for (let i = 0; i < crownTips.length && chosenOrn.length < CROWN_TARGET; i++) {
    const cand = crownTips[i];
    let ok = true;
    for (const prev of chosenOrn) {
      if (cand.pos.distanceTo(prev.pos) < 0.040) {
        ok = false;
        break;
      }
    }
    if (ok) chosenOrn.push(cand);
  }
  // Then fill main canopy ornaments
  for (let i = 0; i < lowerTips.length && chosenOrn.length < ORN_COUNT; i++) {
    const cand = lowerTips[i];
    let ok = true;
    for (const prev of chosenOrn) {
      if (cand.pos.distanceTo(prev.pos) < 0.064) {
        ok = false;
        break;
      }
    }
    if (ok) chosenOrn.push(cand);
  }
  const eligibleTips = [...lowerTips, ...crownTips];
  for (let i = 0; chosenOrn.length < ORN_COUNT && i < eligibleTips.length; i++) {
    if (!chosenOrn.includes(eligibleTips[i])) chosenOrn.push(eligibleTips[i]);
  }

  const _scale = new THREE.Vector3();
  const _identQ = new THREE.Quaternion();
  for (let i = 0; i < ORN_COUNT; i++) {
    const tip = chosenOrn[i];
    const size = (0.017 + rng() * 0.0085) * (1 - tip.tierFrac * 0.36);
    // Hang cleanly just beneath the outer bough tip
    const pos = tip.pos.clone();
    pos.x *= 0.93;
    pos.z *= 0.93;
    pos.y -= size * 1.15;

    _scale.setScalar(size);
    _m.compose(pos, _identQ, _scale);
    ornMesh.setMatrixAt(i, _m);
    ornCaps.setMatrixAt(i, _m);

    const r = rng();
    const c = r < 0.44 ? palCrimson : r < 0.66 ? palBurgundy : r < 0.88 ? palGold : palPearl;
    ornMesh.setColorAt(i, c);
  }
  ornMesh.instanceMatrix.needsUpdate = true;
  if (ornMesh.instanceColor) ornMesh.instanceColor.needsUpdate = true;
  ornCaps.instanceMatrix.needsUpdate = true;
  ornMesh.name = 'tree-baubles';
  ornCaps.name = 'tree-bauble-caps';
  group.add(ornMesh, ornCaps);

  // --- 6. Miniature Red Velvet Ribbon Bows on Outer Boughs (1 draw call) ----
  const BOW_COUNT = 12;
  const bowGeo = createRibbonBowGeometry();
  const velvetBowMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color(0.50, 0.008, 0.022),
    roughness: 0.72,
    metalness: 0.0,
    sheen: 1.0,
    sheenColor: new THREE.Color(1.0, 0.34, 0.30),
    sheenRoughness: 0.42
  });
  applyTreeBend(velvetBowMat);
  const bowsMesh = new THREE.InstancedMesh(bowGeo, velvetBowMat, BOW_COUNT);
  const bowTips = eligibleTips.filter((t) => !chosenOrn.includes(t) && t.tierFrac >= 0.08 && t.tierFrac <= 0.76);
  for (let i = 0; i < BOW_COUNT; i++) {
    const tip = bowTips[i % bowTips.length];
    const s = 0.044 * (1 - tip.tierFrac * 0.22);
    const pos = tip.pos.clone();
    pos.x *= 0.97;
    pos.z *= 0.97;
    pos.y += 0.004;
    // Face outward from trunk
    const yaw = Math.atan2(pos.x, pos.z);
    _q.setFromEuler(new THREE.Euler(0.32, yaw, (rng() - 0.5) * 0.22, 'YXZ'));
    _scale.setScalar(s);
    _m.compose(pos, _q, _scale);
    bowsMesh.setMatrixAt(i, _m);
  }
  bowsMesh.instanceMatrix.needsUpdate = true;
  bowsMesh.name = 'tree-velvet-bows';
  group.add(bowsMesh);

  // --- 7. Heirloom 3D Crossed Faceted Gold Bethlehem Star Topper ------------
  const starGeo = createHeirloomStarGeometry();
  const starMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color(1.0, 0.78, 0.34),
    metalness: 0.98,
    roughness: 0.14,
    clearcoat: 0.5
  });
  // Warm golden emissive highlight (moderate HDR so 3D facets stay crisp, gently responding to shake & rise)
  const starRiseBoost = tslSmoothstep(float(0.75), float(0.98), fract(T.mul(cyc_(0.28)))).mul(wC.div(wSum)).mul(0.55);
  const starPulse = sin(T.mul(rad(1.6))).mul(0.22).add(1.65).add(starRiseBoost).add(shk.mul(0.55));
  starMat.emissiveNode = vec3(1.0, 0.62, 0.20).mul(starPulse);
  const starBaseY = baseY + treeHeight + 0.062;
  const star = new THREE.Mesh(starGeo, starMat);
  star.position.set(0, starBaseY, 0);
  star.rotation.order = 'YXZ';
  star.name = 'star';
  group.add(star);

  return { group, star, starBaseY, baseY, treeHeight };
}
