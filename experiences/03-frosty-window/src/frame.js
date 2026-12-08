// 3D vintage wooden sash window frame, mitered joinery, deep windowsill, glazing bar, and recessed plaster reveal.
//
// CC0 Texture Credits:
// - Wood grain base: PaintedWood009C (ambientCG, CC0) -> public/tex/wood_{color,normal,rough}.jpg
// - Peeling/chipped paint & normal/ARM: wood_peeling_paint_weathered (Poly Haven, CC0) -> public/tex/peel_wood_{diff,nor,arm}.jpg
// - Recessed interior plaster wall: painted_plaster_wall (Poly Haven, CC0) -> public/tex/plaster_{diff,nor,arm}.jpg
import * as THREE from 'three/webgpu';
import {
  texture, vec2, vec3, float, positionWorld, normalWorld, normalMap, mix, smoothstep,
  clamp, length, min, abs, mx_noise_float,
} from 'three/tsl';

// Moulded sash cross-section: u = outward from glass edge (0..width), v = z toward room
// Glass sits at z = 0. Includes angled glazing putty fillet, step, ovolo quarter-round, flat face, outer chamfer.
function sashProfile(width = 0.068) {
  const pts = [
    [-0.002, 0.0004],
    [0.0, 0.001],
    [0.0065, 0.0092],  // angled hand-tooled putty fillet
    [0.0085, 0.0102],
    [0.0095, 0.018],   // inner rebate face
  ];
  for (let k = 1; k <= 8; k++) {
    const a = (k / 8) * (Math.PI / 2);
    pts.push([0.0095 + 0.0135 * (1 - Math.cos(a)), 0.018 + 0.0135 * Math.sin(a)]);
  }
  pts.push(
    [0.025, 0.032],
    [0.027, 0.035],
    [0.030, 0.037],
    [width - 0.003, 0.037],
    [width, 0.0345],
    [width, -0.010],
    [-0.002, -0.010],
  );
  return new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
}

// Symmetric glazing bar (muntin) profile: x = across bar, y = z toward room
function muntinProfile(half = 0.0135) {
  const pts = [
    [-half - 0.005, 0.0004],
    [-half, 0.0082],
    [-half + 0.0015, 0.0128],
  ];
  for (let k = 1; k <= 6; k++) {
    const a = (k / 6) * (Math.PI / 2);
    pts.push([-half + 0.0015 + 0.0068 * (1 - Math.cos(a)), 0.0128 + 0.0088 * Math.sin(a)]);
  }
  pts.push([-0.003, 0.023], [0.003, 0.023]);
  for (let k = 5; k >= 0; k--) {
    const a = (k / 6) * (Math.PI / 2);
    pts.push([half - 0.0015 - 0.0068 * (1 - Math.cos(a)), 0.0128 + 0.0088 * Math.sin(a)]);
  }
  pts.push(
    [half, 0.0082],
    [half + 0.005, 0.0004],
    [half + 0.005, -0.008],
    [-half - 0.005, -0.008],
  );
  return new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
}

// Deep wooden windowsill (stool) cross-section in (z, y) plane
function sillProfile(zBack = 0.026, zFront = 0.215, topY = 0, thick = 0.032) {
  const r = 0.011;
  const pts = [
    [zBack, topY + 0.001],
    [zFront - r, topY - 0.003],
  ];
  for (let k = 1; k <= 8; k++) {
    const a = (Math.PI / 2) - (k / 8) * Math.PI;
    pts.push([zFront - r + Math.cos(a) * r, topY - 0.003 - r + Math.sin(a) * r]);
  }
  pts.push(
    [zFront - 0.028, topY - thick],
    [zFront - 0.032, topY - thick - 0.012],
    [zBack, topY - thick - 0.012],
  );
  return new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
}

// Apply mathematically exact 45° miter cuts to the ends of an extruded sash member.
// In ExtrudeGeometry local space: x = u (0..sashW), y = v (z depth), z = extrusion length (0..len).
function miterExtrude(geo, len, miterStart = false, miterEnd = false) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const u = Math.max(0, pos.getX(i));
    let d = pos.getZ(i);
    if (miterStart && d < 0.0005) d = -u;
    if (miterEnd && d > len - 0.0005) d = len + u;
    pos.setZ(i, d);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

// Box-projected UVs so normal maps never stretch across bevels or faces
function assignBoxUVs(geo, scale = 2.4) {
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const uvArr = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const nx = Math.abs(nor.getX(i)), ny = Math.abs(nor.getY(i)), nz = Math.abs(nor.getZ(i));
    if (nx >= ny && nx >= nz) { uvArr[i * 2] = z * scale; uvArr[i * 2 + 1] = y * scale; }
    else if (ny >= nx && ny >= nz) { uvArr[i * 2] = x * scale; uvArr[i * 2 + 1] = z * scale; }
    else { uvArr[i * 2] = x * scale; uvArr[i * 2 + 1] = y * scale; }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  return geo;
}

export async function createFrame({ layout }) {
  const loader = new THREE.TextureLoader();
  const base = `${import.meta.env.BASE_URL}tex/`;
  const [
    woodCol, woodNor, woodRgh,
    peelDiff, peelNor, peelArm,
    plasDiff, plasNor, plasArm,
  ] = await Promise.all([
    loader.loadAsync(`${base}wood_color.jpg`),
    loader.loadAsync(`${base}wood_normal.jpg`),
    loader.loadAsync(`${base}wood_rough.jpg`),
    loader.loadAsync(`${base}peel_wood_diff.jpg`),
    loader.loadAsync(`${base}peel_wood_nor.jpg`),
    loader.loadAsync(`${base}peel_wood_arm.jpg`),
    loader.loadAsync(`${base}plaster_diff.jpg`),
    loader.loadAsync(`${base}plaster_nor.jpg`),
    loader.loadAsync(`${base}plaster_arm.jpg`),
  ]);

  woodCol.colorSpace = THREE.SRGBColorSpace;
  peelDiff.colorSpace = THREE.SRGBColorSpace;
  plasDiff.colorSpace = THREE.SRGBColorSpace;
  for (const t of [woodCol, woodNor, woodRgh, peelDiff, peelNor, peelArm, plasDiff, plasNor, plasArm]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
  }

  const { xS, yR, yT, xB, barHalf } = layout;
  const fXS = float(xS), fYR = float(yR), fYT = float(yT), fXB = float(xB ?? 9.0);

  // ---- Photoreal antique off-white painted wood (subtle layered paint, small realistic wear chips, putty, corner grime, frost rim) ----
  const makeWoodMat = (grainAxis = 'x', isSill = false) => {
    const m = new THREE.MeshStandardNodeMaterial();
    const p = positionWorld;
    const nw = normalWorld;

    const tuv = grainAxis === 'y'
      ? vec2(p.y.mul(2.1), p.x.add(p.z.mul(1.3)).mul(2.8))
      : vec2(p.x.mul(2.1).add(0.19), p.y.add(p.z.mul(1.3)).mul(2.8).add(0.41));
    const peelUv = tuv.mul(vec2(1.45, 1.85)).add(vec2(0.17, 0.31));

    const wCol = texture(woodCol, tuv).rgb;
    const pDiff = texture(peelDiff, peelUv).rgb;
    const pArm = texture(peelArm, peelUv).rgb;
    const wRgh = texture(woodRgh, tuv).r;

    // Subtle realistic paint flaking: only small crisp chips on worn corners & sill edge, NOT big brown blotches!
    const rawChip = smoothstep(0.11, 0.24, pDiff.r.sub(pDiff.b));
    const wearPatch = mx_noise_float(p.mul(9.5).add(vec3(3.1, 1.7, 6.2))).mul(0.5).add(0.5);
    const edgeBias = isSill
      ? smoothstep(0.13, 0.215, p.z).mul(0.65).add(0.12)
      : smoothstep(0.020, 0.038, p.z).mul(0.35).add(0.10);
    const chipMask = clamp(rawChip.mul(smoothstep(0.42, 0.82, wearPatch.add(edgeBias.mul(0.5)))), 0.0, 1.0);
    // Old greyish-cream primer layer peaking around chips
    const primerRim = smoothstep(0.05, 0.13, pDiff.r.sub(pDiff.b)).mul(float(1).sub(chipMask)).mul(smoothstep(0.35, 0.75, wearPatch.add(edgeBias.mul(0.4))));

    // Antique weathered off-white / cool-linen oil paint (neutral-cool so warm lamp gives authentic warm-vs-cool contrast!)
    const wLum = wCol.dot(vec3(0.3, 0.59, 0.11));
    const paintTone = mix(vec3(0.62, 0.61, 0.58), vec3(0.76, 0.75, 0.71), smoothstep(0.15, 0.78, wLum));
    // Subtle hand-painted brush strokes along the grain
    const brush = mx_noise_float(vec3(tuv.x.mul(1.6), tuv.y.mul(28.0), 4.0)).mul(0.032);
    const paintCol = paintTone.add(brush);
    const primerCol = vec3(0.46, 0.46, 0.44);
    const bareWoodCol = vec3(0.22, 0.16, 0.11).mul(mix(0.75, 1.25, wLum));

    let col = mix(paintCol, primerCol, primerRim.mul(0.6));
    col = mix(col, bareWoodCol, chipMask.mul(0.85));

    // Hand-tooled linseed glazing putty fillet right against the glass
    const dGlassX = min(abs(p.x.sub(fXS)), abs(p.x.sub(fXB)));
    const dGlassY = min(abs(p.y.sub(fYR)), abs(p.y.sub(fYT)));
    const nearGlass = smoothstep(0.010, 0.001, p.z).mul(smoothstep(0.013, 0.002, min(dGlassX, dGlassY)));
    const puttyNoise = mx_noise_float(p.mul(72.0)).mul(0.06);
    const puttyCol = vec3(0.48, 0.47, 0.43).add(puttyNoise);
    col = mix(col, puttyCol, nearGlass.mul(0.82));

    // Crisp miter joint hairline + aged corner grime + crevice AO
    const miterLine = smoothstep(0.0022, 0.0, abs(p.x.sub(fXS).sub(p.y.sub(fYR)))).mul(smoothstep(0.09, 0.0, length(vec2(p.x.sub(fXS), p.y.sub(fYR))))).mul(0.42);
    const cornerDist = length(vec2(p.x.sub(fXS), p.y.sub(fYR)));
    const cornerGrime = smoothstep(0.095, 0.0, cornerDist).mul(0.40);
    const muntinCorner = smoothstep(0.048, 0.0, length(vec2(p.x.sub(fXB), p.y.sub(fYR)))).mul(0.35);
    const glassCrevice = smoothstep(0.007, 0.0, p.z).mul(0.30);
    const revealSeam = smoothstep(0.022, 0.0, abs(p.x.sub(fXS.sub(0.066)))).mul(0.42);
    const sillSeam = isSill
      ? smoothstep(0.045, 0.025, p.z).mul(0.52)
      : smoothstep(0.020, 0.0, abs(p.y.sub(fYR.sub(0.066)))).mul(0.32);
    const grimeNoise = mx_noise_float(p.mul(28.0).add(vec3(9.1, 1.4, 3.7))).mul(0.5).add(0.5);
    const dirt = clamp(
      cornerGrime.add(muntinCorner).add(glassCrevice).add(revealSeam).add(sillSeam).mul(mix(0.65, 1.25, grimeNoise)).add(miterLine),
      0.0,
      0.72,
    );
    col = mix(col, vec3(0.09, 0.085, 0.078), dirt);

    // Subtle white frost / hoarfrost creep clinging onto the cold putty edge and bottom corner
    const coldZone = smoothstep(0.014, 0.001, p.z).mul(smoothstep(0.18, -0.02, p.y.sub(fYR)).mul(0.75).add(0.25));
    const frostN = mx_noise_float(p.mul(140.0).add(vec3(1.0, 3.0, 7.0))).mul(0.5).add(0.5);
    const frostCreep = smoothstep(0.42, 0.84, coldZone.mul(mix(0.55, 1.35, frostN))).mul(isSill ? 0.0 : 0.72);
    col = mix(col, vec3(0.78, 0.85, 0.94), frostCreep);

    const texAO = mix(0.62, 1.0, pArm.r);
    const upAO = mix(0.76, 1.0, clamp(nw.y.mul(0.5).add(0.5), 0, 1));
    // Sill sits slightly deeper in aged stone-cream tone with subtle front-edge falloff so it matches the sash seamlessly
    const sillTone = isSill ? vec3(0.72, 0.74, 0.76).mul(smoothstep(0.24, 0.08, p.z).mul(0.22).add(0.78)) : vec3(1.0);
    m.colorNode = col.mul(texAO).mul(upAO).mul(sillTone);

    // Satin oil-paint sheen (~0.40-0.55 on sash, slightly more matte aged paint ~0.58-0.74 on worn sill)
    const paintRgh = isSill ? float(0.56).add(wRgh.mul(0.22)) : float(0.38).add(wRgh.mul(0.20));
    const baseRough = mix(paintRgh, float(0.82).add(pArm.g.mul(0.16)), chipMask);
    const withPuttyR = mix(baseRough, float(0.82), nearGlass.mul(0.8));
    const dampNoise = mx_noise_float(p.mul(20.0).add(vec3(4.2, 8.1, 2.5))).mul(0.5).add(0.5);
    const dampZone = isSill
      ? smoothstep(0.10, 0.032, p.z).mul(smoothstep(0.45, 0.78, dampNoise)).mul(0.52)
      : smoothstep(0.024, 0.004, p.z).mul(smoothstep(0.08, -0.02, p.y.sub(fYR))).mul(smoothstep(0.45, 0.8, dampNoise)).mul(0.48);
    m.roughnessNode = clamp(mix(withPuttyR, float(0.14), dampZone).add(frostCreep.mul(0.32)), 0.12, 0.95);

    const nWood = normalMap(texture(woodNor, tuv), vec2(isSill ? 0.65 : 0.42));
    const nPeel = normalMap(texture(peelNor, peelUv), vec2(0.75));
    m.normalNode = mix(nWood, nPeel, clamp(chipMask.add(primerRim).add(isSill ? 0.24 : 0.15), 0.0, 1.0));
    m.metalness = 0.0;
    return m;
  };

  // ---- Aged cool-neutral vintage painted plaster for the deep window reveal & inner wall ----
  const makePlasterMat = () => {
    const m = new THREE.MeshStandardNodeMaterial();
    const p = positionWorld;
    const tuv = vec2(p.z.add(p.x).mul(2.1), p.y.mul(2.1));
    const diff = texture(plasDiff, tuv).rgb;
    const arm = texture(plasArm, tuv).rgb;
    // Chalky muted warm-grey plaster (reads as real antique wall in dim night lamplight)
    const plasCol = diff.mul(vec3(0.56, 0.54, 0.52));
    // Rich moody recess AO near the sash frame seam and windowsill corner
    const aoFrame = smoothstep(0.025, 0.16, p.z).mul(0.62).add(0.38);
    const aoSill = smoothstep(0.0, 0.12, p.y.sub(fYR.sub(0.066))).mul(0.50).add(0.50);
    const aoTop = smoothstep(0.0, 0.12, fYT.add(0.066).sub(p.y)).mul(0.40).add(0.60);
    m.colorNode = plasCol.mul(mix(0.68, 1.0, arm.r)).mul(aoFrame).mul(aoSill).mul(aoTop);
    m.normalNode = normalMap(texture(plasNor, tuv), vec2(0.68));
    m.roughnessNode = clamp(arm.g.mul(0.32).add(0.72), 0.58, 0.96);
    m.metalness = 0.0;
    return m;
  };

  const g = new THREE.Group();
  const woodVert = makeWoodMat('y', false);
  const woodHoriz = makeWoodMat('x', false);
  const woodSill = makeWoodMat('x', true);
  const plasterMat = makePlasterMat();

  const sashW = 0.066;
  const xOuterL = xS - sashW;
  const ySillTop = yR - sashW;
  const yOuterT = yT + sashW;
  const rightExt = layout.rx1 + 0.18;

  // 1. Left Stile (45° mitered cleanly at BOTH bottom-left and top-left corners!)
  {
    const len = yT - yR;
    const geo = miterExtrude(
      new THREE.ExtrudeGeometry(sashProfile(sashW), { depth: len, bevelEnabled: false, curveSegments: 1 }),
      len,
      true,
      true,
    );
    assignBoxUVs(geo, 2.4);
    const mesh = new THREE.Mesh(geo, woodVert);
    // u -> -x, v -> +z, depth -> +y (starts at yR, miter extends down to yR - sashW)
    const mtx = new THREE.Matrix4().set(
      -1, 0, 0, xS,
      0, 0, 1, yR,
      0, 1, 0, 0,
      0, 0, 0, 1,
    );
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(mtx);
    g.add(mesh);
  }

  // 2. Bottom Rail (45° mitered cleanly at the left corner to meet the left stile with zero seam gap!)
  {
    const len = rightExt - xS;
    const geo = miterExtrude(
      new THREE.ExtrudeGeometry(sashProfile(sashW), { depth: len, bevelEnabled: false, curveSegments: 1 }),
      len,
      true,
      false,
    );
    assignBoxUVs(geo, 2.4);
    const mesh = new THREE.Mesh(geo, woodHoriz);
    // u -> -y, v -> +z, depth -> +x (starts at xS, miter extends left to xS - sashW)
    const mtx = new THREE.Matrix4().set(
      0, 0, 1, xS,
      -1, 0, 0, yR,
      0, 1, 0, 0,
      0, 0, 0, 1,
    );
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(mtx);
    g.add(mesh);
  }

  // 3. Top Rail (45° mitered cleanly at the top-left corner)
  {
    const len = rightExt - xS;
    const geo = miterExtrude(
      new THREE.ExtrudeGeometry(sashProfile(sashW), { depth: len, bevelEnabled: false, curveSegments: 1 }),
      len,
      true,
      false,
    );
    assignBoxUVs(geo, 2.4);
    const mesh = new THREE.Mesh(geo, woodHoriz);
    // u -> +y, v -> +z, depth -> +x
    const mtx = new THREE.Matrix4().set(
      0, 0, 1, xS,
      1, 0, 0, yT,
      0, 1, 0, 0,
      0, 0, 0, 1,
    );
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(mtx);
    g.add(mesh);
  }

  // 4. Vertical Glazing Bar / Muntin (coped flush into the bottom & top rail putty/ovolo rebates!)
  if (xB != null) {
    const len = yT - yR;
    const geo = new THREE.ExtrudeGeometry(muntinProfile(barHalf), { depth: len, bevelEnabled: false, curveSegments: 1 });
    // Cope the bottom and top ends slightly inward with depth v (shape y) so it seats cleanly onto the angled putty bead without protruding!
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const v = Math.max(0, pos.getY(i));
      const d = pos.getZ(i);
      if (d < 0.0005) pos.setZ(i, -0.002 - v * 0.42);
      if (d > len - 0.0005) pos.setZ(i, len + 0.002 + v * 0.42);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    assignBoxUVs(geo, 2.6);
    const mesh = new THREE.Mesh(geo, woodVert);
    const mtx = new THREE.Matrix4().set(
      1, 0, 0, xB,
      0, 0, 1, yR,
      0, 1, 0, 0,
      0, 0, 0, 1,
    );
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(mtx);
    g.add(mesh);
  }

  // 5. Deep Interior Wooden Windowsill (Stool) extending forward into the room
  {
    const sillLeft = xOuterL - 0.14;
    const sillLen = rightExt - sillLeft + 0.12;
    const geo = assignBoxUVs(
      new THREE.ExtrudeGeometry(sillProfile(0.026, 0.215, 0, 0.032), { depth: sillLen, bevelEnabled: false, curveSegments: 1 }),
      2.1,
    );
    const mesh = new THREE.Mesh(geo, woodSill);
    const mtx = new THREE.Matrix4().set(
      0, 0, 1, sillLeft,
      0, 1, 0, ySillTop + 0.001,
      1, 0, 0, 0,
      0, 0, 0, 1,
    );
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(mtx);
    g.add(mesh);
  }

  // 6. Slim Wooden Staff Bead / Quarter-Round Trim at the Sash-to-Plaster Seam
  {
    const trimH = yOuterT - ySillTop + 0.06;
    const bead = new THREE.Mesh(new THREE.CylinderGeometry(0.0075, 0.0075, trimH, 10), woodVert);
    bead.position.set(xOuterL + 0.001, ySillTop + trimH / 2, 0.037);
    g.add(bead);
  }

  // 7. Deep Recessed Window Reveal (Left Plaster Jamb + Top Reveal + Inner Room Wall)
  {
    const revealDepth = 0.22;
    const jambH = (yOuterT - ySillTop) + 0.26;
    const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.02, jambH, revealDepth), plasterMat);
    jamb.position.set(xOuterL - 0.011, ySillTop + jambH / 2 - 0.06, 0.034 + revealDepth / 2);
    jamb.rotation.y = 0.035;
    g.add(jamb);

    const topRev = new THREE.Mesh(new THREE.BoxGeometry(rightExt - xOuterL + 0.3, 0.02, revealDepth), plasterMat);
    topRev.position.set((xOuterL + rightExt) / 2, yOuterT + 0.01, 0.034 + revealDepth / 2);
    g.add(topRev);

    const wallL = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.6, 0.02), plasterMat);
    wallL.position.set(xOuterL - 0.41, 0.1, 0.034 + revealDepth + 0.006);
    g.add(wallL);

    const wallBelow = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.8, 0.02), plasterMat);
    wallBelow.position.set(0.1, ySillTop - 0.43, 0.034 + revealDepth - 0.04);
    g.add(wallBelow);
  }

  g.traverse((o) => {
    if (o.isMesh && o.material) o.material.side = THREE.DoubleSide;
  });
  return g;
}
