// Physically based TSL materials for artisan stoneware ceramic, creamy swirling hot chocolate,
// soft powdery/melted mini marshmallows, and glossy translucent-edged rim cocoa drips.
import * as THREE from 'three/webgpu';
import {
  attribute, positionLocal, normalLocal, uv, vec2, vec3, float, mix, smoothstep, clamp,
  length, pow, abs, sin, cos, max, bumpMap, mx_noise_float, mx_fractal_noise_float,
  mx_worley_noise_float,
} from 'three/tsl';
import { MUG } from './geometry.js';

/**
 * Hand-thrown kiln-fired stoneware mug material:
 * - Deep Christmas oxblood / mulled-garnet glossy glaze exterior with vertical kiln-reactive pooling
 * - Warm toasted iron-clay break where glaze thins across the rounded drinking lip
 * - Warm speckled antique-cream glazed interior with subtle wet cocoa tide ring above the liquid
 * - Raw unglazed matte stoneware foot ring at the bottom
 * - Subtle wheel-thrown throwing grooves & organic glaze orange-peel micro-undulation
 */
export function createCeramicMaterial() {
  const m = new THREE.MeshPhysicalNodeMaterial();
  const p = positionLocal;
  const inside = attribute('aInside', 'float'); // 0 = exterior/handle, 0..1 across lip, 1 = interior

  const cm = p.mul(100.0);

  // Hand-dipped wavy foot-ring glaze line around y = 0.55..0.85 cm
  const dipWave = mx_noise_float(vec3(cm.x.mul(0.85), float(1.7), cm.z.mul(0.85))).mul(0.0018);
  const footLine = p.y.add(dipWave);
  const isGlazed = smoothstep(0.0046, 0.0066, footLine);
  const glazeBead = smoothstep(0.0048, 0.0072, footLine).mul(smoothstep(0.0135, 0.0075, footLine));

  // Artisan vertical kiln-reactive glaze flow streaks & organic tonal depth
  const flowNoise = mx_fractal_noise_float(vec3(cm.x.mul(0.62), cm.y.mul(0.16), cm.z.mul(0.62)), 3, 2.0, 0.52)
    .mul(0.5).add(0.5);
  const glazeStreak = mx_noise_float(vec3(cm.x.mul(1.45), cm.y.mul(0.24), cm.z.mul(1.45))).mul(0.5).add(0.5);
  const microVar = mx_noise_float(cm.mul(1.9)).mul(0.5).add(0.5);

  // Fine artisan stoneware iron speckles fired through glaze
  const speckRaw = mx_worley_noise_float(cm.mul(5.8));
  const speckMask = smoothstep(0.16, 0.045, speckRaw).mul(smoothstep(0.32, 0.72, microVar));

  // 1. Exterior glaze: rich artisan oxblood / garnet stoneware (luminous depth, subtle kiln-flow variation)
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
  // Subtle warm kiln iron flecks & faint warm clay glow where glaze thins slightly near upper shoulder
  extCol = mix(extCol, vec3(0.036, 0.011, 0.008), speckMask.mul(0.58));

  // 2. Interior glaze: warm speckled stoneware cream
  const creamBase = mix(vec3(0.76, 0.69, 0.57), vec3(0.65, 0.57, 0.46), flowNoise.mul(0.45));
  let intCol = mix(creamBase, vec3(0.22, 0.14, 0.09), speckMask.mul(0.74));

  // Wet dark-chocolate tide line & froth stain clinging 1.5–5.5 mm above the liquid inside
  const stainWave = mx_noise_float(vec3(cm.x.mul(1.4), float(4.2), cm.z.mul(1.4))).mul(0.0022);
  const aboveLiquid = p.y.sub(float(MUG.liquidY)).add(stainWave);
  const stainBand = smoothstep(-0.001, 0.0004, aboveLiquid).mul(smoothstep(0.0068, 0.0008, aboveLiquid));
  const stainNoise = mx_noise_float(cm.mul(4.5)).mul(0.5).add(0.5);
  const cocoaStain = stainBand.mul(smoothstep(0.22, 0.78, stainNoise)).mul(inside);
  intCol = mix(intCol, vec3(0.075, 0.028, 0.012), cocoaStain.mul(0.68));

  let glazedCol = mix(extCol, intCol, inside);

  // 3. Kiln-thinned toasted clay rim break across the top lip crest
  const lipBreakZone = smoothstep(0.0835, 0.0882, p.y)
    .mul(smoothstep(0.15, 0.55, inside).mul(smoothstep(0.95, 0.45, inside)).mul(2.4).add(0.32));
  const lipNoise = mx_noise_float(cm.mul(1.5).add(vec3(3.1, 0.0, 2.4))).mul(0.5).add(0.5);
  const rimBreak = clamp(lipBreakZone.mul(mix(0.45, 1.0, lipNoise)), 0.0, 0.78);
  const toastedRim = vec3(0.155, 0.070, 0.036);
  glazedCol = mix(glazedCol, toastedRim, rimBreak);

  // 4. Unglazed matte stoneware foot ring
  const clayGrain = mx_fractal_noise_float(cm.mul(6.5), 3, 2.1, 0.5).mul(0.5).add(0.5);
  const footCol = mix(vec3(0.24, 0.16, 0.11), vec3(0.36, 0.25, 0.17), clayGrain);

  // Subtle recessed interior cavity & bottom-rim ambient occlusion
  const cavityAO = mix(float(1.0), smoothstep(0.045, 0.089, p.y).mul(0.52).add(0.48), inside);
  const bottomAO = smoothstep(0.0, 0.011, p.y).mul(0.24).add(0.76);
  const baseCol = mix(footCol, glazedCol, isGlazed).mul(cavityAO).mul(bottomAO);

  m.colorNode = baseCol;
  m.metalness = 0.0;
  m.ior = 1.52;

  const glazeRough = float(0.145).add(flowNoise.mul(0.06)).add(rimBreak.mul(0.14)).sub(cocoaStain.mul(0.05));
  m.roughnessNode = clamp(mix(float(0.88), glazeRough, isGlazed), 0.08, 0.94);

  m.clearcoatNode = isGlazed.mul(float(1.0).sub(rimBreak.mul(0.22)));
  m.clearcoatRoughnessNode = clamp(float(0.044).add(microVar.mul(0.034)).add(rimBreak.mul(0.08)), 0.032, 0.24);

  // Subtle hand-thrown potter's wheel grooves + vitreous glaze orange-peel micro-undulation
  const wheelGrooves = sin(p.y.mul(520.0).add(mx_noise_float(cm.mul(0.9)).mul(1.8))).mul(0.24);
  const orangePeel = mx_noise_float(cm.mul(2.4)).mul(0.58).add(mx_noise_float(cm.mul(5.8)).mul(0.26));
  const rawClayBump = clayGrain.mul(1.4);
  const surfaceHeight = mix(rawClayBump, wheelGrooves.add(orangePeel), isGlazed);

  m.normalNode = bumpMap(surfaceHeight, mix(float(0.0022), float(0.00058), isGlazed));
  m.clearcoatNormalNode = bumpMap(orangePeel.add(wheelGrooves.mul(0.55)), float(0.00046));

  return m;
}

/**
 * Rich, velvety dark hot chocolate surface with animated thermal convection foam eddies,
 * creamy meniscus froth collar, micro-bubbles, and fine cocoa powder dusting.
 */
export function createCocoaMaterial(uTime) {
  const m = new THREE.MeshPhysicalNodeMaterial();
  const st = uv().sub(0.5).mul(2.0);
  const rNorm = length(st);
  const p = positionLocal;

  const angle = uTime.mul(0.032);
  const ca = cos(angle);
  const sa = sin(angle);
  const rotSt = vec2(st.x.mul(ca).sub(st.y.mul(sa)), st.x.mul(sa).add(st.y.mul(ca)));

  // Domain-warped organic creamy foam marbling
  const warpX = mx_noise_float(vec3(rotSt.mul(2.2), uTime.mul(0.022).add(1.3)));
  const warpY = mx_noise_float(vec3(rotSt.mul(2.2).add(vec2(5.2, 2.7)), uTime.mul(0.022).add(3.1)));
  const warped = rotSt.add(vec2(warpX, warpY).mul(0.32));

  const swirlA = mx_fractal_noise_float(vec3(warped.mul(2.9), uTime.mul(0.016)), 3, 2.1, 0.52).mul(0.5).add(0.5);
  const swirlB = mx_noise_float(vec3(warped.mul(6.8).add(vec2(2.3, 7.1)), uTime.mul(0.018))).mul(0.5).add(0.5);

  // Creamy froth collar along meniscus + organic drifting marbled wisps + subtle foam halo around marshmallows
  const rimCollar = smoothstep(0.66, 0.96, rNorm).mul(mix(0.58, 1.0, swirlB));
  const centerSwirl = smoothstep(0.50, 0.78, swirlA.mul(0.72).add(swirlB.mul(0.28))).mul(0.76);
  // Subtle surface-tension micro-foam clinging right around the central marshmallow cluster
  const mDist1 = length(p.xz.sub(vec2(-0.004, 0.005)));
  const mDist2 = length(p.xz.sub(vec2(0.013, -0.005)));
  const marshFoam = max(smoothstep(0.015, 0.004, mDist1), smoothstep(0.010, 0.003, mDist2))
    .mul(mix(0.45, 0.95, swirlB)).mul(0.68);
  const foamMask = clamp(max(max(rimCollar, centerSwirl), marshFoam), 0.0, 1.0);

  // Fine micro-bubbles inside the creamy froth
  const bubbleCell = mx_worley_noise_float(vec3(warped.mul(28.0), float(0.8)));
  const fineBubble = mx_worley_noise_float(vec3(warped.mul(56.0), float(2.1)));
  const bubbleCrest = smoothstep(0.46, 0.08, bubbleCell).mul(0.65).add(smoothstep(0.46, 0.10, fineBubble).mul(0.35));

  // Delicate dusting of cocoa powder resting on lighter froth patches
  const dustNoise = mx_noise_float(vec3(rotSt.mul(38.0), float(4.2))).mul(0.5).add(0.5);
  const dustMask = smoothstep(0.66, 0.87, dustNoise).mul(foamMask).mul(0.65);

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
  m.ior = 1.38;
  m.roughnessNode = clamp(mix(float(0.048), float(0.46), foamMask).add(dustMask.mul(0.30)), 0.035, 0.90);
  m.clearcoatNode = float(1.0).sub(foamMask.mul(0.82));
  m.clearcoatRoughnessNode = float(0.04).add(foamMask.mul(0.16));

  const ripple = mx_noise_float(vec3(p.xz.mul(68.0), uTime.mul(0.16))).mul(0.14);
  const bubbleHeight = bubbleCrest.mul(foamMask).mul(0.88).add(ripple.mul(float(1.0).sub(foamMask)));
  m.normalNode = bumpMap(bubbleHeight, float(0.00105));

  return m;
}

/**
 * Soft powdery-matte mini marshmallows with warm caramelized/cocoa-dipped melted collar
 * at the waterline and delicate cocoa-powder specks on top.
 */
export function createMarshmallowMaterial() {
  const m = new THREE.MeshPhysicalNodeMaterial();
  const p = positionLocal;
  const nL = normalLocal;

  const mm = p.mul(1000.0);
  const powder = mx_fractal_noise_float(mm.mul(0.55), 3, 2.0, 0.5).mul(0.5).add(0.5);
  const fineGrain = mx_noise_float(mm.mul(2.5)).mul(0.5).add(0.5);

  // Melted cocoa-soaked waterline collar around the warm bottom half
  const meltWave = mx_noise_float(mm.mul(0.35)).mul(0.0008);
  const meltMask = smoothstep(0.0019, -0.0008, p.y.add(meltWave));

  // Warm creamy vanilla marshmallow body + subtle golden toasted/warm ambient shading
  const dryBase = mix(vec3(0.80, 0.72, 0.61), vec3(0.91, 0.84, 0.74), powder.mul(0.65).add(0.25));
  const meltedCol = mix(vec3(0.18, 0.082, 0.036), vec3(0.46, 0.29, 0.165), smoothstep(-0.0018, 0.0010, p.y));

  // Delicate cocoa-powder dusting settling on top faces
  const topFace = smoothstep(0.20, 0.85, nL.y);
  const cocoaDust = smoothstep(0.63, 0.85, fineGrain).mul(topFace).mul(0.46);

  let col = mix(dryBase, meltedCol, meltMask);
  col = mix(col, vec3(0.055, 0.022, 0.010), cocoaDust);

  m.colorNode = col;
  m.metalness = 0.0;
  m.roughnessNode = clamp(mix(float(0.84), float(0.14), meltMask), 0.10, 0.92);
  m.clearcoatNode = meltMask.mul(0.88);
  m.clearcoatRoughnessNode = float(0.08);

  const bumpH = powder.mul(0.6).add(fineGrain.mul(0.4));
  m.normalNode = bumpMap(bumpH, mix(float(0.00050), float(0.00014), meltMask));

  m.sheen = 0.42;
  m.sheenRoughness = 0.70;
  m.sheenColor = new THREE.Color(0xfff0d8);

  return m;
}

/**
 * Glossy rich milk-chocolate drip material (warm chocolate-brown with slightly translucent caramel rim,
 * never harsh ink-black!).
 */
export function createCocoaDripMaterial() {
  const m = new THREE.MeshPhysicalNodeMaterial({
    transparent: true,
    depthWrite: true,
  });
  const st = uv();
  const s = st.x.sub(0.5).mul(2.0).abs(); // 0 at center of drip, 1 at edges
  const edgeThin = smoothstep(0.45, 0.95, s);
  const beadThick = smoothstep(0.68, 0.94, st.y);

  // Rich warm dark-milk chocolate center -> translucent warm caramel-cocoa thin edge
  const centerCol = vec3(0.068, 0.022, 0.009);
  const edgeCol = vec3(0.18, 0.075, 0.032);
  m.colorNode = mix(centerCol, edgeCol, edgeThin.mul(0.75).mul(float(1.0).sub(beadThick.mul(0.45))));
  m.opacityNode = smoothstep(1.0, 0.72, s).mul(0.92);

  m.roughness = 0.075;
  m.metalness = 0.0;
  m.clearcoat = 1.0;
  m.clearcoatRoughness = 0.04;
  m.ior = 1.44;
  return m;
}
