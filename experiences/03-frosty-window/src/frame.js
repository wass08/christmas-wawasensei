// 3D vintage off-white/cream painted wooden sash window frame, mitered joinery, deep windowsill,
// glazing bar, and recessed plaster reveal.
//
// CC0 Texture Credits:
// - Wood grain base (for exposed wood chips & subtle paint-covered grain): PaintedWood009C (ambientCG, CC0) -> public/tex/wood_{color,normal,rough}.jpg
// - Peeling/chipped paint flake mask & normal/ARM: wood_peeling_paint_weathered (Poly Haven, CC0) -> public/tex/peel_wood_{diff,nor,arm}.jpg
// - Recessed interior plaster wall: painted_plaster_wall (Poly Haven, CC0) -> public/tex/plaster_{diff,nor,arm}.jpg
import * as THREE from 'three/webgpu';
import {
  texture, vec2, vec3, float, positionWorld, normalWorld, normalMap, mix, smoothstep,
  clamp, length, min, max, abs, mx_noise_float,
} from 'three/tsl';

// Smooth moulded sash cross-section: u = outward from glass edge (0..width), v = z toward room
// Glass sits at z = 0. Includes hand-tooled glazing putty fillet, slightly paint-softened arrises,
// 16-segment ovolo quarter-round, flat painted face, and chamfered outer edge.
function sashProfile(width = 0.068) {
  const pts = [
    [-0.002, 0.0004],
    [0.0, 0.001],
    [0.0068, 0.0094],  // angled hand-tooled linseed putty fillet
    [0.0086, 0.0104],
    [0.0094, 0.0114],
    [0.0096, 0.0172],  // inner rebate face
    [0.0102, 0.0182],  // tiny paint-softened corner
  ];
  for (let k = 1; k <= 16; k++) {
    const a = (k / 16) * (Math.PI / 2);
    pts.push([0.0102 + 0.0132 * (1 - Math.cos(a)), 0.0182 + 0.0132 * Math.sin(a)]);
  }
  pts.push(
    [0.0246, 0.0318],
    [0.0258, 0.0326],  // ovolo quirk step
    [0.0272, 0.0352],
    [0.0294, 0.0368],  // paint-softened lip onto flat sash face
    [0.0314, 0.0372],
    [width - 0.0038, 0.0372],
    [width - 0.0014, 0.0362],
    [width, 0.0342],
    [width, -0.010],
    [-0.002, -0.010],
  );
  return new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
}

// Smooth symmetric glazing bar (muntin) profile: x = across bar, y = z toward room
function muntinProfile(half = 0.0135) {
  const pts = [
    [-half - 0.005, 0.0004],
    [-half, 0.0082],
    [-half + 0.0015, 0.0126],
  ];
  for (let k = 1; k <= 12; k++) {
    const a = (k / 12) * (Math.PI / 2);
    pts.push([-half + 0.0015 + 0.0072 * (1 - Math.cos(a)), 0.0126 + 0.0092 * Math.sin(a)]);
  }
  pts.push([-0.0034, 0.0228], [-0.0020, 0.0232], [0.0020, 0.0232], [0.0034, 0.0228]);
  for (let k = 11; k >= 0; k--) {
    const a = (k / 12) * (Math.PI / 2);
    pts.push([half - 0.0015 - 0.0072 * (1 - Math.cos(a)), 0.0126 + 0.0092 * Math.sin(a)]);
  }
  pts.push(
    [half, 0.0082],
    [half + 0.005, 0.0004],
    [half + 0.005, -0.008],
    [-half - 0.005, -0.008],
  );
  return new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
}

// Deep wooden windowsill (stool) cross-section in (z, y) plane with smooth 16-seg bullnose
function sillProfile(zBack = 0.026, zFront = 0.215, topY = 0, thick = 0.032) {
  const r = 0.0115;
  const pts = [
    [zBack, topY + 0.001],
    [zFront - r, topY - 0.003],
  ];
  for (let k = 1; k <= 16; k++) {
    const a = (Math.PI / 2) - (k / 16) * Math.PI;
    pts.push([zFront - r + Math.cos(a) * r, topY - 0.003 - r + Math.sin(a) * r]);
  }
  pts.push(
    [zFront - 0.028, topY - thick],
    [zFront - 0.032, topY - thick - 0.012],
    [zBack, topY - thick - 0.012],
  );
  return new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
}

// Apply exact 45° miter cuts to the ends of an extruded sash member.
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

  // ---- Authentic old off-white / antique cream painted wooden window joinery ----
  // Thick opaque satin oil-paint top coat (hides bare wood-grain stripes!), hand-painted brush marks,
  // slight warm yellowing & aging, crisp localized paint chips showing an older pale grey-blue/cream
  // undercoat & weathered timber underneath, corner/joint grime, damp condensation & frost at glass edge.
  const makeWoodMat = (grainAxis = 'x', isSill = false) => {
    const m = new THREE.MeshStandardNodeMaterial();
    const p = positionWorld;
    const nw = normalWorld;

    // Member-aligned coordinates: U runs along the board/brush direction, V wraps around profile
    const uAlong = grainAxis === 'y' ? p.y : p.x;
    const vAcross = grainAxis === 'y' ? p.x.add(p.z.mul(1.35)) : p.y.add(p.z.mul(1.35));
    const tuv = vec2(uAlong.mul(2.0).add(grainAxis === 'y' ? 0.0 : 0.21), vAcross.mul(2.8).add(0.37));
    const peelUv = vec2(uAlong.mul(2.6).add(0.14), vAcross.mul(3.4).add(0.29));

    const wCol = texture(woodCol, tuv).rgb;
    const pDiff = texture(peelDiff, peelUv).rgb;
    const pArm = texture(peelArm, peelUv).rgb;
    const wRgh = texture(woodRgh, tuv).r;

    // Real paint-flake mask from Poly Haven's peeling paint texture (exposed orange wood has r - b > 0.08)
    // Kept cleanly restrained so ~93-96% is intact aged off-white paint, with realistic small paint
    // chips in just a few believable wear places (damp bottom rail/putty edge, muntin arris, sill front).
    const rawPeel = pDiff.r.sub(pDiff.b);
    const wearMacro = mx_noise_float(p.mul(6.4).add(vec3(2.4, 1.9, 5.1))).mul(0.5).add(0.5);
    const wearDetail = mx_noise_float(p.mul(22.0).add(vec3(6.2, 3.3, 1.7))).mul(0.5).add(0.5);

    const dCorner = length(vec2(p.x.sub(fXS), p.y.sub(fYR)));
    const dMuntin = abs(p.x.sub(fXB));
    const dampWear = isSill
      ? smoothstep(0.14, 0.215, p.z).mul(0.36).add(smoothstep(0.06, 0.028, p.z).mul(0.24))
      : smoothstep(0.017, 0.003, p.z).mul(smoothstep(0.11, -0.02, p.y.sub(fYR))).mul(0.44)
        .add(smoothstep(0.030, 0.038, p.z).mul(0.22))
        .add(smoothstep(0.020, 0.006, dMuntin).mul(0.22));

    const wearScore = wearMacro.mul(0.72).add(wearDetail.mul(0.28)).add(dampWear);
    // Localized authentic paint chips in a few natural wear spots (~5% of surface, 95% intact aged cream paint!)
    // Tighter smoothstep thresholds give RAZOR-CRISP broken paint-flake edges (never soft grey smudges!).
    const chipZone = smoothstep(0.69, 0.82, wearScore);
    const undercoatZone = smoothstep(0.63, 0.78, wearScore);
    // Older undercoat layer peeking cleanly around the perimeter of each flake
    const undercoatMask = clamp(smoothstep(0.075, 0.105, rawPeel).mul(undercoatZone), 0.0, 1.0);
    // Deeper bare weathered timber inside deeper flakes
    const bareWoodMask = clamp(smoothstep(0.135, 0.175, rawPeel).mul(chipZone), 0.0, 1.0);
    // Crisp dark broken-paint lip right around the rim of each flake
    const chipEdge = smoothstep(0.062, 0.092, rawPeel).mul(smoothstep(0.138, 0.095, rawPeel)).mul(undercoatZone);

    // ---- Paint Layers ----
    // 1. Top coat: antique off-white / warm-ivory oil paint (neutral-ivory on sash, warmly matched
    //    antique cream on sill so both read as the exact same painted woodwork under room+night light!)
    const yellowAge = mx_noise_float(p.mul(4.8).add(vec3(11.3, 4.1, 2.7))).mul(0.5).add(0.5);
    const coolOffWhite = isSill ? vec3(0.92, 0.90, 0.82) : vec3(0.90, 0.89, 0.86);
    const agedCream = isSill ? vec3(0.89, 0.84, 0.72) : vec3(0.88, 0.84, 0.75);
    let paintCol = mix(coolOffWhite, agedCream, yellowAge.mul(0.54).add(isSill ? 0.22 : 0.12));

    // Fine hand-painted brush marks running along the wooden member (subtle tactile sheen & albedo)
    const brushFine = mx_noise_float(vec3(uAlong.mul(4.2), vAcross.mul(160.0), 4.2));
    const brushBroad = mx_noise_float(vec3(uAlong.mul(2.0), vAcross.mul(48.0), 9.7));
    const brushVal = brushFine.mul(0.6).add(brushBroad.mul(0.4));
    paintCol = paintCol.add(vec3(brushVal.mul(0.028)));

    // Very subtle paint-filled wood grain telegraphing (paint looks genuinely thick & opaque!)
    const wLum = wCol.dot(vec3(0.3, 0.59, 0.11));
    paintCol = paintCol.mul(mix(0.975, 1.018, smoothstep(0.25, 0.75, wLum)));

    // Subtle hairline age crazing / micro-cracks in old thick oil paint
    const crazeRaw = abs(mx_noise_float(vec3(uAlong.mul(16.0), vAcross.mul(36.0), 17.5)));
    const craze = smoothstep(0.032, 0.006, crazeRaw).mul(smoothstep(0.58, 0.86, wearMacro)).mul(0.18);
    paintCol = paintCol.mul(float(1.0).sub(craze));

    // 2. Older undercoat / primer layer (historic muted pale warm-grey / putty-blue-grey)
    const primerCol = vec3(0.54, 0.57, 0.56).mul(mix(0.92, 1.06, wearDetail));
    // 3. Exposed dark aged timber inside deep chips (rich weathered brown wood grain)
    const bareWoodCol = vec3(0.24, 0.16, 0.11).mul(mix(0.55, 1.25, wLum)).mul(vec3(1.0, 0.94, 0.86));

    let col = mix(paintCol, primerCol, undercoatMask.mul(0.88));
    col = mix(col, bareWoodCol, bareWoodMask.mul(0.95));
    // Crisp dark micro-occlusion right inside the broken paint-flake lip
    col = col.mul(float(1.0).sub(chipEdge.mul(0.26)));

    // ---- Hand-tooled Linseed Glazing Putty Fillet (against glass, slightly over-painted irregularly) ----
    const dGlassX = min(abs(p.x.sub(fXS)), abs(p.x.sub(fXB)));
    const dGlassY = min(abs(p.y.sub(fYR)), abs(p.y.sub(fYT)));
    const puttyWobble = mx_noise_float(p.mul(58.0)).mul(0.0025);
    const nearGlass = smoothstep(0.0095, 0.0015, p.z.add(puttyWobble))
      .mul(smoothstep(0.0115, 0.0020, min(dGlassX, dGlassY).add(puttyWobble)));
    const puttyCol = vec3(0.62, 0.60, 0.55).add(mx_noise_float(p.mul(85.0)).mul(0.04));
    col = mix(col, puttyCol, nearGlass.mul(0.68));

    // ---- Corner Grime, Miter Joinery Crack & Crevice AO ----
    const miterLine = smoothstep(0.0018, 0.0, abs(p.x.sub(fXS).sub(p.y.sub(fYR))))
      .mul(smoothstep(0.095, 0.0, dCorner)).mul(0.62);
    const cornerGrime = smoothstep(0.095, 0.0, dCorner).mul(0.48);
    const muntinCorner = smoothstep(0.048, 0.0, length(vec2(p.x.sub(fXB), p.y.sub(fYR)))).mul(0.42);
    // Ovolo quirk recess dust line (where dirt collects in the moulding groove!)
    const quirkX = abs(fXS.sub(p.x).sub(0.026));
    const quirkY = abs(fYR.sub(p.y).sub(0.026));
    const quirkGrime = max(
      smoothstep(0.006, 0.0, quirkX).mul(smoothstep(0.01, 0.04, p.y.sub(fYR.sub(0.06)))),
      smoothstep(0.006, 0.0, quirkY).mul(smoothstep(0.01, 0.04, p.x.sub(fXS.sub(0.06)))),
    ).mul(isSill ? 0.0 : 0.28);
    const glassCrevice = smoothstep(0.0065, 0.0, p.z).mul(0.36);
    const revealSeam = smoothstep(0.024, 0.0, abs(p.x.sub(fXS.sub(0.066)))).mul(0.48);
    const sillSeam = isSill
      ? smoothstep(0.052, 0.025, p.z).mul(0.60)
      : smoothstep(0.022, 0.0, abs(p.y.sub(fYR.sub(0.066)))).mul(0.38);
    const grimeNoise = mx_noise_float(p.mul(32.0).add(vec3(9.1, 1.4, 3.7))).mul(0.5).add(0.5);
    const dirt = clamp(
      cornerGrime.add(muntinCorner).add(quirkGrime).add(glassCrevice).add(revealSeam).add(sillSeam)
        .mul(mix(0.56, 1.34, grimeNoise)).add(miterLine),
      0.0,
      0.76,
    );
    col = mix(col, vec3(0.13, 0.12, 0.105), dirt);

    // ---- Damp Condensation & Fine Hoarfrost Creep at the Cold Glass Edge ----
    const dampNoise = mx_noise_float(p.mul(22.0).add(vec3(4.2, 8.1, 2.5))).mul(0.5).add(0.5);
    const dampZone = isSill
      ? smoothstep(0.085, 0.028, p.z).mul(smoothstep(0.44, 0.76, dampNoise)).mul(0.54)
      : smoothstep(0.022, 0.002, p.z).mul(smoothstep(0.12, -0.02, p.y.sub(fYR))).mul(smoothstep(0.38, 0.76, dampNoise)).mul(0.68);
    // Damp painted wood & putty darken slightly where wet
    col = col.mul(float(1.0).sub(dampZone.mul(0.16)));

    // Crisp sparkling icy frost creep clinging onto the cold putty fillet and lower sash lip
    const coldEdge = smoothstep(0.017, 0.0005, p.z)
      .mul(smoothstep(0.24, -0.01, p.y.sub(fYR)).mul(0.75).add(0.25));
    const frostFine = mx_noise_float(p.mul(240.0).add(vec3(1.0, 3.0, 7.0))).mul(0.5).add(0.5);
    const frostMacro = mx_noise_float(p.mul(52.0).add(vec3(5.3, 2.1, 9.4))).mul(0.5).add(0.5);
    const frostCreep = smoothstep(0.32, 0.72, coldEdge.mul(mix(0.45, 1.48, frostFine.mul(0.55).add(frostMacro.mul(0.45)))))
      .mul(isSill ? 0.0 : 0.88);
    col = mix(col, vec3(0.86, 0.92, 1.0), frostCreep);

    // Subtle global AO (peeling texture AO mostly inside chipped zones, soft vertical shading)
    const chipAO = mix(0.95, mix(0.64, 1.0, pArm.r), clamp(undercoatMask.add(bareWoodMask), 0.0, 1.0));
    const upAO = mix(0.80, 1.0, clamp(nw.y.mul(0.5).add(0.5), 0.0, 1.0));
    // Sill keeps the same off-white painted family (just gently weathered & slightly deeper toward front)
    const sillTone = isSill
      ? vec3(0.92, 0.91, 0.88).mul(smoothstep(0.24, 0.06, p.z).mul(0.14).add(0.86))
      : vec3(1.0);
    m.colorNode = col.mul(chipAO).mul(upAO).mul(sillTone);

    // ---- Physically Accurate Roughness (Satin Paint vs Matte Primer/Putty vs Rough Bare Wood vs Wet/Frost) ----
    // Satin/eggshell old oil paint: 0.30-0.44 on sash (catches silky warm lamp highlights!),
    // slightly more worn/matte 0.44-0.58 on sill top. Brush marks modulate sheen subtly!
    const paintRghBase = isSill
      ? float(0.44).add(wRgh.mul(0.14))
      : float(0.30).add(wRgh.mul(0.13));
    const paintRgh = paintRghBase.add(brushVal.mul(0.055)).add(dirt.mul(0.24));
    const withPrimerR = mix(paintRgh, float(0.72), undercoatMask.mul(0.85));
    const withWoodR = mix(withPrimerR, float(0.86).add(pArm.g.mul(0.10)), bareWoodMask);
    const withPuttyR = mix(withWoodR, float(0.78), nearGlass.mul(0.75));
    const withDampR = mix(withPuttyR, float(0.12), dampZone);
    m.roughnessNode = clamp(withDampR.add(frostCreep.mul(0.36)), 0.11, 0.95);

    // ---- Multi-Scale Normal: Subtle Paint-Covered Grain + Crisp Raised Chip Edges + Full Grain in Chips ----
    // Under intact paint, wood grain is heavily filled by thick oil paint (gentle 0.16 strength);
    // inside exposed wood chips, raw wood grain jumps to sharp 0.82 strength, and flake rims use peelNor!
    const nPaintWood = normalMap(texture(woodNor, tuv), vec2(isSill ? 0.22 : 0.16));
    const nBareWood = normalMap(texture(woodNor, tuv), vec2(0.85));
    const nPeel = normalMap(texture(peelNor, peelUv), vec2(0.95));
    const nCombined = mix(nPaintWood, nPeel, clamp(chipEdge.mul(1.25).add(undercoatMask.mul(0.65)).add(0.10), 0.0, 1.0));
    m.normalNode = mix(nCombined, nBareWood, bareWoodMask.mul(0.72));
    m.metalness = 0.0;
    return m;
  };

  // ---- Aged vintage plaster for the deep window reveal & inner wall ----
  const makePlasterMat = () => {
    const m = new THREE.MeshStandardNodeMaterial();
    const p = positionWorld;
    const tuv = vec2(p.z.add(p.x).mul(2.1), p.y.mul(2.1));
    const diff = texture(plasDiff, tuv).rgb;
    const arm = texture(plasArm, tuv).rgb;
    // Muted warm-stone / aged lime plaster (reads naturally beside antique off-white woodwork)
    const plasCol = diff.mul(vec3(0.62, 0.60, 0.58));
    const aoFrame = smoothstep(0.025, 0.16, p.z).mul(0.60).add(0.40);
    const aoSill = smoothstep(0.0, 0.12, p.y.sub(fYR.sub(0.066))).mul(0.50).add(0.50);
    const aoTop = smoothstep(0.0, 0.12, fYT.add(0.066).sub(p.y)).mul(0.40).add(0.60);
    m.colorNode = plasCol.mul(mix(0.70, 1.0, arm.r)).mul(aoFrame).mul(aoSill).mul(aoTop);
    m.normalNode = normalMap(texture(plasNor, tuv), vec2(0.68));
    m.roughnessNode = clamp(arm.g.mul(0.30).add(0.74), 0.60, 0.96);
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

  // 1. Left Stile (45° mitered cleanly at BOTH bottom-left and top-left corners)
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

  // 2. Bottom Rail (45° mitered cleanly at the left corner to meet the left stile)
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

  // 4. Vertical Glazing Bar / Muntin (coped flush into the bottom & top rail putty/ovolo rebates)
  if (xB != null) {
    const len = yT - yR;
    const geo = new THREE.ExtrudeGeometry(muntinProfile(barHalf), { depth: len, bevelEnabled: false, curveSegments: 1 });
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
    const bead = new THREE.Mesh(new THREE.CylinderGeometry(0.0075, 0.0075, trimH, 16), woodVert);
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
