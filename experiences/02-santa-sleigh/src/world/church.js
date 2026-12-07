// Village Church landmark at CHURCH = [-15, -50]:
// Stone plinth, stepped snow-capped buttresses along the nave, thick overhanging
// snow-blanketed gable roof with ridge cross, Gothic pointed-arch stained-glass
// windows with dark tracery, arched entrance with rose window & snow steps,
// tall bell tower with stone string-courses, arched belfry with visible bell,
// flared snow-dusted spire & wrought-iron pinnacle cross.
import * as THREE from 'three/webgpu';
import {
  vec2, vec3, float, mix, smoothstep, abs, sin, length, fract, step, max,
  attribute, uv, positionWorld, normalWorld, mx_noise_float,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  MAT_TIMBER, MAT_SNOW, MAT_ACCENT, MAT_STONE,
  makeBox, tagGeo, mergeTagged, buildGableRoofParts,
} from './geometry.js';
import { rad as lrad } from '../loopNodes.js';

// Helper: pointed Gothic arch quad/shape for stained-glass windows
function buildGothicWindowGeo(w, h, paneId) {
  const shape = new THREE.Shape();
  const hw = w * 0.5;
  const springY = h * 0.58;
  shape.moveTo(-hw, 0);
  shape.lineTo(hw, 0);
  shape.lineTo(hw, springY);
  shape.quadraticCurveTo(hw, h * 0.86, 0, h);
  shape.quadraticCurveTo(-hw, h * 0.86, -hw, springY);
  shape.closePath();

  const geo = new THREE.ShapeGeometry(shape, 6);
  // Normalize UVs cleanly to [0, 1]
  const pos = geo.attributes.position;
  const uvs = new Float32Array(pos.count * 2);
  const panes = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    uvs[i * 2] = (pos.getX(i) + hw) / w;
    uvs[i * 2 + 1] = pos.getY(i) / h;
    panes[i] = paneId;
  }
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aPane', new THREE.Float32BufferAttribute(panes, 1));
  return geo.toNonIndexed();
}

export function buildChurch({ scene, uTime, churchPos, groundY }) {
  const [cx, cz] = churchPos;
  const gy = groundY(cx, cz) - 0.3;
  const group = new THREE.Group();
  group.position.set(cx, gy, cz);
  group.rotation.y = 0.25;

  const structParts = [];
  const glassParts = [];

  const STONE = [0.16, 0.16, 0.19];
  const STONE_TRIM = [0.21, 0.21, 0.24];
  const STONE_DARK = [0.11, 0.11, 0.13];
  const TIMBER = [0.09, 0.06, 0.045];
  const IRON = [0.05, 0.05, 0.06];
  const SNOW = [0.76, 0.82, 0.91];

  // ---- 1. Nave (body + plinth + stepped snow-capped buttresses)
  const naveW = 7.2, naveH = 6.2, naveD = 13.2;
  structParts.push(makeBox(naveW + 0.5, 0.7, naveD + 0.5, 0, 0.35, 0, STONE_DARK, MAT_STONE));
  structParts.push(makeBox(naveW, naveH, naveD, 0, naveH * 0.5, 0, STONE, MAT_STONE));
  // Eave stone cornice band
  structParts.push(makeBox(naveW + 0.28, 0.24, naveD + 0.28, 0, naveH - 0.12, 0, STONE_TRIM, MAT_STONE));

  // Stepped Gothic buttresses along both sides of the nave (5 pairs)
  const buttZ = [-5.4, -2.7, 0.0, 2.7, 5.4];
  for (const bz of buttZ) {
    for (const sx of [-1, 1]) {
      // Lower wider buttress tier
      structParts.push(makeBox(0.75, 3.0, 0.62, sx * (naveW * 0.5 + 0.34), 1.5, bz, STONE_TRIM, MAT_STONE));
      // Snow cap on lower buttress step
      structParts.push(makeBox(0.72, 0.12, 0.62, sx * (naveW * 0.5 + 0.35), 3.06, bz, SNOW, MAT_SNOW, 0, 0, -sx * 0.25));
      // Upper narrower buttress tier
      structParts.push(makeBox(0.46, 2.6, 0.52, sx * (naveW * 0.5 + 0.2), 4.25, bz, STONE_TRIM, MAT_STONE));
      // Snow cap on upper buttress step
      structParts.push(makeBox(0.48, 0.12, 0.54, sx * (naveW * 0.5 + 0.21), 5.6, bz, SNOW, MAT_SNOW, 0, 0, -sx * 0.25));
    }
  }

  // Thick overhanging snowy gable roof over the nave
  const naveRoof = buildGableRoofParts({
    w: naveW, d: naveD, h: 3.85, overhangX: 0.55, overhangZ: 0.55,
    thick: 0.24, snowThick: 0.32, wallRgb: STONE, timberRgb: TIMBER, seed: 3.3,
  });
  for (const g of [...naveRoof.structParts, ...naveRoof.snowParts]) {
    g.translate(0, naveH, 0);
    structParts.push(g);
  }
  // Small iron cross at the back nave gable peak
  structParts.push(makeBox(0.1, 1.15, 0.1, 0, naveH + 3.85 + 0.55, -naveD * 0.5 - 0.1, IRON, MAT_TIMBER));
  structParts.push(makeBox(0.62, 0.1, 0.1, 0, naveH + 3.85 + 0.82, -naveD * 0.5 - 0.1, IRON, MAT_TIMBER));

  // ---- 2. Gothic pointed-arch stained-glass nave windows (4 per side)
  const winZ = [-4.05, -1.35, 1.35, 4.05];
  for (let k = 0; k < winZ.length; k++) {
    const wz = winZ[k];
    for (const sx of [-1, 1]) {
      // Recessed stone arch frame & snow sill
      structParts.push(makeBox(0.18, 2.7, 1.32, sx * (naveW * 0.5 + 0.04), 3.35, wz, STONE_DARK, MAT_STONE));
      structParts.push(makeBox(0.26, 0.14, 1.48, sx * (naveW * 0.5 + 0.08), 1.98, wz, STONE_TRIM, MAT_STONE));
      structParts.push(makeBox(0.22, 0.1, 1.42, sx * (naveW * 0.5 + 0.1), 2.09, wz, SNOW, MAT_SNOW));
      // Stained glass Gothic arch
      const gw = buildGothicWindowGeo(1.04, 2.6, k + (sx > 0 ? 10 : 20));
      gw.rotateY(sx * Math.PI / 2);
      gw.translate(sx * (naveW * 0.5 + 0.14), 2.08, wz);
      glassParts.push(gw);
    }
  }

  // ---- 3. Tall Bell Tower at the front (+Z = 7.4) with stone string-courses,
  //         arched wooden portal, glowing rose window, arched belfry & flared snowy spire!
  const tw = 3.9, th = 13.4, tz = 7.3;
  // Base plinth & tower shaft
  structParts.push(makeBox(tw + 0.5, 0.85, tw + 0.5, 0, 0.425, tz, STONE_DARK, MAT_STONE));
  structParts.push(makeBox(tw, th, tw, 0, th * 0.5, tz, STONE, MAT_STONE));

  // Corner tower quoins / buttresses at lower level
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      structParts.push(makeBox(0.45, 5.2, 0.45, sx * (tw * 0.5 + 0.12), 2.6, tz + sz * (tw * 0.5 + 0.12), STONE_TRIM, MAT_STONE));
      structParts.push(makeBox(0.46, 0.12, 0.46, sx * (tw * 0.5 + 0.12), 5.26, tz + sz * (tw * 0.5 + 0.12), SNOW, MAT_SNOW));
    }
  }

  // Horizontal stone string-courses with thin snow ledges!
  for (const sy of [4.6, 8.8, th - 0.18]) {
    structParts.push(makeBox(tw + 0.34, 0.24, tw + 0.34, 0, sy, tz, STONE_TRIM, MAT_STONE));
    structParts.push(makeBox(tw + 0.32, 0.08, tw + 0.32, 0, sy + 0.15, tz, SNOW, MAT_SNOW));
  }

  // Front entrance portal (+Z face of tower): stone steps, heavy arched timber door, glowing rose window above
  structParts.push(makeBox(2.5, 0.26, 0.9, 0, 0.13, tz + tw * 0.5 + 0.45, STONE_TRIM, MAT_STONE));
  structParts.push(makeBox(2.3, 0.08, 0.35, 0, 0.28, tz + tw * 0.5 + 0.7, SNOW, MAT_SNOW));
  structParts.push(makeBox(1.85, 2.85, 0.22, 0, 1.55, tz + tw * 0.5 + 0.06, STONE_DARK, MAT_STONE));
  structParts.push(makeBox(1.42, 2.48, 0.14, 0, 1.4, tz + tw * 0.5 + 0.14, [0.16, 0.08, 0.05], MAT_ACCENT));
  // Small glowing lantern hanging above church door
  const porchLantern = new THREE.BoxGeometry(0.24, 0.32, 0.24);
  porchLantern.translate(0, 3.2, tz + tw * 0.5 + 0.3);
  {
    const pl = porchLantern.toNonIndexed();
    const c = pl.attributes.position.count;
    pl.setAttribute('aPane', new THREE.Float32BufferAttribute(new Float32Array(c).fill(99), 1));
    glassParts.push(pl);
  }
  // Glowing stained-glass Rose Window above the portal (y = 6.6)
  {
    const roseRing = new THREE.TorusGeometry(0.86, 0.12, 6, 16);
    roseRing.translate(0, 6.6, tz + tw * 0.5 + 0.08);
    structParts.push(tagGeo(roseRing, STONE_DARK, MAT_STONE));
    const roseDisc = new THREE.CircleGeometry(0.8, 16);
    roseDisc.translate(0, 6.6, tz + tw * 0.5 + 0.09);
    const rd = roseDisc.toNonIndexed();
    const c = rd.attributes.position.count;
    rd.setAttribute('aPane', new THREE.Float32BufferAttribute(new Float32Array(c).fill(50), 1));
    glassParts.push(rd);
  }

  // Arched Belfry openings on all 4 sides of the tower (y = 9.5..12.1) with warm glow
  const belfryDirs = [
    { x: 0, z: tz + tw * 0.5 + 0.09, ry: 0 },
    { x: tw * 0.5 + 0.09, z: tz, ry: Math.PI / 2 },
    { x: -tw * 0.5 - 0.09, z: tz, ry: -Math.PI / 2 },
    { x: 0, z: tz - tw * 0.5 - 0.09, ry: Math.PI },
  ];
  belfryDirs.forEach((b, idx) => {
    // Stone arch surround
    structParts.push(makeBox(1.48, 2.5, 0.16, b.x, 10.75, b.z, STONE_DARK, MAT_STONE, b.ry));
    const bw = buildGothicWindowGeo(1.16, 2.32, 70 + idx);
    bw.rotateY(b.ry);
    bw.translate(b.x + Math.sin(b.ry) * 0.09, 9.6, b.z + Math.cos(b.ry) * 0.09);
    glassParts.push(bw);
  });

  // Seamless flared octagonal snow-dusted spire + wrought-iron pinnacle cross
  {
    // Lower flared eaves skirt (matches upper spire radius cleanly at y = th + 1.5)
    const flare = new THREE.CylinderGeometry(2.15, 2.95, 1.5, 8);
    flare.rotateY(Math.PI / 8);
    flare.translate(0, th + 0.72, tz);
    structParts.push(tagGeo(flare, SNOW, MAT_SNOW));
    // Tall slender octagonal spire starting seamlessly at y = th + 1.45
    const spire = new THREE.ConeGeometry(2.16, 7.6, 8);
    spire.rotateY(Math.PI / 8);
    spire.translate(0, th + 1.45 + 3.8, tz);
    structParts.push(tagGeo(spire, SNOW, MAT_SNOW));
    // Dark slate base trim under spire overhang
    const trim = new THREE.BoxGeometry(tw + 0.66, 0.24, tw + 0.66);
    trim.translate(0, th - 0.05, tz);
    structParts.push(tagGeo(trim, TIMBER, MAT_TIMBER));
    // Pinnacle wrought-iron cross
    const topY = th + 9.05;
    structParts.push(makeBox(0.11, 1.5, 0.11, 0, topY + 0.7, tz, IRON, MAT_TIMBER));
    structParts.push(makeBox(0.82, 0.11, 0.11, 0, topY + 1.05, tz, IRON, MAT_TIMBER));
  }

  // ---- 4. Build merged meshes (only 2 draw calls for the entire detailed church!)
  const structGeo = mergeTagged(structParts);
  const structMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0.02 });
  {
    const vCol = attribute('color', 'vec3');
    const aMat = attribute('aMat', 'float');
    const isSnow = smoothstep(1.5, 2.0, aMat).mul(smoothstep(2.5, 2.0, aMat));
    const isStone = smoothstep(3.5, 4.0, aMat);
    const nStone = mx_noise_float(positionWorld.mul(2.4)).mul(0.28).add(0.86);
    const nDrift = mx_noise_float(positionWorld.mul(0.65)).mul(0.5).add(0.5);
    const up = smoothstep(0.12, 0.75, normalWorld.y);
    // Spire & roof snow blends dark slate on steeper undersides into cool moonlit snow on upper faces
    const snowCol = mix(vec3(0.22, 0.25, 0.34), vec3(0.60, 0.66, 0.78), up.mul(0.75).add(nDrift.mul(0.25)));
    let col = mix(vCol, vCol.mul(nStone), isStone);
    col = mix(col, snowCol, isSnow);
    structMat.colorNode = col;
    structMat.roughnessNode = mix(float(0.94), float(0.82), isSnow);
  }
  group.add(new THREE.Mesh(structGeo, structMat));

  // Stained-glass material (warm amber/gold/rose leaded-glass tracery, softly blooming)
  const cleanGlass = glassParts.map((g) => {
    const ng = g.index ? g.toNonIndexed() : g;
    if (!ng.attributes.normal) ng.computeVertexNormals();
    for (const k of Object.keys(ng.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv' && k !== 'aPane') ng.deleteAttribute(k);
    }
    return ng;
  });
  const glassGeo = mergeGeometries(cleanGlass, false);
  for (const g of cleanGlass) g.dispose();

  const glassMat = new THREE.MeshBasicNodeMaterial();
  {
    const puv = uv();
    const aPane = attribute('aPane', 'float');
    const isRose = step(49.5, aPane).mul(step(aPane, 50.5));
    const isBelfry = step(69.5, aPane).mul(step(aPane, 80.0));
    const isLantern = step(98.5, aPane);

    // Rich stained-glass palette: warm amber-gold core with subtle rose-ruby upper arch accents
    const cGold = vec3(1.0, 0.62, 0.22);
    const cRose = vec3(0.95, 0.28, 0.14);
    const cCream = vec3(1.0, 0.80, 0.45);
    const band = smoothstep(0.52, 0.85, puv.y);
    const stained = mix(mix(cGold, cCream, smoothstep(0.2, 0.5, puv.y)), cRose, band.mul(0.65));

    // Delicate Gothic leaded tracery (vertical mullion + horizontal transoms)
    const vBar = smoothstep(0.065, 0.02, abs(puv.x.sub(0.5)));
    const hBar = smoothstep(0.055, 0.015, abs(fract(puv.y.mul(4.0)).sub(0.5)));
    // Radial spoke + concentric ring tracery for the rose window!
    const rc = puv.sub(0.5).mul(2.0);
    const rDist = length(rc);
    const roseRing = smoothstep(0.08, 0.02, abs(rDist.sub(0.46))).max(smoothstep(0.08, 0.02, abs(rDist.sub(0.88))));
    // 4 axis + 4 diagonal radial lead bars via normalized coordinates
    const rNorm = rc.div(max(rDist, 0.001));
    const spokeA = smoothstep(0.14, 0.04, abs(rNorm.x)).max(smoothstep(0.14, 0.04, abs(rNorm.y)));
    const spokeB = smoothstep(0.14, 0.04, abs(rNorm.x.sub(rNorm.y))).max(smoothstep(0.14, 0.04, abs(rNorm.x.add(rNorm.y))));
    const roseTracery = roseRing.max(spokeA.max(spokeB).mul(smoothstep(0.16, 0.28, rDist)));
    const roseColor = mix(vec3(1.0, 0.74, 0.34), vec3(0.92, 0.22, 0.10), smoothstep(0.22, 0.82, rDist));

    // Louver slats + bell silhouette in belfry
    const bellMask = smoothstep(0.28, 0.21, length(vec2(puv.x.sub(0.5).mul(1.35), puv.y.sub(0.36))));
    const louver = smoothstep(0.075, 0.02, abs(fract(puv.y.mul(7.0)).sub(0.5))).mul(0.55);

    const tracery = mix(vBar.max(hBar.mul(0.85)), roseTracery, isRose);
    const belfryShade = bellMask.mul(0.85).max(louver);
    const darkLead = mix(tracery, belfryShade, isBelfry).mul(float(1).sub(isLantern));

    const baseCol = mix(mix(stained, roseColor, isRose), vec3(1.0, 0.60, 0.22), max(isBelfry, isLantern));
    const flick = sin(uTime.mul(lrad(1.4)).add(aPane.mul(3.1))).mul(0.04).add(0.96);
    const strength = mix(float(2.15), float(3.1), isLantern);
    glassMat.colorNode = baseCol.mul(float(1).sub(darkLead.mul(0.9))).mul(flick).mul(strength);
  }
  group.add(new THREE.Mesh(glassGeo, glassMat));

  scene.add(group);

  // One warm point light illuminating the church entrance & nearby snow
  const churchLight = new THREE.PointLight(0xff9642, 55, 24, 2);
  churchLight.position.set(cx + 1.5, gy + 4.2, cz + 6.5);
  scene.add(churchLight);

  // Soft warm snow glow pools baked into groundMap around the nave windows & entrance
  const lightSpills = [
    { x: cx + 1.8, z: cz + 7.8, radius: 7.5, intensity: 0.9, color: [1.0, 0.56, 0.2] },
    { x: cx + 4.2, z: cz - 0.5, radius: 6.8, intensity: 0.65, color: [1.0, 0.52, 0.18] },
    { x: cx - 4.2, z: cz + 0.5, radius: 6.8, intensity: 0.65, color: [1.0, 0.52, 0.18] },
  ];

  return { group, lightSpills };
}
