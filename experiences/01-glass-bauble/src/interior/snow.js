import * as THREE from 'three/webgpu';
import {
  vec2, vec3, float, mix, smoothstep as tslSmoothstep, dot,
  positionLocal, positionWorld, normalLocal, transformNormalToView, bumpMap,
  cameraPosition, sin, cos, atan, max, pow, abs, fract, clamp, exp,
  mx_noise_float, mx_worley_noise_float, normalize, uniform, length
} from 'three/tsl';
import { fbm2D, smoothstep } from './utils.js';
import { uLightTime, uLightShake } from './tree.js';
import { rad, cyc as cyc_, LIGHT_HOLD, LIGHT_CYCLE_RATE } from '../loop.js';

/** Shake energy from the snow-globe sim (0 calm .. ~4 violently shaken). Set by interior.update. */
export const uSnowShake = uniform(0);
/**
 * Liquid-like slosh of the snow's outer edge (set by interior.update from a damped spring):
 * uSloshX / uSloshZ = rim height offset along +x / +z (tilt of the edge band),
 * uSloshR = uniform rim bob (all edges up / down). Units: ornament-local metres.
 */
export const uSloshX = uniform(0);
export const uSloshZ = uniform(0);
export const uSloshR = uniform(0);

export const SNOW_C = -0.455;
export const SNOW_RIM = -0.37;

/**
 * Create the deterministic snow height field function snowHeight(x, z).
 * Includes:
 *  - Smooth bowl banking up to SNOW_RIM at the inner glass wall
 *  - Organic wind-sculpted snow drifts (multi-octave fbm)
 *  - Soft snow collar piled around the central tree base
 *  - Subtle raised hillock under the back-left cottage
 *  - Gentle footprint / footpath dimples curving from cottage door toward front-left
 */
export function createSnowHeightFn({ RI = 0.95, cottagePos = { x: -0.38, z: -0.34 }, pathPoints = [] } = {}) {
  const S_RI = Math.min(RI - 0.01, 0.94);
  const RIM_R = Math.sqrt(S_RI * S_RI - SNOW_RIM * SNOW_RIM);

  return function snowHeight(x, z) {
    const dist = Math.hypot(x, z);
    const r = Math.min(dist / RIM_R, 1);

    // Smooth banking up toward the glass rim (joins cleanly at r = 1)
    const rimMask = 1 - Math.pow(r, 4.5);
    const bank = (SNOW_RIM - SNOW_C) * Math.pow(smoothstep(0.42, 1.0, r), 1.65);

    // Organic wind-carved snow drifts
    const broadDrift = fbm2D(x * 2.4 + 0.7, z * 2.4 - 1.1, 3) * 0.028;
    const midDrift = fbm2D(x * 6.2 - 2.3, z * 6.2 + 3.1, 3) * 0.011;
    const fineRipple = fbm2D(x * 16.0 + 4.0, z * 16.0 - 2.0, 2) * 0.0032;

    // Gentle snow mound banked around the central tree trunk
    const treeMound = Math.exp(-(dist * dist) / (0.16 * 0.16)) * 0.024;

    // Subtle elevated knoll beneath the alpine cottage
    const dxC = x - cottagePos.x;
    const dzC = z - cottagePos.z;
    const dC2 = dxC * dxC + dzC * dzC;
    const cottageKnoll = Math.exp(-dC2 / (0.24 * 0.24)) * 0.028;

    // Subtle footpath dimples leading from the cottage toward the tree/front
    let dimples = 0;
    for (let i = 0; i < pathPoints.length; i++) {
      const pt = pathPoints[i];
      const dx = x - pt.x;
      const dz = z - pt.z;
      const d2 = dx * dx + dz * dz;
      const rad = pt.r || 0.032;
      if (d2 < rad * rad * 4.5) {
        // Depressed center + tiny pushed-up snow rim around step
        const g = Math.exp(-d2 / (rad * rad));
        const rim = Math.exp(-Math.pow(Math.sqrt(d2) - rad * 1.15, 2) / (rad * rad * 0.45));
        dimples += (-0.0085 * g + 0.0022 * rim);
      }
    }

    const interiorDetail = (broadDrift + midDrift + fineRipple + treeMound + cottageKnoll + dimples) * rimMask;
    return SNOW_C + bank + interiorDetail;
  };
}

/**
 * Build the top sculpted snow surface (with baked contact AO + snow piles)
 * and the packed frosted lower snow bowl pressed against the glass bottom.
 */
export function buildSnow({
  RI = 0.95,
  snowHeight,
  aoDiscs = [],     // [{ x, z, r, strength, warm }]
  snowPiles = [],   // [{ x, z, r, h }] local snow heaped around gift/prop edges
  warmSpots = [],   // [{ x, z, r, color: [r,g,b], strength }]
  lanternPos = { x: -0.54, z: 0.20 },
  cottagePos = { x: -0.43, z: -0.33 }
} = {}) {
  const group = new THREE.Group();
  const S_RI = Math.min(RI - 0.01, 0.94);
  const RIM_R = Math.sqrt(S_RI * S_RI - SNOW_RIM * SNOW_RIM);

  // Local height helper adding subtle heaped snow collars against props
  function surfaceY(x, z) {
    const dist = Math.hypot(x, z);
    const r = Math.min(dist / RIM_R, 1);
    const rimMask = 1 - Math.pow(r, 5);
    let y = snowHeight(x, z);
    for (let i = 0; i < snowPiles.length; i++) {
      const p = snowPiles[i];
      const d = Math.hypot(x - p.x, z - p.z);
      // Soft collar peaking slightly outside object radius
      const ring = Math.exp(-Math.pow((d - p.r) / (p.w || 0.042), 2));
      y += ring * p.h * rimMask;
    }
    return y;
  }

  // --- Top sculpted snow disc (custom seamless polar mesh) ------------------
  const angSegs = 144;
  const radSegs = 54;
  const positions = [];
  const uvs = [];
  const colors = [];
  const indices = [];

  const tmpCol = new THREE.Color();
  const baseSnow = new THREE.Color(0.95, 0.965, 0.99);
  const shadowBlue = new THREE.Color(0.56, 0.66, 0.84);

  function computeVertexColor(x, z, y) {
    // Base AO from prop footprints
    let ao = 0;
    for (let i = 0; i < aoDiscs.length; i++) {
      const d = aoDiscs[i];
      const dist = Math.hypot(x - d.x, z - d.z);
      const t = 1 - smoothstep(d.r * 0.25, d.r * 1.45, dist);
      ao = Math.min(0.82, ao + t * d.strength);
    }
    // Slight ambient dip in low troughs of drifts
    const driftAO = smoothstep(SNOW_C + 0.015, SNOW_C - 0.024, y) * 0.18;
    ao = Math.min(0.86, ao + driftAO);

    tmpCol.copy(baseSnow).lerp(shadowBlue, ao);

    // Subtle warm candlelight/lantern glow baked gently into nearby snow
    for (let i = 0; i < warmSpots.length; i++) {
      const w = warmSpots[i];
      const dist = Math.hypot(x - w.x, z - w.z);
      const f = Math.exp(-(dist * dist) / (w.r * w.r)) * w.strength;
      tmpCol.r = Math.min(1.08, tmpCol.r + w.color[0] * f);
      tmpCol.g = Math.min(1.05, tmpCol.g + w.color[1] * f);
      tmpCol.b = Math.min(1.02, tmpCol.b + w.color[2] * f);
    }
    return [tmpCol.r, tmpCol.g, tmpCol.b];
  }

  // Vertex 0: center
  const y0 = surfaceY(0, 0);
  positions.push(0, y0, 0);
  uvs.push(0.5, 0.5);
  colors.push(...computeVertexColor(0, 0, y0));

  for (let ir = 1; ir <= radSegs; ir++) {
    // Slightly denser rings near outer rim and prop zone
    const u = ir / radSegs;
    const radius = RIM_R * Math.pow(u, 0.94);
    for (let ia = 0; ia < angSegs; ia++) {
      const a = (ia / angSegs) * Math.PI * 2;
      const x = Math.cos(a) * radius;
      const z = Math.sin(a) * radius;
      const y = ir === radSegs ? SNOW_RIM : surfaceY(x, z);
      positions.push(x, y, z);
      uvs.push(0.5 + (x / (RIM_R * 2)), 0.5 + (z / (RIM_R * 2)));
      colors.push(...computeVertexColor(x, z, y));
    }
  }

  // Center fan triangles
  for (let ia = 0; ia < angSegs; ia++) {
    const next = (ia + 1) % angSegs;
    indices.push(0, 1 + next, 1 + ia);
  }
  // Concentric ring quads
  for (let ir = 1; ir < radSegs; ir++) {
    const ring0 = 1 + (ir - 1) * angSegs;
    const ring1 = 1 + ir * angSegs;
    for (let ia = 0; ia < angSegs; ia++) {
      const next = (ia + 1) % angSegs;
      const a = ring0 + ia;
      const b = ring0 + next;
      const c = ring1 + next;
      const d = ring1 + ia;
      indices.push(a, b, c);
      indices.push(a, c, d);
    }
  }

  const topGeo = new THREE.BufferGeometry();
  topGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  topGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  topGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  topGeo.setIndex(indices);
  topGeo.computeVertexNormals();

  // --- TSL Top Snow Material ------------------------------------------------
  const snowTopMat = new THREE.MeshPhysicalNodeMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.0,
    sheen: 0.72,
    sheenColor: new THREE.Color(0.84, 0.90, 1.0),
    sheenRoughness: 0.52,
    clearcoat: 0.08,
    clearcoatRoughness: 0.45
  });

  // --- Liquid-like edge slosh --------------------------------------------------
  // Only the outer band (beyond the props, r > 0.66) moves: the edge rides up / down the
  // glass like a viscous liquid, while the centre with the tree & village stays put.
  // Rim vertices are re-projected onto the inner glass sphere so the edge never gaps.
  const BAND_IN = 0.66;
  const BAND_SPAN = Math.max(0.01, RIM_R - BAND_IN);
  const sloshAt = (p, w) => {
    const r = length(p.xz).max(1e-4);
    const n = p.xz.div(r);
    return uSloshX.mul(n.x).add(uSloshZ.mul(n.y)).add(uSloshR).mul(w);
  };
  const toSphere = (p, yNew, w) => {
    // scale xz so the point slides along the sphere wall to its new height
    const S2 = float(S_RI * S_RI);
    const ratio = S2.sub(yNew.mul(yNew)).max(1e-5).sqrt().div(S2.sub(p.y.mul(p.y)).max(1e-5).sqrt());
    const k = mix(float(1.0), ratio, w);
    return vec3(p.x.mul(k), yNew, p.z.mul(k));
  };
  {
    const p = positionLocal;
    const r = length(p.xz);
    const band = tslSmoothstep(float(BAND_IN), float(RIM_R), r);
    const tight = tslSmoothstep(float(RIM_R - 0.05), float(RIM_R), r);
    const yNew = p.y.add(sloshAt(p, band));
    snowTopMat.positionNode = toSphere(p, yNew, tight);
  }

  // Analytical slosh gradient normal tilt + multi-scale powdery micro-normal relief
  const pTop = positionLocal;
  const rTop = length(pTop.xz).max(1e-4);
  const nXZ = pTop.xz.div(rTop);
  const uBand = clamp(rTop.sub(float(BAND_IN)).div(float(BAND_SPAN)), 0.0, 1.0);
  const bandVal = uBand.mul(uBand).mul(float(3.0).sub(uBand.mul(2.0)));
  const dBandDr = uBand.mul(float(1.0).sub(uBand)).mul(float(6.0 / BAND_SPAN));
  const sloshDot = uSloshX.mul(nXZ.x).add(uSloshZ.mul(nXZ.y));
  const sloshS = sloshDot.add(uSloshR);
  // Radial + tangential gradient of dy(x, z) = sloshS * bandVal
  const gradRadX = nXZ.x.mul(sloshS).mul(dBandDr);
  const gradRadZ = nXZ.y.mul(sloshS).mul(dBandDr);
  const gradTanX = uSloshX.sub(nXZ.x.mul(sloshDot)).mul(bandVal).div(rTop);
  const gradTanZ = uSloshZ.sub(nXZ.y.mul(sloshDot)).mul(bandVal).div(rTop);
  const gradX = gradRadX.add(gradTanX);
  const gradZ = gradRadZ.add(gradTanZ);
  const baseNLocal = normalize(normalLocal);
  const sloshNLocal = normalize(vec3(baseNLocal.x.sub(gradX), baseNLocal.y, baseNLocal.z.sub(gradZ)));
  const sloshNView = transformNormalToView(sloshNLocal).normalize();

  // Multi-scale snow micro-drift & powdery granular relief
  const driftMicro = mx_noise_float(pTop.mul(18.0));
  const grainMid = mx_noise_float(pTop.mul(54.0));
  const grainFine = mx_noise_float(pTop.mul(138.0));
  const snowRelief = driftMicro.mul(0.54).add(grainMid.mul(0.30)).add(grainFine.mul(0.16));
  snowTopMat.normalNode = bumpMap(snowRelief, float(0.011), sloshNView);

  // Fine powdery micro-albedo & roughness breakup
  const powderNoise = mx_noise_float(pTop.mul(28.0)).mul(0.5).add(0.5);
  const fineGrain = grainFine.mul(0.5).add(0.5);
  snowTopMat.colorNode = mix(vec3(0.92, 0.94, 0.98), vec3(1.0, 0.995, 0.99), powderNoise.mul(0.6).add(fineGrain.mul(0.4)));
  snowTopMat.roughnessNode = mix(float(0.64), float(0.86), fineGrain);

  // --- Fine organic Worley ice-crystal glints (local-up masked, subtle shake shimmer) ---
  const viewDir = normalize(cameraPosition.sub(positionWorld));
  // Tiny view-parallax offset makes Voronoi crystal facets catch & release light naturally as you orbit
  const wPosA = pTop.mul(145.0).add(viewDir.mul(0.42));
  const wPosB = pTop.mul(235.0).add(vec3(7.3, -4.1, 11.7)).sub(viewDir.mul(0.35));
  const worleyA = mx_worley_noise_float(wPosA);
  const worleyB = mx_worley_noise_float(wPosB);
  const crystalA = tslSmoothstep(float(0.155), float(0.015), worleyA);
  const crystalB = tslSmoothstep(float(0.135), float(0.012), worleyB);
  const glintGate = mx_noise_float(pTop.mul(62.0).add(viewDir.mul(2.6))).mul(0.5).add(0.5);
  const glintSpec = pow(glintGate, float(4.0));
  const glintTwinkle = sin(uLightTime.mul(rad(1.15)).add(mx_noise_float(pTop.mul(48.0)).mul(24.0))).mul(0.24).add(0.76);
  // Local/object-space up mask so glints stay on upward-facing snow when the globe tilts
  const upMask = tslSmoothstep(float(0.35), float(0.75), sloshNLocal.y);
  // Faint shimmer boost when disturbed by shake (wires uSnowShake meaningfully)
  const shakeShimmer = float(1.0).add(clamp(uSnowShake.mul(0.35), 0.0, 0.85));
  const glintMask = crystalA.mul(0.72).add(crystalB.mul(0.55)).mul(glintSpec).mul(glintTwinkle).mul(upMask).mul(shakeShimmer);
  const glintTint = mix(vec3(0.86, 0.94, 1.0), vec3(1.0, 0.91, 0.74), crystalB);
  const glintEmissive = glintTint.mul(glintMask).mul(2.15);

  // --- Subtle animated snow-rim caustics (r3 in ~[0.74, 0.94], still when calm, alive when moving) ---
  const r3 = length(pTop);
  const rimCausticBand = tslSmoothstep(float(0.74), float(0.84), r3)
    .mul(tslSmoothstep(float(0.955), float(0.915), r3))
    .mul(upMask);
  const sloshMotion = length(vec2(uSloshX, uSloshZ)).mul(16.0)
    .add(abs(uSloshR).mul(24.0))
    .add(uSnowShake.mul(0.45));
  const causticActive = tslSmoothstep(float(0.02), float(0.32), sloshMotion);
  const causticShift = vec3(uSloshX.mul(18.0), uSloshR.mul(22.0), uSloshZ.mul(18.0));
  const cWeb1 = mx_worley_noise_float(pTop.mul(15.5).add(causticShift));
  const cWeb2 = mx_worley_noise_float(pTop.mul(22.0).sub(causticShift.mul(0.75)).add(vec3(3.7, 1.9, -2.4)));
  const causticWeb = pow(tslSmoothstep(float(0.28), float(0.86), cWeb1.mul(0.6).add(cWeb2.mul(0.4))), float(2.8));
  const causticCol = mix(vec3(0.82, 0.90, 1.0), vec3(1.0, 0.90, 0.72), tslSmoothstep(float(0.3), float(0.8), cWeb2));
  const causticEmissive = causticCol.mul(causticWeb).mul(rimCausticBand).mul(causticActive).mul(0.34);

  // --- Subtle tree fairy-light bounce on top snow (synced to the 4 programs) ---
  const T = uLightTime;
  const cyc = (LIGHT_HOLD === null ? fract(T.mul(LIGHT_CYCLE_RATE)).mul(4.0) : float(LIGHT_HOLD));
  const wOf = (k) => {
    const d = abs(fract(cyc.sub(k + 0.5).add(2.0).div(4.0)).mul(4.0).sub(2.0));
    return tslSmoothstep(float(0.62), float(0.38), d);
  };
  const wA = wOf(0), wB = wOf(1), wC = wOf(2), wD = wOf(3);
  const wSum = wA.add(wB).add(wC).add(wD).max(0.001);
  const shk = clamp(uLightShake.div(3.0), 0.0, 1.0);
  const treeRadPool = exp(rTop.mul(rTop).mul(-6.8));
  const snowAng = atan(pTop.z, pTop.x);
  // Chase: rotating warm under-canopy sweep; Twinkle: gentle shimmer; Rise: swells when wave starts at base; Alternate: warm red-gold breath
  const snowChase = cos(snowAng.sub(T.mul(rad(2.1)))).mul(0.30).add(0.72);
  const snowTwinkle = sin(T.mul(rad(2.8)).add(mx_noise_float(pTop.mul(9.0)).mul(8.0))).mul(0.22).add(0.75);
  const risePhase = fract(T.mul(cyc_(0.28)));
  const snowRise = tslSmoothstep(float(0.48), float(0.02), risePhase).mul(0.95).add(0.18);
  const snowAltBreath = sin(T.mul(rad(2.4))).mul(0.5).add(0.5);
  const snowAlt = snowAltBreath.mul(0.55).add(0.42);
  let snowLightLvl = snowChase.mul(wA).add(snowTwinkle.mul(wB)).add(snowRise.mul(wC)).add(snowAlt.mul(wD)).div(wSum);
  snowLightLvl = snowLightLvl.add(shk.mul(sin(T.mul(rad(24.0))).mul(0.25).add(0.55)));
  const snowAltCol = mix(vec3(1.0, 0.34, 0.14), vec3(1.0, 0.72, 0.30), snowAltBreath);
  const snowBounceCol = mix(vec3(1.0, 0.68, 0.28), snowAltCol, wD.div(wSum).mul(0.65));
  const treeSnowBounce = snowBounceCol.mul(snowLightLvl).mul(treeRadPool).mul(0.13);

  snowTopMat.emissiveNode = glintEmissive.add(causticEmissive).add(treeSnowBounce);

  const topMesh = new THREE.Mesh(topGeo, snowTopMat);
  topMesh.name = 'snow-top';
  group.add(topMesh);

  // --- Lower packed snow bowl pressed against bottom glass ------------------
  const thetaStart = Math.acos(SNOW_RIM / S_RI);
  const capGeo = new THREE.SphereGeometry(S_RI, 144, 34, 0, Math.PI * 2, thetaStart, Math.PI - thetaStart);
  const snowBottomMat = new THREE.MeshPhysicalNodeMaterial({
    color: 0xdbe3f0,
    roughness: 0.64,
    metalness: 0.0,
    sheen: 0.52,
    sheenColor: new THREE.Color(0.76, 0.86, 1.0),
    sheenRoughness: 0.55,
    clearcoat: 0.22,
    clearcoatRoughness: 0.34
  });

  // Slosh deformation + approximate slosh normal tilt on upper bowl rim
  const pBot = positionLocal;
  const rBotXZ = length(pBot.xz).max(1e-4);
  const nBotXZ = pBot.xz.div(rBotXZ);
  const uBotW = clamp(pBot.y.sub(float(SNOW_RIM - 0.22)).div(float(0.22)), 0.0, 1.0);
  const wBot = uBotW.mul(uBotW).mul(float(3.0).sub(uBotW.mul(2.0)));
  snowBottomMat.positionNode = toSphere(pBot, pBot.y.add(sloshAt(pBot, wBot)), wBot);

  // Perturb bowl normal slightly along the slosh tilt & pressed-glass frost crystals
  const sloshBotTilt = uSloshX.mul(nBotXZ.x).add(uSloshZ.mul(nBotXZ.y)).add(uSloshR);
  const botBaseN = normalize(normalLocal);
  const botTiltedN = normalize(vec3(
    botBaseN.x.sub(uSloshX.mul(wBot).mul(0.65)),
    botBaseN.y.add(sloshBotTilt.mul(wBot).mul(0.55)),
    botBaseN.z.sub(uSloshZ.mul(wBot).mul(0.65))
  ));
  const botNView = transformNormalToView(botTiltedN).normalize();

  // Fine frosted crystalline ice-pressed-against-glass texture (delicate micro-crystals, never blobby!)
  const frostCells = mx_worley_noise_float(pBot.mul(125.0));
  const frostFine = mx_worley_noise_float(pBot.mul(235.0).add(vec3(2.3, -1.7, 4.1)));
  const strata = mx_noise_float(pBot.mul(vec3(6.5, 16.0, 6.5))).mul(0.5).add(0.5);
  const frostMicro = mx_noise_float(pBot.mul(85.0)).mul(0.5).add(0.5);
  const frostHeight = frostCells.mul(0.42).add(frostFine.mul(0.32)).add(frostMicro.mul(0.26));
  snowBottomMat.normalNode = bumpMap(frostHeight, float(0.0075), botNView);

  // Crisp glacial-frost depth gradient + subtle crystalline ice-grain pressed against glass
  const depthFade = tslSmoothstep(float(-0.92), float(SNOW_RIM), pBot.y);
  const iceCrystalMask = tslSmoothstep(float(0.18), float(0.75), frostCells);
  const bottomTint = mix(vec3(0.46, 0.56, 0.74), vec3(0.92, 0.94, 0.99), depthFade);
  const frostedTint = mix(bottomTint, vec3(0.98, 0.99, 1.0), iceCrystalMask.mul(0.14).mul(depthFade.mul(0.55).add(0.45)));
  snowBottomMat.colorNode = frostedTint.mul(mix(float(0.94), float(1.04), strata));
  snowBottomMat.roughnessNode = mix(float(0.38), float(0.72), frostFine.mul(0.55).add(frostMicro.mul(0.45)));

  // Warm subsurface-like glow near the top lip (stronger near tree, street lantern & cottage)
  const lipBand = tslSmoothstep(float(SNOW_RIM - 0.28), float(SNOW_RIM - 0.004), pBot.y);
  const lipShallow = pow(lipBand, float(1.35));
  // Proximity to lantern & cottage along the rim + central tree scatter through the snow shelf
  const dLantern = length(pBot.xz.sub(vec2(float(lanternPos.x), float(lanternPos.z))));
  const dCottage = length(pBot.xz.sub(vec2(float(cottagePos.x), float(cottagePos.z))));
  const lanternGlow = exp(dLantern.mul(dLantern).mul(-4.8));
  const cottageGlow = exp(dCottage.mul(dCottage).mul(-4.2));
  const frontTreeScatter = tslSmoothstep(float(-0.2), float(0.75), pBot.z).mul(0.45).add(0.55);
  const warmLipAmt = lipShallow.mul(
    frontTreeScatter.mul(0.58).mul(snowLightLvl.mul(0.40).add(0.68))
      .add(lanternGlow.mul(0.95))
      .add(cottageGlow.mul(0.58))
  );
  // Subtle cool translucent frost glow + warm amber-cream subsurface bleed at the snow lip
  const coolScatter = vec3(0.26, 0.36, 0.56).mul(lipBand).mul(mix(float(0.10), float(0.16), iceCrystalMask));
  const warmSSS = vec3(1.0, 0.72, 0.36).mul(warmLipAmt).mul(0.28);
  snowBottomMat.emissiveNode = coolScatter.add(warmSSS);

  const capMesh = new THREE.Mesh(capGeo, snowBottomMat);
  capMesh.name = 'snow-bowl';
  group.add(capMesh);

  return group;
}
