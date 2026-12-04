import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Deterministic PRNG (Mulberry32).
 */
export function mulberry32(seed) {
  let a = seed | 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Smooth 2D value noise (deterministic, periodic-free).
 */
function hash2(ix, iz) {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

export function noise2D(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

export function fbm2D(x, z, octaves = 4) {
  let v = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    v += (noise2D(x * freq + i * 17.3, z * freq - i * 11.7) * 2 - 1) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return v / norm;
}

export function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Normalize a list of BufferGeometries so mergeGeometries never fails due to
 * mismatched indexed/non-indexed or missing uv/normal/color attributes.
 */
export function safeMerge(geos, keepColor = false) {
  const prepared = [];
  for (const raw of geos) {
    if (!raw) continue;
    const g = raw.index ? raw.toNonIndexed() : raw.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      const count = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    if (keepColor) {
      if (!g.attributes.color) {
        const count = g.attributes.position.count;
        const arr = new Float32Array(count * 3);
        arr.fill(1);
        g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      }
    } else if (g.attributes.color) {
      g.deleteAttribute('color');
    }
    // Strip any extra non-standard attributes so merge always succeeds
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal' && key !== 'uv' && !(keepColor && key === 'color')) {
        g.deleteAttribute(key);
      }
    }
    prepared.push(g);
  }
  if (prepared.length === 0) return new THREE.BufferGeometry();
  const merged = mergeGeometries(prepared, false);
  for (const g of prepared) g.dispose();
  if (!merged) {
    throw new Error('safeMerge: mergeGeometries returned null');
  }
  return merged;
}

/**
 * Paint uniform or height-shaded RGB vertex colors onto a BufferGeometry.
 */
export function setVertexColor(geo, colorOrFn) {
  const pos = geo.attributes.position;
  const arr = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  if (typeof colorOrFn === 'function') {
    for (let i = 0; i < pos.count; i++) {
      colorOrFn(pos.getX(i), pos.getY(i), pos.getZ(i), c, i);
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
    }
  } else {
    c.set(colorOrFn);
    for (let i = 0; i < pos.count; i++) {
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
    }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

/**
 * Create a curved tapered tube along a 3D CatmullRomCurve3 (for organic tree branches, bows, etc.)
 * with variable radius along t in [0, 1].
 */
export function buildTaperedBranchGeo(curve, tubularSegs, radialSegs, radiusFn, capTip = true) {
  const frames = curve.computeFrenetFrames(tubularSegs, false);
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  const P = new THREE.Vector3();
  const N = new THREE.Vector3();

  for (let i = 0; i <= tubularSegs; i++) {
    const u = i / tubularSegs;
    curve.getPointAt(u, P);
    const r = Math.max(0.0004, radiusFn(u));
    const norm = frames.normals[i];
    const binorm = frames.binormals[i];

    for (let j = 0; j <= radialSegs; j++) {
      const v = j / radialSegs;
      const theta = v * Math.PI * 2;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);

      N.set(
        cosT * norm.x + sinT * binorm.x,
        cosT * norm.y + sinT * binorm.y,
        cosT * norm.z + sinT * binorm.z
      ).normalize();

      positions.push(P.x + r * N.x, P.y + r * N.y, P.z + r * N.z);
      normals.push(N.x, N.y, N.z);
      uvs.push(u, v);
    }
  }

  const stride = radialSegs + 1;
  for (let i = 0; i < tubularSegs; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + (j + 1);
      const d = i * stride + (j + 1);
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  if (capTip) {
    const tipIndex = positions.length / 3;
    curve.getPointAt(1, P);
    const tang = frames.tangents[tubularSegs];
    positions.push(P.x, P.y, P.z);
    normals.push(tang.x, tang.y, tang.z);
    uvs.push(1, 0.5);
    const ringStart = tubularSegs * stride;
    for (let j = 0; j < radialSegs; j++) {
      indices.push(ringStart + j, tipIndex, ringStart + j + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Create a sculpted ribbon bow geometry (two pinched curved loops + central knot + two notched curved tails).
 * Centered at origin, sitting in XZ with loops along +/- X and height along +Y.
 * Unit scale ~ 1.0 across full loop span; scale down to desired size.
 */
export function createRibbonBowGeometry() {
  const parts = [];

  // Two sculpted ribbon loops using curved ribbons (flattened elliptical torus arcs pinched at center)
  for (const side of [-1, 1]) {
    // Upper primary loop
    const loopPts = [];
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const a = t * Math.PI * 2;
      // Teardrop / figure-8 loop pinched at origin
      const s = Math.sin(a * 0.5);
      const x = side * (0.04 + 0.44 * Math.pow(Math.sin(t * Math.PI), 0.85));
      const y = 0.08 + 0.24 * Math.sin(t * Math.PI) * (0.65 + 0.35 * Math.cos(a));
      const z = 0.14 * Math.sin(a) * Math.sin(t * Math.PI);
      loopPts.push(new THREE.Vector3(x, Math.max(0.02, y), z));
    }
    const curve = new THREE.CatmullRomCurve3(loopPts, false);
    const loopGeo = buildFlatRibbonAlongCurve(curve, 22, 0.16, 0.018);
    parts.push(loopGeo);

    // Secondary smaller inner/diagonal loop for fuller artisan bow
    const loop2Pts = [];
    for (let i = 0; i <= 14; i++) {
      const t = i / 14;
      const a = t * Math.PI * 2;
      const x = side * (0.03 + 0.31 * Math.pow(Math.sin(t * Math.PI), 0.9));
      const y = 0.10 + 0.19 * Math.sin(t * Math.PI);
      const z = -side * 0.15 * Math.sin(t * Math.PI) + 0.07 * Math.sin(a);
      loop2Pts.push(new THREE.Vector3(x, Math.max(0.02, y), z));
    }
    const curve2 = new THREE.CatmullRomCurve3(loop2Pts, false);
    parts.push(buildFlatRibbonAlongCurve(curve2, 16, 0.12, 0.015));

    // Gently curved draped tail
    const tailCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.03, 0.06, 0.02),
      new THREE.Vector3(side * 0.18, 0.07, 0.12),
      new THREE.Vector3(side * 0.34, 0.02, 0.22),
      new THREE.Vector3(side * 0.48, -0.02, 0.28)
    ]);
    parts.push(buildFlatRibbonAlongCurve(tailCurve, 10, 0.12, 0.014, true));
  }

  // Center pinched knot
  const knot = new THREE.SphereGeometry(0.11, 14, 10);
  knot.scale(0.95, 0.85, 1.15);
  knot.translate(0, 0.09, 0);
  parts.push(knot);

  const merged = safeMerge(parts, false);
  for (const p of parts) p.dispose();
  merged.computeVertexNormals();
  return merged;
}

/**
 * Extrude a flat ribbon cross-section (width x thickness) along a 3D curve.
 */
function buildFlatRibbonAlongCurve(curve, segs, width, thickness, taperEnd = false) {
  const frames = curve.computeFrenetFrames(segs, false);
  const positions = [];
  const uvs = [];
  const indices = [];
  const P = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const side = new THREE.Vector3();
  const norm = new THREE.Vector3();

  // 4-point flattened rectangle cross section
  const profile = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5]
  ];

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    curve.getPointAt(u, P);
    const tang = frames.tangents[i];
    side.crossVectors(tang, up);
    if (side.lengthSq() < 1e-4) side.set(0, 0, 1);
    side.normalize();
    norm.crossVectors(side, tang).normalize();

    // pinch near start/end of loops, or keep full on tail
    const wScale = taperEnd ? 1.0 - 0.15 * u : 0.45 + 0.55 * Math.sin(u * Math.PI);
    const w = width * wScale;
    const th = thickness;

    for (let j = 0; j < 4; j++) {
      const px = profile[j][0] * w;
      const py = profile[j][1] * th;
      positions.push(
        P.x + side.x * px + norm.x * py,
        P.y + side.y * px + norm.y * py,
        P.z + side.z * px + norm.z * py
      );
      uvs.push(u, j / 3);
    }
  }

  for (let i = 0; i < segs; i++) {
    const base = i * 4;
    const next = (i + 1) * 4;
    for (let j = 0; j < 4; j++) {
      const jn = (j + 1) % 4;
      indices.push(base + j, next + j, next + jn);
      indices.push(base + j, next + jn, base + jn);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
