// Physically-scaled (meters) ceramic mug, ergonomic lofted handle, meniscus hot chocolate,
// sculpted soft cut-cylinder mini marshmallows, and flush-seated rim cocoa drips.
import * as THREE from 'three/webgpu';

export const MUG = {
  height: 0.089,          // 8.9 cm tall classic stoneware mug
  bellyRadius: 0.0415,    // 8.3 cm outer diameter at belly
  rimRadius: 0.0402,      // 8.04 cm outer diameter at rim
  wallThick: 0.0044,      // 4.4 mm ceramic wall thickness
  footRadius: 0.0338,     // 6.76 cm foot ring diameter
  liquidY: 0.0774,        // hot chocolate surface ~1.16 cm below rim (clearly visible from oblique cam)
};

// Outer radius as a function of height y in [0..MUG.height]
export function mugOuterRadius(y) {
  const h = y / MUG.height;
  if (h < 0.06) {
    const t = h / 0.06;
    return THREE.MathUtils.lerp(MUG.footRadius, 0.0368, t * t * (3 - 2 * t));
  }
  const t = (h - 0.06) / 0.94;
  const belly = Math.sin(t * Math.PI) * 0.0036;
  const base = THREE.MathUtils.lerp(0.0368, MUG.rimRadius, Math.pow(t, 0.72));
  return base + belly;
}

// Inner radius at height y (used by liquid meniscus and marshmallows)
export function mugInnerRadius(y) {
  return Math.max(0.012, mugOuterRadius(y) - MUG.wallThick);
}

// Exact hand-thrown radial & vertical displacement shared by body & drips so drips sit 100% flush!
export function mugHandThrownDelta(phi, y) {
  const hBlend = THREE.MathUtils.smoothstep(y, 0.005, 0.025);
  const bodyOval = Math.sin(phi * 2.0 - 0.5) * 0.00030 + Math.sin(phi * 5.0 + 1.2) * 0.00010;
  const wheelRipple = Math.sin(y * 340.0 + Math.sin(phi) * 0.6) * 0.00013 * hBlend;
  const lipBlend = THREE.MathUtils.smoothstep(y, MUG.height - 0.015, MUG.height);
  const rimWave = (Math.sin(phi * 2.0 + 0.7) * 0.00024 + Math.cos(phi * 3.0 - 0.4) * 0.00015) * lipBlend;
  return { radial: bodyOval * hBlend + wheelRipple, dy: rimWave };
}

/**
 * Watertight hand-thrown stoneware mug body with recessed foot ring, smooth rounded lip,
 * inner cavity, and subtle wheel-thrown organic micro-undulation.
 * Adds float attribute `aInside` (0 = exterior, 0..1 across lip, 1 = interior).
 */
export function createMugBodyGeometry(radialSegs = 92) {
  const pts = [];
  const insideMask = [];

  const pushPt = (r, y, inside) => {
    pts.push(new THREE.Vector2(Math.max(0, r), y));
    insideMask.push(inside);
  };

  // 1. Recessed bottom underside & chamfered unglazed foot ring resting cleanly at y = 0
  pushPt(0.0, 0.0024, 0.0);
  pushPt(MUG.footRadius - 0.0055, 0.0024, 0.0);
  pushPt(MUG.footRadius - 0.0032, 0.0005, 0.0);
  pushPt(MUG.footRadius - 0.0020, 0.0, 0.0);
  pushPt(MUG.footRadius, 0.0, 0.0);
  pushPt(MUG.footRadius + 0.0012, 0.0010, 0.0);
  pushPt(MUG.footRadius + 0.0018, 0.0028, 0.0);

  // 2. Smooth outer stoneware wall up to the lip start
  const lipRadius = MUG.wallThick * 0.5;
  const yLipCenter = MUG.height - lipRadius;
  const rLipOuter = mugOuterRadius(yLipCenter);
  const rLipInner = rLipOuter - MUG.wallThick;
  const rLipCenter = (rLipOuter + rLipInner) * 0.5;

  const outerSteps = 36;
  for (let i = 1; i <= outerSteps; i++) {
    const t = i / outerSteps;
    const y = THREE.MathUtils.lerp(0.0045, yLipCenter, t);
    pushPt(mugOuterRadius(y), y, 0.0);
  }

  // 3. Smooth semicircular comfortable drinking lip (14 segments)
  const lipSteps = 14;
  for (let i = 1; i <= lipSteps; i++) {
    const t = i / lipSteps;
    const a = t * Math.PI;
    const r = rLipCenter + Math.cos(a) * lipRadius;
    const y = yLipCenter + Math.sin(a) * lipRadius;
    const inside = THREE.MathUtils.smoothstep(t, 0.30, 0.85);
    pushPt(r, y, inside);
  }

  // 4. Inner glazed wall going down into the cavity
  const innerSteps = 18;
  for (let i = 1; i <= innerSteps; i++) {
    const t = i / innerSteps;
    const y = THREE.MathUtils.lerp(yLipCenter, 0.015, t);
    pushPt(mugInnerRadius(y), y, 1.0);
  }

  // 5. Rounded inner floor
  pushPt(0.022, 0.0105, 1.0);
  pushPt(0.010, 0.0095, 1.0);
  pushPt(0.0, 0.0092, 1.0);

  const geo = new THREE.LatheGeometry(pts, radialSegs);

  const pos = geo.attributes.position;
  const profLen = pts.length;
  const aInside = new Float32Array(pos.count);

  for (let s = 0; s <= radialSegs; s++) {
    const phi = (s / radialSegs) * Math.PI * 2;
    for (let p = 0; p < profLen; p++) {
      const idx = s * profLen + p;
      aInside[idx] = insideMask[p];

      const x = pos.getX(idx);
      const y = pos.getY(idx);
      const z = pos.getZ(idx);
      const r = Math.hypot(x, z);

      const { radial, dy } = mugHandThrownDelta(phi, y);
      if (r > 0.005) {
        const scale = (r + radial) / r;
        pos.setX(idx, x * scale);
        pos.setZ(idx, z * scale);
      }
      pos.setY(idx, y + dy);
    }
  }

  pos.needsUpdate = true;
  geo.setAttribute('aInside', new THREE.BufferAttribute(aInside, 1));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Custom lofted ergonomic stoneware mug handle with flattened-oval strap cross-section
 * and smoothly flared hand-pulled clay fillets where both roots fuse into the mug wall.
 */
export function createMugHandleGeometry(pathSegs = 48, ringSegs = 22) {
  const rTop = mugOuterRadius(0.068);
  const rBot = mugOuterRadius(0.022);

  // Graceful hand-pulled ceramic ear handle entering cleanly perpendicular to the wall
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(rTop - 0.0045, 0.0680, 0),
    new THREE.Vector3(rTop + 0.0085, 0.0725, 0),
    new THREE.Vector3(rTop + 0.0235, 0.0660, 0),
    new THREE.Vector3(rTop + 0.0278, 0.0490, 0),
    new THREE.Vector3(rTop + 0.0218, 0.0305, 0),
    new THREE.Vector3(rBot + 0.0080, 0.0215, 0),
    new THREE.Vector3(rBot - 0.0048, 0.0228, 0),
  ], false, 'centripetal', 0.5);

  const positions = [];
  const uvs = [];
  const insideArr = [];
  const indices = [];

  const binormal = new THREE.Vector3(0, 0, 1);
  const normal = new THREE.Vector3();

  for (let i = 0; i <= pathSegs; i++) {
    const u = i / pathSegs;
    const center = curve.getPointAt(u);
    const tangent = curve.getTangentAt(u).normalize();
    normal.crossVectors(tangent, binormal).normalize();

    // Generous hand-smoothed clay attachment fillets at top & bottom roots
    const rootTop = Math.exp(-Math.pow(u / 0.135, 2.0));
    const rootBot = Math.exp(-Math.pow((1 - u) / 0.145, 2.0));
    const flareW = 1.0 + 0.52 * Math.max(rootTop, rootBot);
    const flareT = 1.0 + 0.62 * Math.max(rootTop, rootBot);

    const taper = THREE.MathUtils.lerp(1.06, 0.89, u);
    const halfWidth = 0.0066 * taper * flareW;
    const halfThick = 0.0037 * taper * flareT;

    for (let j = 0; j <= ringSegs; j++) {
      const v = j / ringSegs;
      const theta = v * Math.PI * 2;
      const c = Math.cos(theta);
      const s = Math.sin(theta);

      const signC = Math.sign(c);
      const signS = Math.sign(s);
      const px = signC * Math.pow(Math.abs(c), 0.84) * halfThick;
      const pz = signS * Math.pow(Math.abs(s), 0.88) * halfWidth;
      const thumbFlat = c > 0 ? -0.00032 * Math.pow(c, 3) : 0;

      const wx = center.x + normal.x * (px + thumbFlat);
      const wy = center.y + normal.y * (px + thumbFlat);
      const wz = center.z + binormal.z * pz;

      positions.push(wx, wy, wz);
      uvs.push(u, v);
      insideArr.push(0.0);
    }
  }

  const stride = ringSegs + 1;
  for (let i = 0; i < pathSegs; i++) {
    for (let j = 0; j < ringSegs; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + (j + 1);
      const d = i * stride + (j + 1);
      indices.push(a, b, c);
      indices.push(a, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aInside', new THREE.Float32BufferAttribute(insideArr, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Hot chocolate surface disc with physically curved upward capillary meniscus where
 * the liquid clings to the ceramic inner wall (~1.5 mm climb over the outer 4 mm).
 */
export function createCocoaSurfaceGeometry(radialSegs = 68, ringSegs = 22) {
  const rMax = mugInnerRadius(MUG.liquidY) + 0.0005;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let ir = 0; ir <= ringSegs; ir++) {
    const t = ir / ringSegs;
    const rn = 1.0 - Math.pow(1.0 - t, 1.65);
    const r = rn * rMax;

    const edgeDist = Math.max(0, 1.0 - rn);
    const meniscus = Math.exp(-edgeDist / 0.088) * 0.00155;
    const y = MUG.liquidY + meniscus;

    for (let ia = 0; ia <= radialSegs; ia++) {
      const a = (ia / radialSegs) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      positions.push(x, y, z);
      uvs.push(0.5 + (x / (rMax * 2)), 0.5 + (z / (rMax * 2)));
    }
  }

  const stride = radialSegs + 1;
  for (let ir = 0; ir < ringSegs; ir++) {
    for (let ia = 0; ia < radialSegs; ia++) {
      const a = ir * stride + ia;
      const b = (ir + 1) * stride + ia;
      const c = (ir + 1) * stride + (ia + 1);
      const d = ir * stride + (ia + 1);
      indices.push(a, c, b);
      indices.push(a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Realistic soft extruded-and-cut mini marshmallow (~8.5 mm dia x 10.5 mm long):
 * Distinct softly-beveled flat cut ends, gentle pillowy waist, organic squish/pinch,
 * and slightly slumped warm underside sitting in the hot cocoa.
 */
export function createMarshmallowGeometry(seed = 1) {
  const radialSegs = 24;
  const heightSegs = 16;
  const rx = 0.0042;
  const rz = 0.0042;
  const halfLen = 0.0052;

  // Build closed supercylinder with softly rounded cut ends
  const geo = new THREE.SphereGeometry(1, radialSegs, heightSegs);
  const pos = geo.attributes.position;

  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i); // axis of the marshmallow cylinder

    // Flatten the Z poles into true soft cut marshmallow faces with a delicate beveled shoulder
    const absZ = Math.abs(uz);
    const zCyl = Math.sign(uz) * Math.pow(absZ, 0.38); // crisp-soft flat cut ends!
    // Cylindrical radial profile that stays full almost to the end, then rounds neatly at the shoulder
    const radial = Math.hypot(ux, uy);
    const shoulder = Math.pow(Math.max(0.0, 1.0 - Math.pow(absZ, 4.2)), 0.32);
    const waist = 1.0 + 0.08 * (1.0 - absZ * absZ);

    // Subtle scissor-cut pinch on the flat ends (authentic extruded mini marshmallow silhouette)
    const endPinch = 1.0 - 0.10 * Math.pow(absZ, 3.0) * (ux * ux - uy * uy);

    const nx = radial > 1e-5 ? ux / radial : 0;
    const ny = radial > 1e-5 ? uy / radial : 0;

    let x = nx * shoulder * waist * endPinch * rx;
    let y = ny * shoulder * waist * (2.0 - endPinch) * rz;
    let z = zCyl * halfLen;

    // Subtle organic soft squish & slight concave dimple at cut-face centers
    const endDimple = -0.00028 * Math.pow(absZ, 5.0) * Math.max(0, 1.0 - radial * 1.4);
    z += Math.sign(uz) * endDimple;

    const n1 = Math.sin(ux * 3.4 + seed * 4.7) * Math.cos(uz * 2.9 + seed * 2.1);
    const n2 = Math.cos(uy * 3.7 - seed * 3.3) * Math.sin(ux * 2.5 + uz * 3.1);
    x *= 1.0 + n1 * 0.065;
    y *= 1.0 + n2 * 0.055;
    z *= 1.0 + (n1 - n2) * 0.045;

    // Gentle warm melting slump on the underside (-Y)
    if (y < 0) {
      const m = Math.abs(y / rz);
      y *= 0.80;
      x *= 1.0 + m * 0.11;
      z *= 1.0 + m * 0.06;
    }

    pos.setXYZ(i, x, y, z);
  }

  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Flush-seated glossy hot chocolate drip that starts smoothly at the outer lip edge
 * and follows the EXACT displaced ceramic wall radius so it NEVER clips or breaks!
 */
export function createCocoaDripGeometry({
  angle = 0.72,
  dropLen = 0.0135,
  width = 0.00175,
  wiggle = 0.0009,
} = {}) {
  const segsY = 28;
  const segsU = 14;
  const positions = [];
  const uvs = [];
  const indices = [];

  const yStart = MUG.height - 0.0010;
  const yEnd = yStart - dropLen;
  const lipRadius = MUG.wallThick * 0.5;
  const yLipCenter = MUG.height - lipRadius;
  const rLipOuter = mugOuterRadius(yLipCenter);
  const rLipCenter = rLipOuter - lipRadius;

  for (let iy = 0; iy <= segsY; iy++) {
    const v = iy / segsY;
    const yBase = THREE.MathUtils.lerp(yStart, yEnd, v);
    // Follow exact rounded lip arc when above yLipCenter so the drip wraps cleanly over the rim!
    let rNom;
    if (yBase > yLipCenter) {
      const dyLip = Math.min(lipRadius, yBase - yLipCenter);
      rNom = rLipCenter + Math.sqrt(Math.max(0, lipRadius * lipRadius - dyLip * dyLip));
    } else {
      rNom = mugOuterRadius(yBase);
    }

    // Continuous teardrop trickle: softly flared over lip, slender continuous neck, glossy rounded bead at bottom
    const rimFlare = Math.exp(-v * 5.2) * 0.72;
    const bead = Math.exp(-Math.pow((v - 0.89) / 0.13, 2.0)) * 0.74;
    const tipClose = Math.sin(Math.min(1, (1 - v) / 0.09) * (Math.PI * 0.5));
    const topClose = Math.sin(Math.min(1, v / 0.10) * (Math.PI * 0.5));
    const halfW = width * (0.40 + rimFlare + bead) * tipClose * (0.65 + 0.35 * topClose);
    const thick = (0.00028 + bead * 0.00044) * tipClose * topClose;

    const phiCenter = angle + Math.sin(v * Math.PI * 1.35) * (wiggle / rNom);

    for (let iu = 0; iu <= segsU; iu++) {
      const u = iu / segsU;
      const s = u * 2 - 1;
      // Smooth dome profile that feathers cleanly to flush at edges (s = +-1)
      const profile = Math.pow(Math.max(0, 1 - s * s), 0.65);
      const phi = phiCenter + (s * halfW) / rNom;

      // Match the exact displaced mug body radius at (phi, yBase) + positive proud thickness!
      const { radial, dy } = mugHandThrownDelta(phi, yBase);
      const rExact = rNom + radial;
      const r = rExact + 0.00008 + thick * profile;
      const y = yBase + dy;

      const x = Math.sin(phi) * r;
      const z = Math.cos(phi) * r;
      positions.push(x, y, z);
      uvs.push(u, v);
    }
  }

  const stride = segsU + 1;
  for (let iy = 0; iy < segsY; iy++) {
    for (let iu = 0; iu < segsU; iu++) {
      const a = iy * stride + iu;
      const b = (iy + 1) * stride + iu;
      const c = (iy + 1) * stride + (iu + 1);
      const d = iy * stride + (iu + 1);
      indices.push(a, b, c);
      indices.push(a, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
