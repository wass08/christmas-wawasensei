// Physically based TSL materials for artisan stoneware ceramic, creamy swirling hot chocolate,
// soft powdery/melted mini marshmallows, and glossy translucent-edged rim cocoa drips.
// Uses shared precomputed noise/Voronoi textures (zero per-fragment 3D Perlin/Worley ALU!).
import * as THREE from 'three/webgpu';
import {
  attribute, positionLocal, normalLocal, uv, texture, vec2, vec3, float, mix, smoothstep, clamp,
  length, abs, sin, cos, atan, max, bumpMap,
} from 'three/tsl';
import { MUG } from './geometry.js';
import { getSharedNoiseTextures } from '../noiseTex.js';

/**
 * Hand-thrown kiln-fired stoneware mug material:
 * - Deep Christmas oxblood / mulled-garnet glossy glaze exterior with vertical kiln-reactive pooling
 * - Warm toasted iron-clay break where glaze thins across the rounded drinking lip
 * - Warm speckled antique-cream glazed interior with subtle wet cocoa tide ring above the liquid
 * - Raw unglazed matte stoneware foot ring at the bottom
 */
export function createCeramicMaterial(isMobile = false) {
  const m = isMobile ? new THREE.MeshStandardNodeMaterial() : new THREE.MeshPhysicalNodeMaterial();
  const { noiseTile, hoarTile } = getSharedNoiseTextures();
  const p = positionLocal;
  const inside = attribute('aInside', 'float'); // 0 = exterior/handle, 0..1 across lip, 1 = interior

  // Proper cylindrical angle UV so speckles & kiln glaze NEVER stretch horizontally across curved mug!
  const angU = atan(p.z, p.x).div(6.2831853).add(0.5);
  const cylV = p.y.mul(8.5);
  const nFlow = texture(noiseTile, vec2(angU.mul(1.8), cylV.mul(0.24)));
  const nMicro = texture(noiseTile, vec2(angU.mul(5.5), cylV.mul(1.35)));
  const speckTex = texture(hoarTile, vec2(angU.mul(2.4), p.y.mul(12.0)));

  // Hand-dipped wavy foot-ring glaze line around y = 0.55..0.85 cm
  const dipWave = nFlow.g.sub(0.5).mul(0.0034);
  const footLine = p.y.add(dipWave);
  const isGlazed = smoothstep(0.0046, 0.0066, footLine);
  const glazeBead = smoothstep(0.0048, 0.0072, footLine).mul(smoothstep(0.0135, 0.0075, footLine));

  const flowNoise = nFlow.r.mul(0.62).add(nFlow.g.mul(0.28)).add(nFlow.b.mul(0.10));
  const glazeStreak = nFlow.b;
  const microVar = nMicro.g;

  // Fine artisan stoneware iron speckles fired through glaze (subtle, never dark dashes!)
  const speckMask = smoothstep(0.14, 0.045, speckTex.r).mul(smoothstep(0.45, 0.80, microVar));

  // 1. Exterior glaze: rich artisan oxblood / garnet stoneware
  const oxbloodWarm = vec3(0.245, 0.029, 0.020);
  const oxbloodMid = vec3(0.145, 0.014, 0.012);
  const oxbloodDeep = vec3(0.068, 0.006, 0.007);
  const hNorm = clamp(p.y.div(float(MUG.height)), 0.0, 1.0);
  const kilnMix = clamp(
    flowNoise.mul(0.52).add(glazeStreak.mul(0.24)).add(float(1.0).sub(hNorm).mul(0.32)).add(glazeBead.mul(0.28)),
    0.0,
    1.0,
  );
  let extCol = mix(oxbloodWarm, oxbloodMid, smoothstep(0.15, 0.60, kilnMix));
  extCol = mix(extCol, oxbloodDeep, smoothstep(0.55, 0.96, kilnMix));
  extCol = mix(extCol, vec3(0.036, 0.011, 0.008), speckMask.mul(0.58));

  // 2. Interior glaze: warm speckled stoneware cream
  const creamBase = mix(vec3(0.76, 0.69, 0.57), vec3(0.65, 0.57, 0.46), flowNoise.mul(0.45));
  let intCol = mix(creamBase, vec3(0.22, 0.14, 0.09), speckMask.mul(0.74));

  // Wet dark-chocolate tide line & froth stain clinging 1.5–5.5 mm above the liquid inside
  const stainWave = nMicro.r.sub(0.5).mul(0.0040);
  const aboveLiquid = p.y.sub(float(MUG.liquidY)).add(stainWave);
  const stainBand = smoothstep(-0.001, 0.0004, aboveLiquid).mul(smoothstep(0.0068, 0.0008, aboveLiquid));
  const cocoaStain = stainBand.mul(smoothstep(0.22, 0.78, nMicro.b)).mul(inside);
  intCol = mix(intCol, vec3(0.075, 0.028, 0.012), cocoaStain.mul(0.68));

  let glazedCol = mix(extCol, intCol, inside);

  // 3. Kiln-thinned toasted clay rim break across the top lip crest
  const lipBreakZone = smoothstep(0.0835, 0.0882, p.y)
    .mul(smoothstep(0.15, 0.55, inside).mul(smoothstep(0.95, 0.45, inside)).mul(2.4).add(0.32));
  const rimBreak = clamp(lipBreakZone.mul(mix(0.45, 1.0, nFlow.b)), 0.0, 0.78);
  const toastedRim = vec3(0.155, 0.070, 0.036);
  glazedCol = mix(glazedCol, toastedRim, rimBreak);

  // 4. Unglazed matte stoneware foot ring
  const clayGrain = nMicro.b.mul(0.6).add(nMicro.a.mul(0.4));
  const footCol = mix(vec3(0.24, 0.16, 0.11), vec3(0.36, 0.25, 0.17), clayGrain);

  const cavityAO = mix(float(1.0), smoothstep(0.045, 0.089, p.y).mul(0.52).add(0.48), inside);
  const bottomAO = smoothstep(0.0, 0.011, p.y).mul(0.24).add(0.76);
  const baseCol = mix(footCol, glazedCol, isGlazed).mul(cavityAO).mul(bottomAO);

  m.colorNode = baseCol;
  m.metalness = 0.0;

  const glazeRough = float(0.145).add(flowNoise.mul(0.06)).add(rimBreak.mul(0.14)).sub(cocoaStain.mul(0.05));
  m.roughnessNode = clamp(mix(float(0.88), glazeRough, isGlazed), 0.08, 0.94);

  if (!isMobile) {
    m.ior = 1.52;
    m.clearcoatNode = isGlazed.mul(float(1.0).sub(rimBreak.mul(0.22)));
    m.clearcoatRoughnessNode = clamp(float(0.044).add(microVar.mul(0.034)).add(rimBreak.mul(0.08)), 0.032, 0.24);

    // Single lightweight bumpMap (replaces dual bumpMap + 3D noise derivatives!)
    const wheelGrooves = sin(p.y.mul(520.0).add(nFlow.r.mul(1.8))).mul(0.22);
    const orangePeel = nMicro.r.mul(0.58).add(nMicro.b.mul(0.26));
    const surfaceHeight = mix(clayGrain.mul(1.3), wheelGrooves.add(orangePeel), isGlazed);
    m.normalNode = bumpMap(surfaceHeight, mix(float(0.0020), float(0.00054), isGlazed));
  }

  return m;
}

/**
 * Rich, velvety dark hot chocolate surface with animated thermal convection foam eddies,
 * creamy meniscus froth collar, micro-bubbles, and fine cocoa powder dusting.
 */
export function createCocoaMaterial(uTime, isMobile = false, loopT = 0) {
  const m = isMobile ? new THREE.MeshStandardNodeMaterial() : new THREE.MeshPhysicalNodeMaterial();
  const { noiseTile, hoarTile } = getSharedNoiseTextures();
  const st = uv().sub(0.5).mul(2.0);
  const rNorm = length(st);
  const p = positionLocal;

  const loopPhase = loopT > 0 ? uTime.mul((Math.PI * 2) / loopT) : null;
  const angle = loopT > 0 ? sin(loopPhase).mul(0.08) : uTime.mul(0.032);
  const ca = cos(angle);
  const sa = sin(angle);
  const rotSt = vec2(st.x.mul(ca).sub(st.y.mul(sa)), st.x.mul(sa).add(st.y.mul(ca)));

  // Fast 2D texture domain-warped creamy foam marbling (3 lookups total, zero 3D Worley/Perlin!)
  const driftA = loopT > 0
    ? vec2(sin(loopPhase).mul(0.014), cos(loopPhase).mul(0.010))
    : vec2(uTime.mul(0.004), uTime.mul(-0.003));
  const driftB = loopT > 0
    ? vec2(float(0.17), sin(loopPhase.add(1.1)).mul(0.010))
    : vec2(float(0.17), uTime.mul(0.003));
  const wTex = texture(noiseTile, rotSt.mul(0.28).add(driftA));
  const warped = rotSt.add(wTex.rg.sub(0.5).mul(0.58));
  const swTex = texture(noiseTile, warped.mul(0.42).add(driftB));
  const swirlA = swTex.r.mul(0.56).add(swTex.g.mul(0.30)).add(swTex.b.mul(0.14));
  const swirlB = swTex.b.mul(0.6).add(swTex.a.mul(0.4));

  const rimCollar = smoothstep(0.66, 0.96, rNorm).mul(mix(0.58, 1.0, swirlB));
  const centerSwirl = smoothstep(0.50, 0.78, swirlA.mul(0.72).add(swirlB.mul(0.28))).mul(0.76);
  const mDist1 = length(p.xz.sub(vec2(-0.004, 0.005)));
  const mDist2 = length(p.xz.sub(vec2(0.013, -0.005)));
  const marshFoam = max(smoothstep(0.015, 0.004, mDist1), smoothstep(0.010, 0.003, mDist2))
    .mul(mix(0.45, 0.95, swirlB)).mul(0.68);
  const foamMask = clamp(max(max(rimCollar, centerSwirl), marshFoam), 0.0, 1.0);

  // Micro-bubbles from shared tileable Voronoi texture
  const bubbleCell = texture(hoarTile, warped.mul(0.44)).r;
  const bubbleCrest = smoothstep(0.46, 0.08, bubbleCell);

  const dustMask = smoothstep(0.64, 0.86, swTex.a).mul(foamMask).mul(0.65);

  const darkCocoa = vec3(0.022, 0.0055, 0.0020);
  const richCocoa = vec3(0.052, 0.016, 0.006);
  const liquidCol = mix(darkCocoa, richCocoa, swirlB.mul(0.68));

  const cremaCol = mix(
    vec3(0.25, 0.135, 0.070),
    vec3(0.49, 0.32, 0.195),
    clamp(foamMask.mul(0.68).add(bubbleCrest.mul(0.38)), 0.0, 1.0),
  );
  let col = mix(liquidCol, cremaCol, foamMask);
  col = mix(col, vec3(0.036, 0.013, 0.006), dustMask);

  const wallShadow = smoothstep(1.0, 0.86, rNorm).mul(0.20).add(0.80);
  m.colorNode = col.mul(wallShadow);

  m.metalness = 0.0;
  m.roughnessNode = clamp(mix(float(0.048), float(0.46), foamMask).add(dustMask.mul(0.30)), 0.035, 0.90);

  if (!isMobile) {
    m.ior = 1.38;
    m.clearcoatNode = float(1.0).sub(foamMask.mul(0.82));
    m.clearcoatRoughnessNode = float(0.04).add(foamMask.mul(0.16));
    const bubbleHeight = bubbleCrest.mul(foamMask).mul(0.88).add(wTex.a.mul(0.14).mul(float(1.0).sub(foamMask)));
    m.normalNode = bumpMap(bubbleHeight, float(0.00095));
  }

  return m;
}

/**
 * Soft powdery-matte mini marshmallows with warm caramelized/cocoa-dipped melted collar
 * at the waterline and delicate cocoa-powder specks on top.
 */
export function createMarshmallowMaterial(isMobile = false) {
  const m = isMobile ? new THREE.MeshStandardNodeMaterial() : new THREE.MeshPhysicalNodeMaterial();
  const { noiseTile } = getSharedNoiseTextures();
  const p = positionLocal;
  const nL = normalLocal;

  const nM = texture(noiseTile, vec2(p.x.add(p.z.mul(0.7)).mul(48.0), p.y.mul(52.0)));
  const powder = nM.r.mul(0.55).add(nM.g.mul(0.30)).add(nM.b.mul(0.15));
  const fineGrain = nM.a;

  const meltWave = nM.r.sub(0.5).mul(0.0014);
  const meltMask = smoothstep(0.0019, -0.0008, p.y.add(meltWave));

  const dryBase = mix(vec3(0.80, 0.72, 0.61), vec3(0.91, 0.84, 0.74), powder.mul(0.65).add(0.25));
  const meltedCol = mix(vec3(0.18, 0.082, 0.036), vec3(0.46, 0.29, 0.165), smoothstep(-0.0018, 0.0010, p.y));

  const topFace = smoothstep(0.20, 0.85, nL.y);
  const cocoaDust = smoothstep(0.63, 0.85, fineGrain).mul(topFace).mul(0.46);

  let col = mix(dryBase, meltedCol, meltMask);
  col = mix(col, vec3(0.055, 0.022, 0.010), cocoaDust);

  m.colorNode = col;
  m.metalness = 0.0;
  m.roughnessNode = clamp(mix(float(0.84), float(0.14), meltMask), 0.10, 0.92);

  if (!isMobile) {
    m.clearcoatNode = meltMask.mul(0.88);
    m.clearcoatRoughnessNode = float(0.08);
    m.sheen = 0.42;
    m.sheenRoughness = 0.70;
    m.sheenColor = new THREE.Color(0xfff0d8);
  }

  return m;
}

/**
 * Glossy rich milk-chocolate drip material.
 */
export function createCocoaDripMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: true,
  });
  const st = uv();
  const s = st.x.sub(0.5).mul(2.0).abs();
  const edgeThin = smoothstep(0.45, 0.95, s);
  const beadThick = smoothstep(0.68, 0.94, st.y);

  const centerCol = vec3(0.068, 0.022, 0.009);
  const edgeCol = vec3(0.18, 0.075, 0.032);
  m.colorNode = mix(centerCol, edgeCol, edgeThin.mul(0.75).mul(float(1.0).sub(beadThick.mul(0.45))));
  m.opacityNode = smoothstep(1.0, 0.72, s).mul(0.92);

  m.roughness = 0.08;
  m.metalness = 0.0;
  return m;
}
