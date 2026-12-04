import * as THREE from 'three/webgpu';
import {
  vec2, vec3, float, mix, smoothstep as tslSmoothstep,
  uv, fract, abs, length, positionLocal, normalLocal, normalize, mx_noise_float
} from 'three/tsl';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { safeMerge, createRibbonBowGeometry, buildTaperedBranchGeo } from './utils.js';
import { createBaubleCapGeometry } from './tree.js';

/**
 * Create 4 procedural TSL Christmas wrapping paper materials (with metallic foil details).
 */
function createWrappingMaterials() {
  // 0: Crimson satin paper with diagonal metallic gold foil pinstripes
  const crimsonStripe = new THREE.MeshPhysicalNodeMaterial({
    roughness: 0.34,
    metalness: 0.05,
    clearcoat: 0.55,
    clearcoatRoughness: 0.16
  });
  {
    const diag = fract(uv().x.mul(7.0).add(uv().y.mul(7.0)));
    const thinGold = tslSmoothstep(float(0.09), float(0.055), abs(diag.sub(0.5)));
    const subtleBand = tslSmoothstep(float(0.28), float(0.24), abs(diag.sub(0.5)));
    const paperGrain = mx_noise_float(positionLocal.mul(140.0)).mul(0.04);
    const baseRed = mix(vec3(0.52, 0.008, 0.018), vec3(0.38, 0.004, 0.014), subtleBand).add(paperGrain);
    const goldFoil = vec3(0.98, 0.74, 0.28);
    crimsonStripe.colorNode = mix(baseRed, goldFoil, thinGold);
    crimsonStripe.metalnessNode = mix(float(0.04), float(0.92), thinGold);
    crimsonStripe.roughnessNode = mix(float(0.36), float(0.16), thinGold);
  }

  // 1: Warm ivory cotton paper with shimmering metallic gold foil polka dots
  const ivoryDots = new THREE.MeshPhysicalNodeMaterial({
    roughness: 0.65,
    metalness: 0.0,
    sheen: 0.25,
    sheenColor: new THREE.Color(1.0, 0.96, 0.90)
  });
  {
    const grid = uv().mul(6.5);
    const cellUV = fract(grid).sub(0.5);
    const d = length(cellUV);
    const dotMask = tslSmoothstep(float(0.165), float(0.125), d);
    const fiber = mx_noise_float(positionLocal.mul(180.0)).mul(0.03);
    const ivory = vec3(0.92, 0.88, 0.82).add(fiber);
    const gold = vec3(1.0, 0.76, 0.30);
    ivoryDots.colorNode = mix(ivory, gold, dotMask);
    ivoryDots.metalnessNode = mix(float(0.0), float(0.95), dotMask);
    ivoryDots.roughnessNode = mix(float(0.68), float(0.18), dotMask);
  }

  // 2: Deep burgundy & evergreen holiday tartan plaid
  const tartan = new THREE.MeshPhysicalNodeMaterial({
    roughness: 0.56,
    metalness: 0.0,
    sheen: 0.35,
    sheenColor: new THREE.Color(0.55, 0.14, 0.16)
  });
  {
    const gx = fract(uv().x.mul(4.0));
    const gy = fract(uv().y.mul(4.0));
    const greenX = tslSmoothstep(float(0.24), float(0.20), abs(gx.sub(0.5)));
    const greenY = tslSmoothstep(float(0.24), float(0.20), abs(gy.sub(0.5)));
    const goldX = tslSmoothstep(float(0.045), float(0.025), abs(gx.sub(0.5)));
    const goldY = tslSmoothstep(float(0.045), float(0.025), abs(gy.sub(0.5)));
    const goldLine = goldX.add(goldY).clamp(0.0, 1.0);
    const greenBand = greenX.add(greenY).mul(0.55).clamp(0.0, 1.0);
    let col = mix(vec3(0.36, 0.007, 0.018), vec3(0.018, 0.11, 0.045), greenBand);
    col = mix(col, vec3(0.95, 0.72, 0.25), goldLine.mul(0.9));
    tartan.colorNode = col;
    tartan.metalnessNode = goldLine.mul(0.75);
    tartan.roughnessNode = mix(float(0.60), float(0.22), goldLine);
  }

  // 3: Forest emerald satin paper with fine crimson & gold stripes
  const emeraldPaper = new THREE.MeshPhysicalNodeMaterial({
    roughness: 0.42,
    metalness: 0.04,
    clearcoat: 0.4,
    clearcoatRoughness: 0.22
  });
  {
    const u = fract(uv().x.mul(6.0));
    const redBand = tslSmoothstep(float(0.13), float(0.09), abs(u.sub(0.5)));
    const goldEdge = tslSmoothstep(float(0.03), float(0.015), abs(abs(u.sub(0.5)).sub(0.14)));
    let col = mix(vec3(0.016, 0.135, 0.055), vec3(0.55, 0.012, 0.024), redBand);
    col = mix(col, vec3(0.98, 0.75, 0.30), goldEdge);
    emeraldPaper.colorNode = col;
    emeraldPaper.metalnessNode = goldEdge.mul(0.9);
    emeraldPaper.roughnessNode = mix(float(0.42), float(0.18), goldEdge);
  }

  return [crimsonStripe, ivoryDots, tartan, emeraldPaper];
}

/**
 * Build a charming miniature vintage red wooden sled with curved brass/steel runners,
 * painted crimson wooden slats, snow dusting, and a small twine-tied parcel.
 */
function buildVintageSled({ x, y, z, rotY = 0.5 }) {
  const sledGroup = new THREE.Group();
  const woodParts = [];
  const metalParts = [];

  // Two curved vintage sleigh runners
  for (const side of [-1, 1]) {
    const sx = side * 0.044;
    const runnerPts = [
      new THREE.Vector3(sx, 0.008, -0.095),
      new THREE.Vector3(sx, 0.006, 0.045),
      new THREE.Vector3(sx, 0.016, 0.095),
      new THREE.Vector3(sx, 0.046, 0.118),
      new THREE.Vector3(sx, 0.056, 0.092)
    ];
    const rCurve = new THREE.CatmullRomCurve3(runnerPts);
    metalParts.push(buildTaperedBranchGeo(rCurve, 18, 6, () => 0.0036, true));

    // Vertical runner struts
    for (const sz of [-0.065, 0.035]) {
      const strut = new THREE.CylinderGeometry(0.0032, 0.0032, 0.030, 6);
      strut.translate(sx, 0.022, sz);
      metalParts.push(strut);
    }
  }

  // Front metal steering crossbar
  const bar = new THREE.CylinderGeometry(0.0028, 0.0028, 0.098, 6);
  bar.rotateZ(Math.PI / 2);
  bar.translate(0, 0.048, 0.105);
  metalParts.push(bar);

  // Wooden crossbeams + 4 painted red longitudinal deck slats
  for (const sz of [-0.065, 0.035]) {
    const beam = new RoundedBoxGeometry(0.105, 0.007, 0.012, 2, 0.002);
    beam.translate(0, 0.036, sz);
    woodParts.push(beam);
  }
  for (let i = 0; i < 4; i++) {
    const sx = -0.042 + i * 0.028;
    const slat = new RoundedBoxGeometry(0.021, 0.0065, 0.175, 2, 0.002);
    slat.translate(sx, 0.042, -0.008);
    woodParts.push(slat);
  }

  const metalGeo = safeMerge(metalParts, false);
  for (const g of metalParts) g.dispose();
  const metalMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color(0.75, 0.62, 0.40),
    metalness: 0.92,
    roughness: 0.28
  });
  const sledMetalMesh = new THREE.Mesh(metalGeo, metalMat);
  sledMetalMesh.name = 'sled-runners';
  sledGroup.add(sledMetalMesh);

  const woodGeo = safeMerge(woodParts, false);
  for (const g of woodParts) g.dispose();
  const woodMat = new THREE.MeshPhysicalNodeMaterial({
    roughness: 0.48,
    clearcoat: 0.35,
    clearcoatRoughness: 0.28
  });
  // Weathered festive crimson wood + light snow dusting on top slats (object-local up!)
  const woodGrain = mx_noise_float(positionLocal.mul(vec3(22.0, 22.0, 95.0))).mul(0.5).add(0.5);
  const redWood = mix(vec3(0.45, 0.012, 0.018), vec3(0.68, 0.03, 0.028), woodGrain);
  const snowMask = tslSmoothstep(float(0.65), float(0.92), normalize(normalLocal).y)
    .mul(tslSmoothstep(float(0.42), float(0.76), mx_noise_float(positionLocal.mul(26.0)).mul(0.5).add(0.5)));
  woodMat.colorNode = mix(redWood, vec3(0.92, 0.94, 0.98), snowMask.mul(0.75));
  woodMat.roughnessNode = mix(float(0.48), float(0.78), snowMask);
  const sledWoodMesh = new THREE.Mesh(woodGeo, woodMat);
  sledWoodMesh.name = 'sled-wood';
  sledGroup.add(sledWoodMesh);

  sledGroup.position.set(x, y - 0.005, z);
  sledGroup.rotation.set(0.04, rotY, -0.03);
  sledGroup.name = 'vintage-sled';
  return sledGroup;
}

/**
 * Build wrapped gifts (with RoundedBoxGeometry, TSL patterns, satin ribbons, sculpted bows),
 * vintage red sled + parcel, glossy candy canes, and loose capped glass baubles in the snow.
 * Returns { group, footprints } where footprints can be fed to snow AO / snow piles.
 */
export function buildGiftsAndProps({ snowHeight }) {
  const group = new THREE.Group();
  const footprints = [];
  const snowPiles = [];

  const wrapMats = createWrappingMaterials();
  const wrapBuckets = wrapMats.map(() => []);

  const goldRibbonMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color(1.0, 0.76, 0.34),
    metalness: 0.90,
    roughness: 0.22,
    clearcoat: 0.55,
    clearcoatRoughness: 0.14
  });
  const redVelvetRibbonMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color(0.56, 0.008, 0.022),
    roughness: 0.62,
    metalness: 0.0,
    sheen: 1.0,
    sheenColor: new THREE.Color(1.0, 0.36, 0.32),
    sheenRoughness: 0.40
  });
  const ribbonBuckets = [[], []]; // 0 = gold, 1 = crimson velvet

  const baseBowGeo = createRibbonBowGeometry();

  // Helper to stamp a gift (rounded box + cross ribbons + sculpted multi-loop bow) into buckets
  function addGift({ x, y, z, w, h, d, wrapIdx, ribIdx, rotY = 0, tiltX = 0, tiltZ = 0, recordAO = true }) {
    const mat4 = new THREE.Matrix4();
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(tiltX, rotY, tiltZ, 'YXZ'));
    const pos = new THREE.Vector3(x, y + h * 0.5, z);
    mat4.compose(pos, quat, new THREE.Vector3(1, 1, 1));

    const rad = Math.min(w, h, d) * 0.085;
    const box = new RoundedBoxGeometry(w, h, d, 3, rad);
    box.applyMatrix4(mat4);
    wrapBuckets[wrapIdx].push(box);

    const ribW = Math.max(0.011, Math.min(w, d) * 0.165);
    const pad = 0.0036;
    const r1 = new RoundedBoxGeometry(w + pad, h + pad, ribW, 2, 0.002);
    const r2 = new RoundedBoxGeometry(ribW, h + pad, d + pad, 2, 0.002);
    r1.applyMatrix4(mat4);
    r2.applyMatrix4(mat4);
    ribbonBuckets[ribIdx].push(r1, r2);

    // Sculpted bow resting cleanly on the top ribbon intersection
    const bow = baseBowGeo.clone();
    const bowScale = Math.min(w, d) * 0.55;
    const bowMat = new THREE.Matrix4().compose(
      new THREE.Vector3(0, h * 0.5 + 0.001, 0),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.45, 0)),
      new THREE.Vector3(bowScale, bowScale, bowScale)
    );
    bow.applyMatrix4(bowMat);
    bow.applyMatrix4(mat4);
    ribbonBuckets[ribIdx].push(bow);

    if (recordAO) {
      const rFoot = Math.hypot(w, d) * 0.52;
      footprints.push({ x, z, r: rFoot, strength: 0.46 });
      snowPiles.push({ x, z, r: rFoot * 0.96, h: 0.007, w: 0.034 });
    }
  }

  // --- 7 Curated Presents around the tree (plus 1 tiny gift riding the sled) ---
  const giftSpecs = [
    // Front-right hero crimson pinstripe box
    { a: 0.62, r: 0.42, w: 0.140, h: 0.105, d: 0.122, wrap: 0, rib: 0, rot: 0.36, tx: 0.03, tz: -0.02 },
    // Tall cream polka-dot box next to hero
    { a: 1.15, r: 0.39, w: 0.095, h: 0.142, d: 0.095, wrap: 1, rib: 1, rot: -0.26, tx: -0.02, tz: 0.03 },
    // Low burgundy tartan box front-left
    { a: 1.72, r: 0.41, w: 0.126, h: 0.084, d: 0.112, wrap: 2, rib: 0, rot: 0.68, tx: 0.02, tz: 0.02 },
    // Forest emerald box tucked back-right (clears the hero vintage sled)
    { a: -0.48, r: 0.41, w: 0.116, h: 0.098, d: 0.108, wrap: 3, rib: 0, rot: 0.24, tx: -0.02, tz: -0.03 },
    // Small ruby cube nestled outward-front-right near the hero gift cluster
    { a: 0.36, r: 0.44, w: 0.074, h: 0.070, d: 0.074, wrap: 0, rib: 0, rot: -0.44, tx: 0.03, tz: 0.02 },
    // Medium cream polka-dot box back-right
    { a: -1.12, r: 0.44, w: 0.110, h: 0.094, d: 0.100, wrap: 1, rib: 1, rot: 0.85, tx: -0.02, tz: 0.02 }
  ];

  let heroGiftTop = null;
  for (let i = 0; i < giftSpecs.length; i++) {
    const g = giftSpecs[i];
    const x = Math.cos(g.a) * g.r;
    const z = Math.sin(g.a) * g.r;
    const y = snowHeight(x, z) - 0.011;
    addGift({
      x, y, z,
      w: g.w, h: g.h, d: g.d,
      wrapIdx: g.wrap, ribIdx: g.rib,
      rotY: g.rot, tiltX: g.tx, tiltZ: g.tz
    });
    if (i === 0) {
      heroGiftTop = { x: x - 0.012, y: y + g.h - 0.002, z: z + 0.006 };
    }
  }

  // Stacked tiny burgundy tartan gift perched jauntily on top of the front-right hero box
  if (heroGiftTop) {
    addGift({
      x: heroGiftTop.x,
      y: heroGiftTop.y,
      z: heroGiftTop.z,
      w: 0.068,
      h: 0.056,
      d: 0.064,
      wrapIdx: 2,
      ribIdx: 0,
      rotY: -0.25,
      tiltX: 0.03,
      tiltZ: -0.02,
      recordAO: false
    });
  }

  // --- Vintage Red Wooden Sled with a mini parcel on deck -------------------
  // Positioned front-right at a 3/4 hero angle so the curved brass runners read clearly from the front camera
  const sledAngle = 0.04;
  const sledR = 0.54;
  const sledRotY = -0.42;
  const sx = Math.cos(sledAngle) * sledR;
  const sz = Math.sin(sledAngle) * sledR;
  const sy = snowHeight(sx, sz);
  const sled = buildVintageSled({ x: sx, y: sy, z: sz, rotY: sledRotY });
  group.add(sled);
  footprints.push({ x: sx, z: sz, r: 0.11, strength: 0.42 });
  snowPiles.push({ x: sx, z: sz, r: 0.105, h: 0.006, w: 0.035 });

  // Helper to transform sled-local deck offset into ornament space
  const sledDeckPos = (lx, ly, lz) => {
    const c = Math.cos(sledRotY), s = Math.sin(sledRotY);
    return new THREE.Vector3(sx + lx * c + lz * s, sy + ly, sz - lx * s + lz * c);
  };

  // Mini cream parcel riding on the rear half of the sled deck (leaves curved front runners clearly visible)
  const parcelPos = sledDeckPos(0.0, 0.039, -0.028);
  addGift({
    x: parcelPos.x,
    y: parcelPos.y,
    z: parcelPos.z,
    w: 0.060,
    h: 0.050,
    d: 0.068,
    wrapIdx: 1,
    ribIdx: 1,
    rotY: sledRotY + 0.08,
    tiltX: 0.04,
    tiltZ: -0.03,
    recordAO: false
  });

  // Merge all gift paper buckets (4 draw calls) & ribbon buckets (2 draw calls)
  for (let i = 0; i < wrapBuckets.length; i++) {
    if (wrapBuckets[i].length === 0) continue;
    const merged = safeMerge(wrapBuckets[i], false);
    for (const g of wrapBuckets[i]) g.dispose();
    const m = new THREE.Mesh(merged, wrapMats[i]);
    m.name = `gifts-wrap-${i}`;
    group.add(m);
  }
  const ribMats = [goldRibbonMat, redVelvetRibbonMat];
  for (let i = 0; i < ribbonBuckets.length; i++) {
    if (ribbonBuckets[i].length === 0) continue;
    const merged = safeMerge(ribbonBuckets[i], false);
    for (const g of ribbonBuckets[i]) g.dispose();
    const m = new THREE.Mesh(merged, ribMats[i]);
    m.name = `gifts-ribbons-${i}`;
    group.add(m);
  }
  baseBowGeo.dispose();

  // --- Glossy Candy Canes (1 merged draw call) ------------------------------
  const canePath = new THREE.CurvePath();
  canePath.add(new THREE.LineCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.185, 0)));
  canePath.add(
    new THREE.CubicBezierCurve3(
      new THREE.Vector3(0, 0.185, 0),
      new THREE.Vector3(0, 0.245, 0),
      new THREE.Vector3(0.060, 0.245, 0),
      new THREE.Vector3(0.060, 0.185, 0)
    )
  );
  const baseCaneGeo = new THREE.TubeGeometry(canePath, 80, 0.0095, 12, false);
  // End caps for candy cane so tips look smooth and glazed
  const cap1 = new THREE.SphereGeometry(0.0095, 10, 8);
  const cap2 = new THREE.SphereGeometry(0.0095, 10, 8);
  cap2.translate(0.060, 0.185, 0);
  const fullCaneGeo = safeMerge([baseCaneGeo, cap1, cap2], false);
  baseCaneGeo.dispose();
  cap1.dispose();
  cap2.dispose();

  const caneParts = [];
  // Cane 1 scaled down ~20% & tucked snugly between the tall ivory & crimson gift cluster (no clipping)
  const c1x = Math.cos(1.00) * 0.435;
  const c1z = Math.sin(1.00) * 0.435;
  const cane1 = fullCaneGeo.clone();
  cane1.applyMatrix4(
    new THREE.Matrix4().compose(
      new THREE.Vector3(c1x, snowHeight(c1x, c1z) - 0.010, c1z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0.16, -0.82, -0.22)),
      new THREE.Vector3(0.66, 0.66, 0.66)
    )
  );
  caneParts.push(cane1);

  // Cane 2 scaled down ~20%, tucked casually onto the front of the wooden sled beside the parcel
  const cane2Pos = sledDeckPos(0.022, 0.045, 0.032);
  const cane2 = fullCaneGeo.clone();
  cane2.applyMatrix4(
    new THREE.Matrix4().compose(
      cane2Pos,
      new THREE.Quaternion().setFromEuler(new THREE.Euler(1.48, sledRotY + 0.35, 0.58)),
      new THREE.Vector3(0.44, 0.44, 0.44)
    )
  );
  caneParts.push(cane2);
  fullCaneGeo.dispose();

  const mergedCanes = safeMerge(caneParts, false);
  for (const g of caneParts) g.dispose();

  const caneMat = new THREE.MeshPhysicalNodeMaterial({
    roughness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03
  });
  // Authentic spiral candy-cane stripe (broad ruby stripe + thin parallel pinstripe)
  const spiral = fract(uv().x.mul(14.0).add(uv().y.mul(1.0)));
  const mainStripe = tslSmoothstep(float(0.24), float(0.21), abs(spiral.sub(0.32)));
  const pinStripe = tslSmoothstep(float(0.055), float(0.035), abs(spiral.sub(0.76)));
  const redAmt = mainStripe.add(pinStripe).clamp(0.0, 1.0);
  caneMat.colorNode = mix(vec3(0.94, 0.92, 0.89), vec3(0.72, 0.008, 0.022), redAmt);

  const caneMesh = new THREE.Mesh(mergedCanes, caneMat);
  caneMesh.name = 'candy-canes';
  group.add(caneMesh);

  // --- Loose Capped Blown-Glass Baubles Nestled in Snow (2 draw calls) ------
  const snowBaubleSpecs = [
    { a: 2.05, r: 0.56, s: 0.031, tiltX: 0.35, tiltZ: -0.45, col: new THREE.Color(0.74, 0.010, 0.024) },
    { a: 0.86, r: 0.57, s: 0.027, tiltX: -0.42, tiltZ: 0.28, col: new THREE.Color(0.96, 0.68, 0.24) },
    { a: 2.94, r: 0.54, s: 0.028, tiltX: 0.25, tiltZ: 0.52, col: new THREE.Color(0.42, 0.005, 0.020) },
    { a: -1.62, r: 0.52, s: 0.029, tiltX: -0.30, tiltZ: -0.38, col: new THREE.Color(0.74, 0.010, 0.024) }
  ];
  const lbGeo = new THREE.SphereGeometry(1, 24, 16);
  const lbMat = new THREE.MeshPhysicalNodeMaterial({
    color: 0xffffff,
    metalness: 0.64,
    roughness: 0.08,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03
  });
  const lbCapGeo = createBaubleCapGeometry();
  const lbCapMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color(1.0, 0.76, 0.36),
    metalness: 0.95,
    roughness: 0.20
  });
  const lbMesh = new THREE.InstancedMesh(lbGeo, lbMat, snowBaubleSpecs.length);
  const lbCaps = new THREE.InstancedMesh(lbCapGeo, lbCapMat, snowBaubleSpecs.length);

  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _s = new THREE.Vector3();
  const _p = new THREE.Vector3();

  for (let i = 0; i < snowBaubleSpecs.length; i++) {
    const b = snowBaubleSpecs[i];
    const x = Math.cos(b.a) * b.r;
    const z = Math.sin(b.a) * b.r;
    const y = snowHeight(x, z) + b.s * 0.62;
    _p.set(x, y, z);
    _q.setFromEuler(new THREE.Euler(b.tiltX, b.a, b.tiltZ));
    _s.setScalar(b.s);
    _m.compose(_p, _q, _s);
    lbMesh.setMatrixAt(i, _m);
    lbMesh.setColorAt(i, b.col);
    lbCaps.setMatrixAt(i, _m);

    footprints.push({ x, z, r: b.s * 1.4, strength: 0.42 });
    snowPiles.push({ x, z, r: b.s * 1.15, h: 0.005, w: 0.020 });
  }
  lbMesh.instanceMatrix.needsUpdate = true;
  if (lbMesh.instanceColor) lbMesh.instanceColor.needsUpdate = true;
  lbCaps.instanceMatrix.needsUpdate = true;
  lbMesh.name = 'snow-baubles';
  lbCaps.name = 'snow-bauble-caps';
  group.add(lbMesh, lbCaps);

  return { group, footprints, snowPiles };
}
