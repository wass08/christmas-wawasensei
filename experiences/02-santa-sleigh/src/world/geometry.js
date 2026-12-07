// Procedural geometry builders for the alpine village: thick overhanging roofs with
// puffy snowdrifts, 3D framed windows & doors, chimneys, scalloped drooping fir tiers,
// 5-pointed star, and attribute-safe geometry merging.
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Material tags stored in vertex attribute `aMat`:
// 0 = plaster wall (modulated by per-instance wall tint)
// 1 = dark weathered timber / roof deck / iron / foliage
// 2 = snow (cool moonlit snow with subtle sparkle & drift)
// 3 = painted accent (shutters, doors)
// 4 = alpine stone / brick masonry
// 5 = untinted festive trim (wreath evergreen, crimson bows)
export const MAT_PLASTER = 0;
export const MAT_TIMBER = 1;
export const MAT_SNOW = 2;
export const MAT_ACCENT = 3;
export const MAT_STONE = 4;
export const MAT_FESTIVE = 5;

export function tagGeo(geo, rgb, matId = MAT_TIMBER) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.attributes.normal) g.computeVertexNormals();
  const count = g.attributes.position.count;
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  }
  const cols = new Float32Array(count * 3);
  const mats = new Float32Array(count);
  const [r, gr, b] = rgb;
  for (let i = 0; i < count; i++) {
    cols[i * 3] = r;
    cols[i * 3 + 1] = gr;
    cols[i * 3 + 2] = b;
    mats[i] = matId;
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  g.setAttribute('aMat', new THREE.Float32BufferAttribute(mats, 1));
  // Strip any stray attributes so mergeGeometries always succeeds
  for (const key of Object.keys(g.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv' && key !== 'color' && key !== 'aMat') {
      g.deleteAttribute(key);
    }
  }
  return g;
}

export function mergeTagged(parts) {
  if (!parts.length) return null;
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

export function makeBox(w, h, d, x, y, z, rgb, matId = MAT_TIMBER, rotY = 0, rotX = 0, rotZ = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rotZ) g.rotateZ(rotZ);
  if (rotX) g.rotateX(rotX);
  if (rotY) g.rotateY(rotY);
  g.translate(x, y, z);
  return tagGeo(g, rgb, matId);
}

// Helper: push a triangle into an array with outward winding
function pushTri(arr, a, b, c) {
  arr.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
}
function pushQuad(arr, a, b, c, d) {
  pushTri(arr, a, b, c);
  pushTri(arr, a, c, d);
}

export function geoFromPositions(posArr, rgb, matId) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
  g.computeVertexNormals();
  return tagGeo(g, rgb, matId);
}

// ---------------------------------------------------------------------------
// Thick gable roof with overhanging eaves, gable infill, bargeboards & puffy snow
// Local origin: center X=0, Z=0, eave wall-top at Y=0, ridge at Y=h.
// Ridge runs along Z axis (length d), gable faces are at z = ±d/2.
// ---------------------------------------------------------------------------
export function buildGableRoofParts({
  w,
  d,
  h,
  overhangX = 0.42,
  overhangZ = 0.44,
  thick = 0.18,
  snowThick = 0.24,
  wallRgb = [0.88, 0.85, 0.8],
  timberRgb = [0.11, 0.075, 0.055],
  snowRgb = [0.76, 0.81, 0.9],
  seed = 1.0,
  includeGableWalls = true,
  includeBargeboards = true,
}) {
  const structParts = [];
  const snowParts = [];

  const hw = w * 0.5;
  const hd = d * 0.5;
  const slopeAngle = Math.atan2(h, hw);
  const cosA = Math.cos(slopeAngle);
  const sinA = Math.sin(slopeAngle);
  // Roof slope extends past the wall by overhangX horizontally
  const eaveX = hw + overhangX;
  const eaveDrop = overhangX * (h / hw);
  const eaveY = -eaveDrop;
  const slopeLen = Math.hypot(eaveX, h - eaveY);
  const roofZ = d + overhangZ * 2;

  // 1. Gable wall infill triangles (front +hd and back -hd)
  if (includeGableWalls) {
    const pos = [];
    // Front (+Z): outward normal +Z
    pushTri(pos, [-hw, -0.02, hd], [hw, -0.02, hd], [0, h, hd]);
    // Back (-Z): outward normal -Z
    pushTri(pos, [hw, -0.02, -hd], [-hw, -0.02, -hd], [0, h, -hd]);
    structParts.push(geoFromPositions(pos, wallRgb, MAT_PLASTER));

    // Gable collar tie beam & king post (dark alpine timber trim)
    const beamY = h * 0.42;
    const beamW = w * (1 - 0.42) * 0.98;
    for (const sz of [-1, 1]) {
      structParts.push(makeBox(beamW, 0.14, 0.08, 0, beamY, sz * (hd + 0.02), timberRgb, MAT_TIMBER));
      structParts.push(makeBox(0.14, h * 0.56, 0.08, 0, beamY + h * 0.28, sz * (hd + 0.02), timberRgb, MAT_TIMBER));
      structParts.push(makeBox(w + 0.06, 0.14, 0.09, 0, 0.02, sz * (hd + 0.02), timberRgb, MAT_TIMBER));
    }
  }

  // 2. Thick wooden roof slabs (left & right slopes)
  for (const sx of [-1, 1]) {
    // Midpoint along slope
    const mx = sx * (eaveX * 0.5);
    const my = (h + eaveY) * 0.5;
    // Offset slightly inward along slope normal so top surface meets the ridge cleanly
    const nx = sx * sinA;
    const ny = cosA;
    const slab = new THREE.BoxGeometry(slopeLen + 0.12, thick, roofZ);
    slab.rotateZ(-sx * slopeAngle);
    slab.translate(mx - nx * (thick * 0.45), my - ny * (thick * 0.45), 0);
    structParts.push(tagGeo(slab, timberRgb, MAT_TIMBER));
  }

  // 3. Exposed gable bargeboards / fascia trim at front & back overhang ends
  if (includeBargeboards) {
    for (const sz of [-1, 1]) {
      const bz = sz * (hd + overhangZ - 0.05);
      for (const sx of [-1, 1]) {
        const mx = sx * (eaveX * 0.5);
        const my = (h + eaveY) * 0.5;
        const board = new THREE.BoxGeometry(slopeLen + 0.16, 0.22, 0.09);
        board.rotateZ(-sx * slopeAngle);
        board.translate(mx, my - 0.06, bz);
        structParts.push(tagGeo(board, [timberRgb[0] * 0.85, timberRgb[1] * 0.85, timberRgb[2] * 0.85], MAT_TIMBER));
      }
      // Ridge finial block
      structParts.push(makeBox(0.16, 0.24, 0.14, 0, h + 0.02, bz, timberRgb, MAT_TIMBER));
    }
    // Horizontal eaves fascia boards along left & right eaves
    for (const sx of [-1, 1]) {
      structParts.push(makeBox(0.1, 0.2, roofZ, sx * (eaveX - 0.02), eaveY - 0.09, 0, timberRgb, MAT_TIMBER));
    }
  }

  // 4. Puffy rounded snow blanket sitting on top of both roof slopes (SMOOTH indexed normals!)
  // Parametric grid: u in [-1, 1] across both slopes (0 = ridge, ±1 = eave), v in [-1, 1] along Z.
  const segU = 14; // across both slopes (-1..1)
  const segV = 12; // along ridge length
  const halfZ = roofZ * 0.5 + 0.08;

  const drift = (u, v) => {
    const au = Math.abs(u);
    return (
      Math.sin(v * 3.7 + seed * 11.3 + au * 2.1) * 0.032 +
      Math.sin(v * 7.3 - seed * 5.7 + u * 4.2) * 0.015
    );
  };

  const sampleTop = (u, v) => {
    const au = Math.abs(u);
    const sx = u < 0 ? -1 : 1;
    const xBase = u * (eaveX + 0.11);
    const ridgeSmooth = Math.sqrt(au * au + 0.022) - Math.sqrt(0.022);
    const normU = ridgeSmooth / (Math.sqrt(1.022) - Math.sqrt(0.022));
    const ySlope = h - normU * (h - eaveY);
    const edgeRoundZ = Math.sqrt(Math.max(0.05, 1.0 - Math.pow(Math.abs(v), 6) * 0.72));
    const eaveBulb = 0.86 + 0.28 * Math.sin(au * Math.PI) + 0.14 * au;
    const thickHere = (snowThick * eaveBulb + drift(u, v)) * edgeRoundZ;
    const drip = Math.pow(au, 5) * (0.14 + 0.048 * Math.sin(v * 9.5 + seed * 19.0));
    const x = xBase + sx * Math.pow(au, 4) * 0.045;
    const y = ySlope + thickHere * cosA - drip;
    const z = v * halfZ;
    return [x, y, z];
  };

  const sampleBottom = (u, v) => {
    const au = Math.abs(u);
    const x = u * (eaveX + 0.06);
    const ySlope = h - au * (h - eaveY);
    const drip = Math.pow(au, 5) * (0.18 + 0.052 * Math.sin(v * 9.5 + seed * 19.0));
    const y = ySlope - 0.02 - drip;
    const z = v * (halfZ - 0.04);
    return [x, y, z];
  };

  // Build indexed mesh for smooth velvety snow normals across the entire top surface!
  const colsU = segU + 1;
  const colsV = segV + 1;
  const topVerts = [];
  const topGrid = [];
  for (let iu = 0; iu <= segU; iu++) {
    const row = [];
    const u = (iu / segU) * 2 - 1;
    for (let iv = 0; iv <= segV; iv++) {
      const v = (iv / segV) * 2 - 1;
      const pt = sampleTop(u, v);
      row.push(pt);
      topVerts.push(pt[0], pt[1], pt[2]);
    }
    topGrid.push(row);
  }
  const topIndices = [];
  for (let iu = 0; iu < segU; iu++) {
    for (let iv = 0; iv < segV; iv++) {
      const a = iu * colsV + iv;
      const b = (iu + 1) * colsV + iv;
      const c = (iu + 1) * colsV + (iv + 1);
      const dPt = iu * colsV + (iv + 1);
      // Outward +Y winding: (a, dPt, c) and (a, c, b)
      topIndices.push(a, dPt, c, a, c, b);
    }
  }
  const topSnowGeo = new THREE.BufferGeometry();
  topSnowGeo.setAttribute('position', new THREE.Float32BufferAttribute(topVerts, 3));
  topSnowGeo.setIndex(topIndices);
  topSnowGeo.computeVertexNormals();
  snowParts.push(tagGeo(topSnowGeo, snowRgb, MAT_SNOW));

  // Thick snow overhang skirts & gable end lips (crisp bevelled edge under the puffy snow)
  const skirtPos = [];
  for (let iv = 0; iv < segV; iv++) {
    const v0 = (iv / segV) * 2 - 1;
    const v1 = ((iv + 1) / segV) * 2 - 1;
    pushQuad(skirtPos, topGrid[0][iv], sampleBottom(-1, v0), sampleBottom(-1, v1), topGrid[0][iv + 1]);
    pushQuad(skirtPos, topGrid[segU][iv + 1], sampleBottom(1, v1), sampleBottom(1, v0), topGrid[segU][iv]);
  }
  for (let iu = 0; iu < segU; iu++) {
    const u0 = (iu / segU) * 2 - 1;
    const u1 = ((iu + 1) / segU) * 2 - 1;
    pushQuad(skirtPos, topGrid[iu][0], topGrid[iu + 1][0], sampleBottom(u1, -1), sampleBottom(u0, -1));
    pushQuad(skirtPos, topGrid[iu + 1][segV], topGrid[iu][segV], sampleBottom(u0, 1), sampleBottom(u1, 1));
  }
  snowParts.push(geoFromPositions(skirtPos, snowRgb, MAT_SNOW));

  return { structParts, snowParts };
}

// ---------------------------------------------------------------------------
// 3D Window (frame, sill + snow cap, optional shutters, 3D mullions, glass quad)
// ---------------------------------------------------------------------------
export function buildWindowParts({
  x,
  y,
  z,
  yaw = 0,
  w = 0.88,
  h = 1.12,
  paneId = 0,
  paneType = 0, // 0 = house window, 1 = attic/dormer, 2 = always-lit lantern/fanlight
  shutters = true,
  snowSill = true,
  mullions = true,
  frameRgb = [0.09, 0.06, 0.045],
  shutterRgb = [0.16, 0.075, 0.065],
  snowRgb = [0.76, 0.81, 0.9],
}) {
  const structParts = [];
  const snowParts = [];
  const fThick = 0.075;
  const fDepth = 0.085;

  // Build in local window coordinates (facing +Z, centered at 0,0,0), then transform
  const localStruct = [];
  const localSnow = [];

  // Frame: top lintel, bottom frame, left & right jambs
  localStruct.push(makeBox(w + fThick * 2.2, fThick * 1.15, fDepth + 0.02, 0, h * 0.5 + fThick * 0.5, fDepth * 0.45, frameRgb, MAT_TIMBER));
  localStruct.push(makeBox(fThick, h, fDepth, -w * 0.5 - fThick * 0.5, 0, fDepth * 0.42, frameRgb, MAT_TIMBER));
  localStruct.push(makeBox(fThick, h, fDepth, w * 0.5 + fThick * 0.5, 0, fDepth * 0.42, frameRgb, MAT_TIMBER));

  // Protruding sill
  localStruct.push(makeBox(w + fThick * 2.8, 0.08, 0.16, 0, -h * 0.5 - 0.04, 0.07, frameRgb, MAT_TIMBER));
  if (snowSill) {
    // Little puffy snow pillow resting on sill + tiny lintel dusting
    const sillSnow = new THREE.BoxGeometry(w + fThick * 2.4, 0.085, 0.13);
    sillSnow.translate(0, -h * 0.5 + 0.025, 0.085);
    localSnow.push(tagGeo(sillSnow, snowRgb, MAT_SNOW));
  }

  // Mullions (cross bars slightly in front of glass)
  if (mullions) {
    localStruct.push(makeBox(0.036, h, 0.03, 0, 0, 0.05, frameRgb, MAT_TIMBER));
    localStruct.push(makeBox(w, 0.036, 0.03, 0, h * 0.04, 0.05, frameRgb, MAT_TIMBER));
  }

  // Wooden shutters flanking window
  if (shutters) {
    const sw = w * 0.42;
    for (const sx of [-1, 1]) {
      localStruct.push(makeBox(sw, h + 0.04, 0.045, sx * (w * 0.5 + fThick + sw * 0.52), 0, 0.035, shutterRgb, MAT_ACCENT));
    }
  }

  // Glass pane quad with aPane (paneId, paneType)
  const glassGeo = new THREE.PlaneGeometry(w, h);
  glassGeo.translate(0, 0, 0.032);
  const ng = glassGeo.toNonIndexed();
  const cnt = ng.attributes.position.count;
  const aPane = new Float32Array(cnt * 2);
  for (let i = 0; i < cnt; i++) {
    aPane[i * 2] = paneId;
    aPane[i * 2 + 1] = paneType;
  }
  ng.setAttribute('aPane', new THREE.Float32BufferAttribute(aPane, 2));

  // Apply transform (rotateY then translate)
  const mat4 = new THREE.Matrix4()
    .makeTranslation(x, y, z)
    .multiply(new THREE.Matrix4().makeRotationY(yaw));

  for (const g of localStruct) {
    g.applyMatrix4(mat4);
    structParts.push(g);
  }
  for (const g of localSnow) {
    g.applyMatrix4(mat4);
    snowParts.push(g);
  }
  ng.applyMatrix4(mat4);

  return { structParts, snowParts, glassGeo: ng };
}

// ---------------------------------------------------------------------------
// 3D Doorway with porch canopy, snow-dusted step, festive wreath, warm sconce
// Origin at floor bottom center (y=0), facing +Z, transformed by (x, y, z, yaw)
// ---------------------------------------------------------------------------
export function buildDoorParts({
  x,
  y,
  z,
  yaw = 0,
  doorW = 0.96,
  doorH = 1.92,
  paneId = 90,
  frameRgb = [0.09, 0.06, 0.045],
  doorRgb = [0.19, 0.085, 0.06],
  snowRgb = [0.76, 0.81, 0.9],
  stoneRgb = [0.16, 0.16, 0.18],
  hasCanopy = true,
  hasWreath = true,
}) {
  const localStruct = [];
  const localSnow = [];
  const localGlass = [];

  // Stone threshold step
  localStruct.push(makeBox(doorW + 0.5, 0.18, 0.55, 0, 0.09, 0.25, stoneRgb, MAT_STONE));
  localSnow.push(makeBox(doorW + 0.42, 0.05, 0.18, 0, 0.19, 0.44, snowRgb, MAT_SNOW));

  // Door frame & planked wood door
  localStruct.push(makeBox(doorW + 0.22, doorH + 0.14, 0.1, 0, doorH * 0.5 + 0.07, 0.03, frameRgb, MAT_TIMBER));
  localStruct.push(makeBox(doorW, doorH, 0.06, 0, doorH * 0.5 + 0.04, 0.06, doorRgb, MAT_ACCENT));
  // Small glowing upper door window / fanlight
  const fan = new THREE.PlaneGeometry(doorW * 0.44, 0.34);
  fan.translate(0, doorH * 0.78, 0.095);
  const fanG = fan.toNonIndexed();
  const fc = fanG.attributes.position.count;
  const fPane = new Float32Array(fc * 2);
  for (let i = 0; i < fc; i++) { fPane[i * 2] = paneId; fPane[i * 2 + 1] = 2; }
  fanG.setAttribute('aPane', new THREE.Float32BufferAttribute(fPane, 2));
  localGlass.push(fanG);

  // Festive Christmas wreath on the door (evergreen ring + rich crimson bow + tiny lit fairy pips)
  if (hasWreath) {
    const wy = doorH * 0.54;
    const wreath = new THREE.TorusGeometry(0.22, 0.068, 5, 10);
    wreath.translate(0, wy, 0.118);
    localStruct.push(tagGeo(wreath, [0.04, 0.22, 0.08], MAT_FESTIVE));
    // Rich crimson ribbon bow + two hanging tails at top/bottom of wreath
    localStruct.push(makeBox(0.18, 0.085, 0.055, 0, wy - 0.21, 0.145, [0.78, 0.07, 0.06], MAT_FESTIVE));
    localStruct.push(makeBox(0.05, 0.15, 0.035, -0.05, wy - 0.30, 0.14, [0.72, 0.06, 0.05], MAT_FESTIVE, 0, 0, 0.22));
    localStruct.push(makeBox(0.05, 0.15, 0.035, 0.05, wy - 0.30, 0.14, [0.72, 0.06, 0.05], MAT_FESTIVE, 0, 0, -0.22));
    // 4 tiny warm fairy-light pips tucked around the wreath (paneType = 3)
    const pipAngles = [0.4, 1.9, 3.5, 5.1];
    for (let k = 0; k < pipAngles.length; k++) {
      const a = pipAngles[k];
      const pip = new THREE.BoxGeometry(0.048, 0.048, 0.048);
      pip.translate(Math.cos(a) * 0.22, wy + Math.sin(a) * 0.22, 0.165);
      const pg = pip.toNonIndexed();
      const pc = pg.attributes.position.count;
      const pPane = new Float32Array(pc * 2);
      for (let i = 0; i < pc; i++) { pPane[i * 2] = paneId + 0.11 * (k + 1); pPane[i * 2 + 1] = 3; }
      pg.setAttribute('aPane', new THREE.Float32BufferAttribute(pPane, 2));
      localGlass.push(pg);
    }
  }

  // Porch canopy with snow cushion & timber brackets
  if (hasCanopy) {
    const cw = doorW + 0.78;
    const cd = 0.75;
    const cy = doorH + 0.26;
    const roof = makeBox(cw, 0.11, cd, 0, cy, cd * 0.45, frameRgb, MAT_TIMBER, 0, 0.28, 0);
    localStruct.push(roof);
    const snowCap = makeBox(cw + 0.08, 0.15, cd + 0.08, 0, cy + 0.11, cd * 0.47, snowRgb, MAT_SNOW, 0, 0.28, 0);
    localSnow.push(snowCap);
    // Two angled support brackets
    for (const sx of [-1, 1]) {
      localStruct.push(makeBox(0.08, 0.55, 0.08, sx * (cw * 0.42), cy - 0.26, 0.24, frameRgb, MAT_TIMBER, 0, 0.55, 0));
    }
  }

  // Warm porch lantern sconce right next to the door (always warmly lit!)
  const lx = doorW * 0.5 + 0.24;
  const ly = doorH * 0.78;
  localStruct.push(makeBox(0.06, 0.06, 0.16, lx, ly + 0.1, 0.08, [0.05, 0.05, 0.06], MAT_TIMBER));
  localStruct.push(makeBox(0.16, 0.05, 0.16, lx, ly + 0.13, 0.16, [0.05, 0.05, 0.06], MAT_TIMBER));
  const lanternBulb = new THREE.BoxGeometry(0.12, 0.19, 0.12);
  lanternBulb.translate(lx, ly + 0.01, 0.16);
  const lb = lanternBulb.toNonIndexed();
  const lc = lb.attributes.position.count;
  const lPane = new Float32Array(lc * 2);
  for (let i = 0; i < lc; i++) { lPane[i * 2] = paneId + 0.37; lPane[i * 2 + 1] = 2; }
  lb.setAttribute('aPane', new THREE.Float32BufferAttribute(lPane, 2));
  localGlass.push(lb);

  const mat4 = new THREE.Matrix4()
    .makeTranslation(x, y, z)
    .multiply(new THREE.Matrix4().makeRotationY(yaw));

  for (const g of localStruct) g.applyMatrix4(mat4);
  for (const g of localSnow) g.applyMatrix4(mat4);
  for (const g of localGlass) g.applyMatrix4(mat4);

  return { structParts: localStruct, snowParts: localSnow, glassParts: localGlass };
}

// ---------------------------------------------------------------------------
// 3D Stone Chimney with cap crown & snow collar
// ---------------------------------------------------------------------------
export function buildChimneyParts({
  x,
  y,
  z,
  w = 0.62,
  h = 2.4,
  stoneRgb = [0.15, 0.11, 0.1],
  snowRgb = [0.76, 0.81, 0.9],
}) {
  const structParts = [];
  const snowParts = [];
  structParts.push(makeBox(w, h, w, x, y + h * 0.5, z, stoneRgb, MAT_STONE));
  // Projecting crown rim
  structParts.push(makeBox(w + 0.18, 0.16, w + 0.18, x, y + h - 0.04, z, [stoneRgb[0] * 0.8, stoneRgb[1] * 0.8, stoneRgb[2] * 0.8], MAT_STONE));
  // Snow collar perched around the top crown
  snowParts.push(makeBox(w + 0.16, 0.1, w + 0.16, x, y + h + 0.08, z, snowRgb, MAT_SNOW));
  return { structParts, snowParts, topPos: [x, y + h + 0.12, z] };
}

// ---------------------------------------------------------------------------
// Scalloped drooping alpine fir/spruce geometry (for forest pines & hero tree)
// Built with SMOOTH indexed normals on every arched bough tier so upper boughs
// catch soft pillowy snow while drooping lips & undersides stay deep dark spruce.
// Returns BufferGeometry with `color` storing:
//   R = snow weight on upper boughs (0..1)
//   G = bark flag (1 = bark, 0 = needles)
//   B = radial tip factor (0 = inner trunk, 1 = outer bough tip)
// ---------------------------------------------------------------------------
export function buildFirGeometry({
  tiers = 6,
  baseRadius = 0.74,
  height = 2.08,
  trunkHeight = 0.36,
  lobesBase = 7,
  droopStrength = 0.13,
  jagged = 0.2,
  seed = 13,
} = {}) {
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const parts = [];

  // Trunk
  const trunk = new THREE.CylinderGeometry(0.05, 0.115, trunkHeight + 0.3, 6);
  trunk.translate(0, (trunkHeight + 0.3) * 0.5, 0);
  const tni = trunk.toNonIndexed();
  {
    const c = tni.attributes.position.count;
    const col = new Float32Array(c * 3);
    for (let i = 0; i < c; i++) {
      col[i * 3] = 0.0; // no snow
      col[i * 3 + 1] = 1.0; // bark
      col[i * 3 + 2] = 0.0;
    }
    tni.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    if (!tni.attributes.uv) tni.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(c * 2), 2));
  }
  parts.push(tni);

  const tierInfo = [];
  const spanH = height - trunkHeight * 0.72;

  for (let ti = 0; ti < tiers; ti++) {
    const f = ti / Math.max(1, tiers - 1); // 0 at bottom tier -> 1 at top tier
    // Extend tiers almost all the way to the crown (up to 92% of height) so no bare cone sticks out!
    const yBot = trunkHeight * 0.72 + f * spanH * 0.84;
    const tierH = (spanH / tiers) * (1.42 - f * 0.22);
    const yTop = Math.min(height * 0.99, yBot + tierH);
    const rMax = baseRadius * Math.pow(1 - f * 0.86, 0.95);
    const lobes = Math.max(5, Math.round(lobesBase - f * 2.0));
    const segs = lobes * 2;
    const rotOff = ti * 1.29 + rand() * 0.45;
    const droop = droopStrength * (1 - f * 0.58);

    // Indexed upper bough canopy (apex -> shoulder ring -> drooping outer bough tips)
    // Keeping the upper canopy indexed gives smooth rounded snow-blanketed boughs!
    const uVerts = [];
    const uCols = [];
    const uIdx = [];

    const addV = (x, y, z, snow, tip) => {
      uVerts.push(x, y, z);
      uCols.push(snow, 0.0, tip);
      return (uVerts.length / 3) - 1;
    };

    const apexIdx = addV(0, yTop, 0, 0.95, 0.05);
    const midIndices = [];
    const tipIndices = [];
    const tipPts = [];
    const boughTips = [];

    for (let i = 0; i < segs; i++) {
      const ang = (i / segs) * Math.PI * 2 + rotOff;
      const isTip = i % 2 === 0;
      const jitterR = 1 + (rand() - 0.5) * jagged;
      const jitterY = (rand() - 0.5) * 0.036 * (1 - f * 0.45);
      // Softer, fuller bough lobes so silhouettes read as layered snowy fir boughs, not sharp shards
      const rTip = rMax * (isTip ? 1.06 : 0.72) * jitterR;
      const rMid = rTip * 0.62;
      // High convex shoulder arch -> upper surface faces strongly upward to hold thick winter snow!
      const yMid = yTop - tierH * (isTip ? 0.26 : 0.38) + jitterY * 0.35;
      const yTip = yBot - (isTip ? droop : -droop * 0.22) + jitterY;
      const ca = Math.cos(ang), sa = Math.sin(ang);

      const mIdx = addV(ca * rMid, yMid, sa * rMid, isTip ? 1.0 : 0.62, 0.6);
      const tIdx = addV(ca * rTip, yTip, sa * rTip, isTip ? 0.92 : 0.35, 1.0);
      midIndices.push(mIdx);
      tipIndices.push(tIdx);
      tipPts.push([ca * rTip, yTip, sa * rTip]);

      if (isTip) {
        boughTips.push({ x: ca * rTip, y: yTip + 0.03, z: sa * rTip, ang, r: rTip, midY: yMid });
      }
    }

    tierInfo.push({ ti, f, yBot, yTop, rMax, boughTips });

    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const m0 = midIndices[i], m1 = midIndices[j];
      const t0 = tipIndices[i], t1 = tipIndices[j];
      // Outward/upward winding: (apex, m1, m0), (m0, m1, t1), (m0, t1, t0)
      uIdx.push(apexIdx, m1, m0);
      uIdx.push(m0, m1, t1);
      uIdx.push(m0, t1, t0);
    }

    const upperGeo = new THREE.BufferGeometry();
    upperGeo.setAttribute('position', new THREE.Float32BufferAttribute(uVerts, 3));
    upperGeo.setAttribute('color', new THREE.Float32BufferAttribute(uCols, 3));
    upperGeo.setIndex(uIdx);
    upperGeo.computeVertexNormals();
    const upperNI = upperGeo.toNonIndexed();
    upperNI.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(upperNI.attributes.position.count * 2), 2));
    parts.push(upperNI);

    // Separate shadowed underside tuck (sharp crease at bough edge, dark needles, zero snow)
    const underPos = [];
    const underCol = [];
    const underCenter = [0, yBot + tierH * 0.16, 0];
    for (let i = 0; i < segs; i++) {
      const t0 = tipPts[i], t1 = tipPts[(i + 1) % segs];
      underPos.push(t0[0], t0[1], t0[2], t1[0], t1[1], t1[2], underCenter[0], underCenter[1], underCenter[2]);
      underCol.push(0, 0, 0.85, 0, 0, 0.85, 0, 0, 0.0);
    }
    const underGeo = new THREE.BufferGeometry();
    underGeo.setAttribute('position', new THREE.Float32BufferAttribute(underPos, 3));
    underGeo.computeVertexNormals();
    underGeo.setAttribute('color', new THREE.Float32BufferAttribute(underCol, 3));
    underGeo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((underPos.length / 3) * 2), 2));
    parts.push(underGeo);
  }

  // Subtle short snowy crown tip nestled smoothly into the top bough tier
  {
    const topH = height * 0.14;
    const topC = new THREE.ConeGeometry(baseRadius * 0.13, topH, 7);
    topC.translate(0, height - topH * 0.42, 0);
    const tc = topC.toNonIndexed();
    const n = tc.attributes.position.count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      col[i * 3] = 0.92;
      col[i * 3 + 1] = 0.0;
      col[i * 3 + 2] = 0.75;
    }
    tc.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    parts.push(tc);
  }

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  merged.userData.tierInfo = tierInfo;
  return merged;
}

// ---------------------------------------------------------------------------
// Proper bevelled 3D 5-pointed star
// ---------------------------------------------------------------------------
export function buildStarGeometry(outerR = 0.72, innerR = 0.3, depth = 0.22) {
  const pos = [];
  const pts = [];
  for (let i = 0; i < 10; i++) {
    // Start at top (+Y)
    const a = (i / 10) * Math.PI * 2 + Math.PI * 0.5;
    const r = i % 2 === 0 ? outerR : innerR;
    pts.push([Math.cos(a) * r, Math.sin(a) * r, 0]);
  }
  const front = [0, 0, depth];
  const back = [0, 0, -depth];
  for (let i = 0; i < 10; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % 10];
    // Front (+Z)
    pushTri(pos, front, p0, p1);
    // Back (-Z)
    pushTri(pos, back, p1, p0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
