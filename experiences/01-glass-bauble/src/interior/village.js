import * as THREE from 'three/webgpu';
import {
  vec2, vec3, float, mix, smoothstep as tslSmoothstep,
  positionLocal, uv, sin, cos, pow, min, max, fract, length, hash,
  instanceIndex, uniform, bumpMap, mx_noise_float, mx_noise_vec3, mx_worley_noise_float
} from 'three/tsl';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { safeMerge, createRibbonBowGeometry, fbm2D } from './utils.js';

/** Shared smoke animation uniforms driven by interior.update. */
import { rad, cyc, drift } from '../loop.js';
export const uSmokeTime = uniform(0);
export const uSmokeShake = uniform(0);

/**
 * Shared layout constants for the village / footpath / saplings so snow.js, tree.js,
 * and village.js stay perfectly coordinated.
 */
export function getVillageLayout() {
  const cottagePos = { x: -0.43, z: -0.33 };
  // Shifted ~15° further left so the street lantern frames the scene clearly beside the tree trunk
  const lanternPos = { x: -0.54, z: 0.20 };

  // Gentle curved footpath dimples from cottage front door toward the front-left lantern / tree
  const pathPoints = [
    { x: -0.32, z: -0.19, r: 0.028 },
    { x: -0.35, z: -0.11, r: 0.028 },
    { x: -0.35, z: -0.02, r: 0.027 },
    { x: -0.39, z: 0.06, r: 0.028 },
    { x: -0.42, z: 0.14, r: 0.028 },
    { x: -0.46, z: 0.21, r: 0.027 },
    { x: -0.44, z: 0.29, r: 0.026 }
  ];

  // 3 lush snow-flocked baby pine saplings tucked around the cottage & back snow bank
  const saplings = [
    { x: -0.60, z: -0.09, height: 0.21, radius: 0.072, seed: 301 },
    { x: -0.16, z: -0.58, height: 0.24, radius: 0.082, seed: 302 },
    { x: 0.25, z: -0.55, height: 0.19, radius: 0.068, seed: 303 }
  ];

  return { cottagePos, lanternPos, pathPoints, saplings };
}

/**
 * Helper to create a triangular gable prism geometry for cottage front/back walls.
 */
function createGableWallGeo(width, height, depth) {
  const shape = new THREE.Shape();
  shape.moveTo(-width * 0.5, 0);
  shape.lineTo(width * 0.5, 0);
  shape.lineTo(0, height);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
  geo.translate(0, 0, -depth * 0.5);
  return geo;
}

/**
 * Create a single-piece organically drifted snow blanket draped smoothly over both
 * gable roof slopes and rounded seamlessly across the apex (non-planky, fbm pillowed).
 */
function createDriftedRoofSnowGeo({ W, D, H, gableH, chimX = 0.042, chimZ = -0.028 }) {
  const halfSpanX = W * 0.5 + 0.032;
  const halfSpanZ = D * 0.5 + 0.028;
  const nx = 36;
  const nz = 24;
  const slopeRise = gableH / (W * 0.5);
  // Sit cleanly on top of the timber roof boards (board half-thickness / cos(slope) ≈ 0.008)
  const apexY = H + 0.020 + gableH;

  // Height of underlying timber roof top surface at local x (with soft rounded apex crease)
  const roofBaseY = (x) => {
    const ax = Math.sqrt(x * x + 0.00028);
    return apexY - ax * slopeRise;
  };

  // Sculpted snow thickness + wind-blown pillow drift + scalloped eaves lip + warm chimney melt
  const topSurface = (x, z) => {
    const ux = Math.abs(x) / halfSpanX; // 0 apex -> 1 eaves
    const uz = Math.abs(z) / halfSpanZ;
    // Softly pillowed roll-off only at the very outer rim so timber never pokes through
    const edgeDropX = Math.max(0, 1 - Math.pow(ux, 8.0));
    const edgeDropZ = Math.max(0, 1 - Math.pow(uz, 8.0));
    const edgePillows = edgeDropX * edgeDropZ;

    // Gentle wind drift pockets across roof slopes + wavy eaves snow overhang
    const drift = fbm2D(x * 18.0 + 2.1, z * 16.0 - 1.4, 3) * 0.0075;
    const scallop = Math.sin(z * 48.0 + x * 12.0) * 0.0028 * Math.pow(ux, 2.0);
    // Thick plush drifted pillow across full roof & rounded apex crest
    const baseThick = 0.018 + 0.006 * Math.sin(ux * Math.PI) + 0.004 * Math.exp(-ux * ux * 16.0);
    // Subtle melt dip immediately around the warm chimney base (never exposing timber)
    const dChim = Math.hypot(x - chimX, z - chimZ);
    const chimMelt = Math.exp(-(dChim * dChim) / (0.025 * 0.025)) * 0.006;

    const thick = Math.max(0.007, (baseThick + drift + scallop - chimMelt) * (0.45 + 0.55 * edgePillows));
    // Gentle overhanging snow curl at the eaves
    const droop = Math.pow(ux, 5.0) * 0.004;
    return roofBaseY(x) + thick - droop;
  };

  const botSurface = (x, z) => {
    const ux = Math.abs(x) / halfSpanX;
    const droop = Math.pow(ux, 5.0) * 0.005;
    return roofBaseY(x) - 0.002 - droop;
  };

  const positions = [];
  const uvs = [];
  const indices = [];

  const stride = nx + 1;
  // Top surface vertices: 0 .. (nz+1)*(nx+1)-1
  for (let iz = 0; iz <= nz; iz++) {
    const vz = iz / nz;
    const zBase = (vz * 2 - 1) * halfSpanZ;
    for (let ix = 0; ix <= nx; ix++) {
      const vx = ix / nx;
      const xBase = (vx * 2 - 1) * halfSpanX;
      // Subtle organic wavy eaves edge along X
      const eavesWave = (Math.abs(vx * 2 - 1) > 0.75)
        ? Math.sign(xBase) * fbm2D(zBase * 24.0 + 1.3, xBase * 8.0, 2) * 0.0065
        : 0;
      const x = xBase + eavesWave;
      const z = zBase;
      positions.push(x, topSurface(x, z), z);
      uvs.push(vx, vz);
    }
  }
  const topCount = (nz + 1) * stride;

  // Bottom surface vertices: topCount .. 2*topCount-1
  for (let iz = 0; iz <= nz; iz++) {
    const vz = iz / nz;
    const zBase = (vz * 2 - 1) * halfSpanZ;
    for (let ix = 0; ix <= nx; ix++) {
      const vx = ix / nx;
      const xBase = (vx * 2 - 1) * halfSpanX;
      const eavesWave = (Math.abs(vx * 2 - 1) > 0.75)
        ? Math.sign(xBase) * fbm2D(zBase * 24.0 + 1.3, xBase * 8.0, 2) * 0.0065
        : 0;
      const x = xBase + eavesWave;
      const z = zBase;
      positions.push(x, botSurface(x, z), z);
      uvs.push(vx, vz);
    }
  }

  // Top surface triangles (+Y outward)
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const a = iz * stride + ix;
      const b = a + 1;
      const c = a + stride + 1;
      const d = a + stride;
      indices.push(a, d, b, b, d, c);
    }
  }
  // Bottom surface triangles (-Y outward)
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const a = topCount + iz * stride + ix;
      const b = a + 1;
      const c = a + stride + 1;
      const d = a + stride;
      indices.push(a, b, d, b, c, d);
    }
  }
  // Stitch all 4 perimeter skirts so the snow blanket is a clean watertight volume
  // Front (iz = nz) & Back (iz = 0)
  for (let ix = 0; ix < nx; ix++) {
    // iz = 0 (-Z edge)
    const t0 = ix, t1 = ix + 1;
    const b0 = topCount + t0, b1 = topCount + t1;
    indices.push(t0, t1, b0, t1, b1, b0);
    // iz = nz (+Z edge)
    const tf0 = nz * stride + ix, tf1 = tf0 + 1;
    const bf0 = topCount + tf0, bf1 = topCount + tf1;
    indices.push(tf0, bf0, tf1, tf1, bf0, bf1);
  }
  // Left (ix = 0) & Right (ix = nx) eaves
  for (let iz = 0; iz < nz; iz++) {
    // ix = 0 (-X edge)
    const tl0 = iz * stride, tl1 = (iz + 1) * stride;
    const bl0 = topCount + tl0, bl1 = topCount + tl1;
    indices.push(tl0, bl0, tl1, tl1, bl0, bl1);
    // ix = nx (+X edge)
    const tr0 = iz * stride + nx, tr1 = (iz + 1) * stride + nx;
    const br0 = topCount + tr0, br1 = topCount + tr1;
    indices.push(tr0, tr1, br0, tr1, br1, br0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Build the storybook lit alpine cottage, vintage wrought-iron street lantern,
 * rustic snow-capped wooden fence, and rising chimney smoke wisps.
 */
export function buildVillage({ snowHeight, layout }) {
  const group = new THREE.Group();
  const { cottagePos, lanternPos } = layout;

  const footprints = [];
  const snowPiles = [];
  const warmSpots = [];

  // Buckets for clean merging (minimizes draw calls)
  const plasterGeos = [];
  const timberGeos = [];
  const stoneGeos = [];
  const snowRoofGeos = [];
  const cottageWindowGeos = [];
  const lanternGlassGeos = [];
  const ironGeos = [];
  const accentRedGeos = [];
  const wreathGreenGeos = [];

  // ===========================================================================
  // 1. Storybook Lit Alpine Cottage
  // ===========================================================================
  const cx = cottagePos.x;
  const cz = cottagePos.z;
  const cy = snowHeight(cx, cz) - 0.012;
  // Face toward front-right (visible in hero front view & charming from all angles)
  const cottageRotY = 0.74;
  const cMat = new THREE.Matrix4().compose(
    new THREE.Vector3(cx, cy, cz),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, cottageRotY, 0)),
    new THREE.Vector3(1, 1, 1)
  );
  const pushCottage = (bucket, geo) => {
    geo.applyMatrix4(cMat);
    bucket.push(geo);
  };

  const W = 0.185; // cottage width (X)
  const D = 0.155; // cottage depth (Z)
  const H = 0.115; // lower wall height
  const gableH = 0.095; // roof triangle height

  // Alpine cobblestone foundation plinth + warm stucco lower body + triangular gable ends
  const plinth = new RoundedBoxGeometry(W + 0.014, 0.024, D + 0.014, 2, 0.004);
  plinth.translate(0, 0.011, 0);
  pushCottage(stoneGeos, plinth);

  const walls = new RoundedBoxGeometry(W, H, D, 2, 0.004);
  walls.translate(0, H * 0.5 + 0.012, 0);
  pushCottage(plasterGeos, walls);

  const gable = createGableWallGeo(W - 0.004, gableH, D - 0.004);
  gable.translate(0, H + 0.010, 0);
  pushCottage(plasterGeos, gable);

  // Dark Alpine Timber Framing (corner posts, horizontal belt beam, half-timber gable braces)
  const postT = 0.011;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const post = new THREE.BoxGeometry(postT, H + 0.008, postT);
      post.translate(sx * (W * 0.5 - 0.002), H * 0.5 + 0.012, sz * (D * 0.5 - 0.002));
      pushCottage(timberGeos, post);
    }
  }
  const beltBeam = new THREE.BoxGeometry(W + 0.008, 0.010, D + 0.008);
  beltBeam.translate(0, H + 0.010, 0);
  pushCottage(timberGeos, beltBeam);

  // Half-timber alpine gable struts (front & back gables) + decorative roof ridge beams
  for (const sz of [-1, 1]) {
    const gz = sz * (D * 0.5 - 0.001);
    const kingPost = new THREE.BoxGeometry(0.008, gableH - 0.012, 0.007);
    kingPost.translate(0, H + 0.012 + gableH * 0.48, gz);
    pushCottage(timberGeos, kingPost);
    for (const sx of [-1, 1]) {
      const brace = new THREE.BoxGeometry(0.0065, 0.052, 0.006);
      brace.rotateZ(sx * 0.62);
      brace.translate(sx * 0.036, H + 0.036, gz);
      pushCottage(timberGeos, brace);
    }
  }
  // Exposed timber eaves rafters & ridge purlin peeking under the drifted snow
  const ridgePurlin = new THREE.BoxGeometry(0.010, 0.012, D + 0.056);
  ridgePurlin.translate(0, H + gableH + 0.006, 0);
  pushCottage(timberGeos, ridgePurlin);

  // Timber roof underside boards + organically drifted roof snow blanket + varied icicles
  const slopeLen = Math.hypot(W * 0.5 + 0.028, gableH + 0.018);
  const slopeAngle = Math.atan2(gableH, W * 0.5);
  for (const sx of [-1, 1]) {
    // Timber roof underside / eaves
    const board = new RoundedBoxGeometry(slopeLen, 0.011, D + 0.044, 2, 0.003);
    board.rotateZ(-sx * slopeAngle);
    board.translate(sx * (W * 0.25 + 0.009), H + 0.012 + gableH * 0.5 - 0.002, 0);
    pushCottage(timberGeos, board);

    // Exposed decorative eaves brackets along front/back overhangs
    for (const sz of [-1, 1]) {
      const bracket = new THREE.BoxGeometry(0.007, 0.012, 0.018);
      bracket.translate(sx * (W * 0.36), H + gableH * 0.30, sz * (D * 0.5 + 0.012));
      pushCottage(timberGeos, bracket);
    }

    // Delicate varied snow/ice icicles along overhanging roof eaves
    for (let k = 0; k < 7; k++) {
      const iz = -D * 0.46 + (k / 6) * D * 0.92;
      const ilen = 0.012 + (((k * 11 + (sx > 0 ? 3 : 0)) % 4) * 0.0045);
      const icicle = new THREE.ConeGeometry(0.0028, ilen, 5);
      icicle.rotateX(Math.PI);
      icicle.translate(sx * (W * 0.5 + 0.021), H + 0.001 - ilen * 0.42, iz);
      pushCottage(snowRoofGeos, icicle);
    }
  }

  // Single continuous fbm-drifted roof snow blanket (no plank/cylinder ridge seam!)
  const chimX = 0.042;
  const chimZ = -0.028;
  const driftedRoofSnow = createDriftedRoofSnowGeo({ W, D, H, gableH, chimX, chimZ });
  pushCottage(snowRoofGeos, driftedRoofSnow);

  // Nicer alpine stone chimney: tapered masonry stack + corbeled stone crown + iron flue pot + open snow collar
  const chimBaseY = H + gableH * 0.62;
  const chimStack = new THREE.CylinderGeometry(0.019, 0.024, 0.082, 4);
  chimStack.rotateY(Math.PI / 4);
  chimStack.translate(chimX, chimBaseY + 0.041, chimZ);
  pushCottage(stoneGeos, chimStack);

  const chimCorbel1 = new RoundedBoxGeometry(0.036, 0.009, 0.036, 2, 0.0025);
  chimCorbel1.translate(chimX, chimBaseY + 0.078, chimZ);
  pushCottage(stoneGeos, chimCorbel1);

  const chimCorbel2 = new RoundedBoxGeometry(0.041, 0.008, 0.041, 2, 0.0025);
  chimCorbel2.translate(chimX, chimBaseY + 0.086, chimZ);
  pushCottage(stoneGeos, chimCorbel2);

  // Dark iron/terracotta flue pot poking out of the snow-rimmed chimney crown
  const fluePot = new THREE.CylinderGeometry(0.0095, 0.0115, 0.020, 8);
  fluePot.translate(chimX, chimBaseY + 0.097, chimZ);
  pushCottage(ironGeos, fluePot);

  const flueRim = new THREE.TorusGeometry(0.0098, 0.0020, 6, 10);
  flueRim.rotateX(Math.PI / 2);
  flueRim.translate(chimX, chimBaseY + 0.106, chimZ);
  pushCottage(ironGeos, flueRim);

  // Ring-drifted snow collar around the chimney crown (leaving the warm flue pot clear!)
  const chimSnowRing = new THREE.TorusGeometry(0.0165, 0.0062, 7, 12);
  chimSnowRing.rotateX(Math.PI / 2);
  chimSnowRing.scale(1.12, 0.85, 1.12);
  chimSnowRing.translate(chimX, chimBaseY + 0.091, chimZ);
  pushCottage(snowRoofGeos, chimSnowRing);

  // Ornament-local position right at the top of the chimney flue pot for rising smoke wisps
  const chimneyTopPos = new THREE.Vector3(chimX, chimBaseY + 0.110, chimZ).applyMatrix4(cMat);

  // Recessed Warm Glowing Multi-Pane Windows (with shutters on main windows!)
  const addWindow = (wx, wy, wz, ww, wh, rotY = 0, withShutters = false) => {
    const wm = new THREE.Matrix4().compose(
      new THREE.Vector3(wx, wy, wz),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rotY, 0)),
      new THREE.Vector3(1, 1, 1)
    );
    const place = (bucket, geo) => {
      geo.applyMatrix4(wm);
      pushCottage(bucket, geo);
    };

    // Warm recessed window glass pane (clean [0,1] UV on front face for frost border + hearth gradient)
    const pane = new THREE.PlaneGeometry(ww, wh);
    pane.translate(0, 0, 0.002);
    place(cottageWindowGeos, pane);

    // Outer wooden frame + sill + cross mullions
    const ft = 0.005;
    const topF = new THREE.BoxGeometry(ww + ft * 2, ft, 0.010);
    topF.translate(0, wh * 0.5 + ft * 0.4, 0.002);
    const botF = new THREE.BoxGeometry(ww + ft * 3, ft * 1.3, 0.015);
    botF.translate(0, -wh * 0.5 - ft * 0.5, 0.0045);
    const leftF = new THREE.BoxGeometry(ft, wh + ft, 0.010);
    leftF.translate(-ww * 0.5 - ft * 0.4, 0, 0.002);
    const rightF = new THREE.BoxGeometry(ft, wh + ft, 0.010);
    rightF.translate(ww * 0.5 + ft * 0.4, 0, 0.002);
    const mulV = new THREE.BoxGeometry(ft * 0.62, wh, 0.0085);
    mulV.translate(0, 0, 0.003);
    const mulH = new THREE.BoxGeometry(ww, ft * 0.62, 0.0085);
    mulH.translate(0, 0, 0.003);
    place(timberGeos, topF);
    place(timberGeos, botF);
    place(timberGeos, leftF);
    place(timberGeos, rightF);
    place(timberGeos, mulV);
    place(timberGeos, mulH);

    // Festive painted alpine shutters flanking ground-floor windows
    if (withShutters) {
      const shW = ww * 0.34;
      for (const sSide of [-1, 1]) {
        const shutter = new RoundedBoxGeometry(shW, wh + ft * 0.8, 0.0045, 2, 0.0012);
        shutter.rotateY(-sSide * 0.14);
        shutter.translate(sSide * (ww * 0.5 + ft + shW * 0.46), 0, 0.005);
        place(accentRedGeos, shutter);
      }
    }

    // Soft pillow of snow on window sill
    const sillSnow = new RoundedBoxGeometry(ww + ft * 2.5, 0.0065, 0.013, 2, 0.0032);
    sillSnow.translate(0, -wh * 0.5 - ft * 0.05, 0.0085);
    place(snowRoofGeos, sillSnow);
  };

  // Front window (beside door) + front gable attic window
  addWindow(-0.044, 0.068, D * 0.5 + 0.001, 0.038, 0.042, 0, true);
  addWindow(0.0, H + 0.048, D * 0.5 + 0.001, 0.030, 0.030, 0, false);
  // Right side window (faces toward tree & front-right viewer!)
  addWindow(W * 0.5 + 0.001, 0.068, 0.0, 0.046, 0.042, Math.PI / 2, true);
  // Left side window (visible when bauble spins around!)
  addWindow(-W * 0.5 - 0.001, 0.068, 0.0, 0.044, 0.042, -Math.PI / 2, true);
  // Back window so the rear of the cottage glows warmly too during 360 spin
  addWindow(0.0, 0.068, -D * 0.5 - 0.001, 0.046, 0.042, Math.PI, false);

  // Cozy Rustic Front Door + Stone Step + Tiny Firewood Stack + Evergreen Wreath + Red Bow
  const door = new RoundedBoxGeometry(0.040, 0.068, 0.010, 2, 0.003);
  door.translate(0.036, 0.048, D * 0.5 + 0.002);
  pushCottage(timberGeos, door);

  const step = new RoundedBoxGeometry(0.054, 0.013, 0.028, 2, 0.004);
  step.translate(0.036, 0.009, D * 0.5 + 0.015);
  pushCottage(stoneGeos, step);

  // Tiny stacked split firewood logs tucked neatly beside the right-front corner
  const logOffsets = [
    [0.072, 0.016, 0], [0.081, 0.016, 0.002], [0.0765, 0.023, -0.001]
  ];
  for (const [lxOff, lyOff, lzOff] of logOffsets) {
    const log = new THREE.CylinderGeometry(0.0042, 0.0044, 0.026, 6);
    log.rotateX(Math.PI / 2);
    log.translate(lxOff, lyOff, D * 0.5 + 0.012 + lzOff);
    pushCottage(timberGeos, log);
  }

  // Miniature wreath hanging on the front door
  const wreath = new THREE.TorusGeometry(0.011, 0.0038, 6, 12);
  wreath.translate(0.036, 0.060, D * 0.5 + 0.010);
  pushCottage(wreathGreenGeos, wreath);

  const doorBow = createRibbonBowGeometry();
  doorBow.scale(0.016, 0.016, 0.016);
  doorBow.translate(0.036, 0.070, D * 0.5 + 0.012);
  pushCottage(accentRedGeos, doorBow);

  // Cottage footprints & warm hearth glow baked onto nearby snow
  footprints.push({ x: cx, z: cz, r: 0.14, strength: 0.55 });
  snowPiles.push({ x: cx, z: cz, r: 0.125, h: 0.011, w: 0.042 });
  // Front/side glow pools on the snow around cottage windows (soft & natural)
  const frontWorld = new THREE.Vector3(0.0, 0, D * 0.5 + 0.05).applyMatrix4(cMat);
  const rightWorld = new THREE.Vector3(W * 0.5 + 0.05, 0, 0).applyMatrix4(cMat);
  warmSpots.push(
    { x: frontWorld.x, z: frontWorld.z, r: 0.13, color: [0.22, 0.11, 0.01], strength: 0.42 },
    { x: rightWorld.x, z: rightWorld.z, r: 0.11, color: [0.18, 0.09, 0.01], strength: 0.34 }
  );

  // ===========================================================================
  // 2. Vintage Miniature Street Lantern
  // ===========================================================================
  const lx = lanternPos.x;
  const lz = lanternPos.z;
  const ly = snowHeight(lx, lz) - 0.006;
  const lMat = new THREE.Matrix4().makeTranslation(lx, ly, lz);
  const pushLantern = (bucket, geo) => {
    geo.applyMatrix4(lMat);
    bucket.push(geo);
  };

  // Pedestal base + slender tapered lamppost + ladder crossbar
  const ped = new THREE.CylinderGeometry(0.011, 0.019, 0.038, 8);
  ped.translate(0, 0.019, 0);
  pushLantern(ironGeos, ped);

  const post = new THREE.CylinderGeometry(0.0052, 0.0085, 0.175, 8);
  post.translate(0, 0.038 + 0.0875, 0);
  pushLantern(ironGeos, post);

  const collar = new THREE.TorusGeometry(0.0085, 0.0026, 6, 12);
  collar.rotateX(Math.PI / 2);
  collar.translate(0, 0.178, 0);
  pushLantern(ironGeos, collar);

  const crossbar = new THREE.CylinderGeometry(0.0022, 0.0022, 0.042, 6);
  crossbar.rotateZ(Math.PI / 2);
  crossbar.translate(0, 0.194, 0);
  pushLantern(ironGeos, crossbar);

  // Hexagonal lantern head: lower base plate, 6 corner struts, glowing glass core, peaked hood + finial
  const headBase = new THREE.CylinderGeometry(0.018, 0.011, 0.010, 6);
  headBase.translate(0, 0.214, 0);
  pushLantern(ironGeos, headBase);

  const glassCore = new THREE.CylinderGeometry(0.018, 0.013, 0.040, 6);
  glassCore.translate(0, 0.238, 0);
  pushLantern(lanternGlassGeos, glassCore);

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const strut = new THREE.CylinderGeometry(0.0018, 0.0016, 0.042, 4);
    strut.translate(Math.cos(a) * 0.0175, 0.238, Math.sin(a) * 0.0175);
    pushLantern(ironGeos, strut);
  }

  const hood = new THREE.ConeGeometry(0.026, 0.024, 6);
  hood.translate(0, 0.268, 0);
  pushLantern(ironGeos, hood);

  const finial = new THREE.SphereGeometry(0.0055, 8, 6);
  finial.translate(0, 0.282, 0);
  pushLantern(ironGeos, finial);

  // Cute snow tuft resting on the lantern hood
  const lanternSnow = new THREE.ConeGeometry(0.024, 0.015, 8);
  lanternSnow.translate(0, 0.272, 0);
  pushLantern(snowRoofGeos, lanternSnow);

  // Festive crimson velvet bow tied below the lantern crossbar
  const lBow = createRibbonBowGeometry();
  lBow.scale(0.028, 0.028, 0.028);
  lBow.rotateY(0.75);
  lBow.translate(0.006, 0.184, 0.006);
  pushLantern(accentRedGeos, lBow);

  footprints.push({ x: lx, z: lz, r: 0.045, strength: 0.35 });
  snowPiles.push({ x: lx, z: lz, r: 0.026, h: 0.006, w: 0.022 });
  warmSpots.push({ x: lx, z: lz, r: 0.16, color: [0.20, 0.10, 0.02], strength: 0.36 });

  // ===========================================================================
  // 3. Short Curved Rustic Split-Rail Fence (along snow bank beside cottage)
  // ===========================================================================
  const fenceAngles = [2.68, 2.86, 3.04, 3.22];
  const fenceR = 0.60;
  const postPositions = [];
  for (let i = 0; i < fenceAngles.length; i++) {
    const a = fenceAngles[i];
    const px = Math.cos(a) * fenceR;
    const pz = Math.sin(a) * fenceR;
    const py = snowHeight(px, pz) - 0.008;
    postPositions.push(new THREE.Vector3(px, py, pz));

    const fp = new RoundedBoxGeometry(0.014, 0.068, 0.014, 2, 0.003);
    fp.rotateY(-a);
    fp.translate(px, py + 0.032, pz);
    timberGeos.push(fp);

    // Little snow cap on each fence post
    const cap = new THREE.SphereGeometry(0.010, 8, 6);
    cap.scale(1.0, 0.65, 1.0);
    cap.translate(px, py + 0.067, pz);
    snowRoofGeos.push(cap);

    footprints.push({ x: px, z: pz, r: 0.026, strength: 0.25 });
  }
  for (let i = 0; i < postPositions.length - 1; i++) {
    const p0 = postPositions[i];
    const p1 = postPositions[i + 1];
    const mid = p0.clone().add(p1).multiplyScalar(0.5);
    const len = p0.distanceTo(p1);
    const yaw = Math.atan2(p1.x - p0.x, p1.z - p0.z);
    for (const hOff of [0.026, 0.048]) {
      const rail = new RoundedBoxGeometry(0.008, 0.009, len + 0.006, 2, 0.002);
      rail.rotateY(yaw);
      rail.translate(mid.x, mid.y + hOff, mid.z);
      timberGeos.push(rail);
    }
  }

  // ===========================================================================
  // Create Merged Meshes & TSL Materials (9 draw calls incl. smoke sprites)
  // ===========================================================================

  // 1. Warm alpine cottage stucco walls (hand-troweled plaster bump relief + soft foundation grounding)
  const plasterMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0.0 });
  const stuccoCoarse = mx_noise_float(positionLocal.mul(65.0)).mul(0.5).add(0.5);
  const stuccoFine = mx_noise_float(positionLocal.mul(185.0)).mul(0.5).add(0.5);
  const stuccoHeight = stuccoCoarse.mul(0.62).add(stuccoFine.mul(0.38));
  const wallGroundAO = tslSmoothstep(float(cy + 0.01), float(cy + 0.065), positionLocal.y).mul(0.18).add(0.82);
  plasterMat.colorNode = mix(vec3(0.73, 0.63, 0.51), vec3(0.89, 0.81, 0.69), stuccoHeight).mul(wallGroundAO);
  plasterMat.roughnessNode = mix(float(0.82), float(0.95), stuccoFine);
  plasterMat.normalNode = bumpMap(stuccoHeight, float(0.009));
  const plasterMesh = new THREE.Mesh(safeMerge(plasterGeos, false), plasterMat);
  for (const g of plasterGeos) g.dispose();
  plasterMesh.name = 'cottage-walls';
  group.add(plasterMesh);

  // 2. Dark weathered alpine timber (wood-grain bump relief + aged walnut grain)
  const timberMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.84, metalness: 0.0 });
  const timberGrain = mx_noise_float(positionLocal.mul(vec3(52.0, 145.0, 52.0))).mul(0.5).add(0.5);
  const timberKnot = mx_noise_float(positionLocal.mul(26.0)).mul(0.5).add(0.5);
  const timberRelief = timberGrain.mul(0.68).add(timberKnot.mul(0.32));
  timberMat.colorNode = mix(vec3(0.08, 0.040, 0.020), vec3(0.22, 0.115, 0.058), timberRelief);
  timberMat.roughnessNode = mix(float(0.76), float(0.92), timberGrain);
  timberMat.normalNode = bumpMap(timberRelief, float(0.011));
  const timberMesh = new THREE.Mesh(safeMerge(timberGeos, false), timberMat);
  for (const g of timberGeos) g.dispose();
  timberMesh.name = 'village-timber';
  group.add(timberMesh);

  // 3. Alpine cobblestone masonry (plinth, doorstep & tapered chimney stack)
  const stoneMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0.0 });
  const stoneCells = mx_worley_noise_float(positionLocal.mul(vec3(78.0, 115.0, 78.0)));
  const stoneGrain = mx_noise_float(positionLocal.mul(160.0)).mul(0.5).add(0.5);
  const mortarMask = tslSmoothstep(float(0.68), float(0.86), stoneCells);
  const stoneBase = mix(vec3(0.28, 0.25, 0.23), vec3(0.46, 0.41, 0.37), stoneGrain);
  stoneMat.colorNode = mix(stoneBase, vec3(0.18, 0.16, 0.15), mortarMask.mul(0.65));
  stoneMat.roughnessNode = mix(float(0.82), float(0.96), mortarMask);
  stoneMat.normalNode = bumpMap(float(1.0).sub(stoneCells).mul(0.7).add(stoneGrain.mul(0.3)), float(0.014));
  const stoneMesh = new THREE.Mesh(safeMerge(stoneGeos, false), stoneMat);
  for (const g of stoneGeos) g.dispose();
  stoneMesh.name = 'cottage-stone';
  group.add(stoneMesh);

  // 4. Drifted soft snow blankets on roof, chimney collar, lantern hood & fence posts
  const roofSnowMat = new THREE.MeshPhysicalNodeMaterial({
    color: 0xf4f7fc,
    roughness: 0.72,
    sheen: 0.65,
    sheenColor: new THREE.Color(0.84, 0.90, 1.0),
    sheenRoughness: 0.55
  });
  const roofSnowN = mx_noise_float(positionLocal.mul(65.0)).mul(0.55)
    .add(mx_noise_float(positionLocal.mul(165.0)).mul(0.45));
  roofSnowMat.normalNode = bumpMap(roofSnowN, float(0.008));
  roofSnowMat.colorNode = mix(vec3(0.90, 0.93, 0.98), vec3(1.0, 0.995, 0.99), roofSnowN.mul(0.5).add(0.5));
  const roofSnowMesh = new THREE.Mesh(safeMerge(snowRoofGeos, false), roofSnowMat);
  for (const g of snowRoofGeos) g.dispose();
  roofSnowMesh.name = 'village-snow';
  group.add(roofSnowMesh);

  // 5. Cottage window glass: warm hearth interior gradient + delicate frosted pane border
  const cottageWindowMat = new THREE.MeshBasicNodeMaterial();
  const winUV = uv();
  const wFlicker = sin(uSmokeTime.mul(rad(3.4))).mul(0.07).add(sin(uSmokeTime.mul(rad(7.3)).add(1.4)).mul(0.035)).add(1.0);
  // Distance from nearest pane edge (0 at frame, 0.5 at center) perturbed by fine frost crystals
  const edgeD = min(min(winUV.x, float(1.0).sub(winUV.x)), min(winUV.y, float(1.0).sub(winUV.y)));
  const frostNoise = mx_noise_float(positionLocal.mul(165.0)).mul(0.5).add(0.5);
  const frostBorder = tslSmoothstep(float(0.19), float(0.04), edgeD.sub(frostNoise.mul(0.065)));
  // Warm vertical interior gradient: glowing deep amber hearth at bottom -> soft golden candlelight -> cozy dimmed ceiling at top
  const vGrad = winUV.y;
  const hearthLow = vec3(1.0, 0.44, 0.10);
  const candleMid = vec3(1.0, 0.80, 0.40);
  const roomTop = vec3(0.72, 0.42, 0.16);
  const interiorGrad = mix(
    mix(hearthLow, candleMid, tslSmoothstep(float(0.08), float(0.58), vGrad)),
    roomTop,
    tslSmoothstep(float(0.62), float(0.96), vGrad)
  );
  // Subtle organic interior warmth/curtain texture + center luminance boost
  const centerWarmth = tslSmoothstep(float(0.02), float(0.32), edgeD).mul(0.35).add(0.65);
  const innerShimmer = mx_noise_float(positionLocal.mul(48.0).add(drift(uSmokeTime, 0.25))).mul(0.12).add(0.94);
  const litInterior = interiorGrad.mul(centerWarmth).mul(innerShimmer).mul(wFlicker).mul(2.55);
  // Cool ice-frosted glass rim dimly backlit by the cozy room
  const frostedPaneCol = mix(vec3(0.76, 0.84, 0.96), vec3(0.98, 0.82, 0.58), frostNoise.mul(0.45)).mul(0.72);
  cottageWindowMat.colorNode = mix(litInterior, frostedPaneCol, frostBorder.mul(0.82));
  const cottageWindowMesh = new THREE.Mesh(safeMerge(cottageWindowGeos, false), cottageWindowMat);
  for (const g of cottageWindowGeos) g.dispose();
  cottageWindowMesh.name = 'cottage-windows';
  group.add(cottageWindowMesh);

  // 6. Vintage street lantern glowing glass core (warm incandescent core + slight frosted top/bottom trim)
  const lanternGlassMat = new THREE.MeshBasicNodeMaterial();
  const lUV = uv();
  const lFlicker = sin(uSmokeTime.mul(rad(3.9)).add(0.8)).mul(0.075).add(sin(uSmokeTime.mul(rad(8.6)).add(2.1)).mul(0.04)).add(1.0);
  const lCore = tslSmoothstep(float(0.48), float(0.06), lUV.y.sub(0.5).abs());
  const lWarm = mix(vec3(0.96, 0.62, 0.24), vec3(1.0, 0.88, 0.54), lCore);
  lanternGlassMat.colorNode = lWarm.mul(lFlicker).mul(mix(float(1.65), float(2.85), lCore));
  const lanternGlassMesh = new THREE.Mesh(safeMerge(lanternGlassGeos, false), lanternGlassMat);
  for (const g of lanternGlassGeos) g.dispose();
  lanternGlassMesh.name = 'street-lantern-glass';
  group.add(lanternGlassMesh);

  // 7. Antique dark wrought iron (street lantern + chimney flue)
  const ironMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color(0.08, 0.075, 0.07),
    metalness: 0.85,
    roughness: 0.36
  });
  const ironMesh = new THREE.Mesh(safeMerge(ironGeos, false), ironMat);
  for (const g of ironGeos) g.dispose();
  ironMesh.name = 'street-lantern-iron';
  group.add(ironMesh);

  // 8. Festive crimson bows & cottage window shutters
  const redVelvetMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color(0.54, 0.012, 0.022),
    roughness: 0.64,
    sheen: 0.85,
    sheenColor: new THREE.Color(1.0, 0.36, 0.30)
  });
  const redAccMesh = new THREE.Mesh(safeMerge(accentRedGeos, false), redVelvetMat);
  for (const g of accentRedGeos) g.dispose();
  redAccMesh.name = 'village-red-accents';
  group.add(redAccMesh);

  // 9. Evergreen door wreath
  const wreathMat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color(0.03, 0.16, 0.05),
    roughness: 0.78
  });
  const wreathMesh = new THREE.Mesh(safeMerge(wreathGreenGeos, false), wreathMat);
  for (const g of wreathGreenGeos) g.dispose();
  wreathMesh.name = 'cottage-wreath';
  group.add(wreathMesh);

  // ===========================================================================
  // 4. Soft Chimney Smoke Wisps (26 instanced TSL billboards, curl rising path)
  // ===========================================================================
  const SMOKE_COUNT = 26;
  const smokeMat = new THREE.SpriteNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending
  });
  const sIdx = instanceIndex.toFloat();
  const sSeed = hash(sIdx.add(3.71));
  const sSeed2 = hash(sIdx.add(19.13));
  // Smooth continuous rising lifecycle 0 (at flue) -> 1 (dissipated ~0.25m up)
  const age = fract(sIdx.div(float(SMOKE_COUNT)).add(uSmokeTime.mul(cyc(0.105))));
  const shakeAmt = tslSmoothstep(float(0.25), float(2.1), uSmokeShake);
  // Curl-noise rising trajectory in ornament-local space (gently curving inward from glass)
  const curlInput = vec3(
    age.mul(2.4).add(sSeed.mul(3.1)),
    sSeed2.mul(5.0),
    sIdx.mul(0.37)
  ).add(drift(uSmokeTime, 0.22, 'y', 'z'));
  const curlVec = mx_noise_vec3(curlInput);
  const driftSpread = pow(age, float(1.15)).mul(float(0.044).add(shakeAmt.mul(0.055)));
  const breezeDrift = vec3(float(0.036), float(0.0), float(0.022)).mul(pow(age, float(1.35)));
  const riseY = age.mul(float(0.24)).add(curlVec.y.mul(0.012).mul(age));
  const smokeOrigin = vec3(float(chimneyTopPos.x), float(chimneyTopPos.y), float(chimneyTopPos.z));
  smokeMat.positionNode = smokeOrigin.add(vec3(
    curlVec.x.mul(driftSpread).add(breezeDrift.x),
    riseY,
    curlVec.z.mul(driftSpread).add(breezeDrift.z)
  ));
  // Wisps expand softly as they rise & disperse wider when shaken
  const puffScale = mix(float(0.015), float(0.068), pow(age, float(0.72)))
    .mul(float(0.84).add(sSeed.mul(0.32)))
    .mul(float(1.0).add(shakeAmt.mul(0.45)));
  smokeMat.scaleNode = vec2(puffScale, puffScale);
  smokeMat.rotationNode = sSeed.mul(6.2831).add(age.mul(1.6).mul(mix(float(-1.0), float(1.0), sSeed2)));

  // Soft wispy organic smoke puff alpha + warm-to-cool tint
  const sUV = uv().sub(0.5);
  const sDist = length(sUV);
  const wispNoise = mx_noise_float(vec3(sUV.x.mul(4.5), sUV.y.mul(4.5), sSeed.mul(11.0).add(age.mul(1.8)))).mul(0.5).add(0.5);
  const radialSoft = tslSmoothstep(float(0.49), float(0.06), sDist.add(wispNoise.sub(0.5).mul(0.14)));
  const softPuff = pow(radialSoft, float(1.65));
  const lifeFade = tslSmoothstep(float(0.0), float(0.14), age).mul(tslSmoothstep(float(1.0), float(0.36), age));
  // Disperse/fade gracefully when the globe is shaken
  const calmFade = float(1.0).sub(shakeAmt.mul(0.92));
  smokeMat.colorNode = mix(vec3(0.96, 0.89, 0.80), vec3(0.78, 0.82, 0.90), tslSmoothstep(float(0.05), float(0.75), age));
  smokeMat.opacityNode = softPuff.mul(lifeFade).mul(calmFade).mul(0.24);

  const smokeSprites = new THREE.Sprite(smokeMat);
  smokeSprites.count = SMOKE_COUNT;
  smokeSprites.frustumCulled = false;
  smokeSprites.name = 'chimney-smoke';
  group.add(smokeSprites);

  return {
    group,
    footprints,
    snowPiles,
    warmSpots,
    chimneyTopPos,
    lanternLightPos: new THREE.Vector3(lx, ly + 0.24, lz),
    cottageLightPos: new THREE.Vector3(frontWorld.x, cy + 0.08, frontWorld.z)
  };
}
