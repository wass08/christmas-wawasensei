// Photorealistic frosted window glass shader (WebGPU TSL):
//   - Two-scale smooth glassy fern frost: GPU Kobayashi macro stems + flank-aware V-chevron ±60°
//     faceted feather blades anchored to each frond's exact crystallographic axes & growth vector.
//   - Photographic multi-scale frozen-condensation veil with soft organic patches, subtle days-old
//     wipe smears, silky smooth thinner zones where bokeh lights glow more clearly, and localized
//     sparkling granular hoarfrost toward thicker patches and cold edges (zero uniform sandpaper!).
//   - Milky micro-droplet breath condensation + wet finger-wipe & drip-trail meniscus + Fresnel.
//   - Precomputed noise/Voronoi/veil textures eliminate 16 3D Perlin + 9-cell Voronoi ALU/px!
import * as THREE from 'three/webgpu';
import {
  Fn, uv, screenUV, texture, vec2, vec3, vec4, float, smoothstep, mix, clamp, length, dot,
  max, min, pow, abs, exp, sin, cos, floor, fract, hash, normalize, select,
  positionWorld, cameraPosition,
} from 'three/tsl';
import { getSharedNoiseTextures } from './noiseTex.js';

// Smooth, Nyquist-clean geometric ice feather blade array along axis `ax` (perpendicular `perp`).
// Produces smooth glossy triangular crystal prisms that taper to razor-sharp points at the frond
// margin with clean dark glass V-gaps between blades — ZERO streaks, ZERO aliasing stipple!
function featherBlades(mm, ax, perp, env, spacing, seedOff) {
  const s = dot(mm, perp).div(spacing);
  const t = dot(mm, ax);
  const lane = floor(s);
  const u = fract(s).sub(0.5); // -0.5..+0.5 across each blade

  const r1 = fract(sin(lane.mul(127.1).add(seedOff)).mul(43758.5453));
  const r2 = fract(sin(lane.mul(269.5).add(seedOff.mul(1.7)).add(13.3)).mul(43758.5453));
  const segMod = sin(t.mul(0.20).add(r1.mul(6.2831853))).mul(0.20).add(0.84);
  const reach = clamp(env.mul(mix(0.62, 1.32, r2)).mul(segMod), 0.0, 1.0);

  const halfW = pow(reach, 0.80).mul(0.40);
  const distNorm = abs(u).div(max(halfW, 0.02));

  const h = clamp(float(1.0).sub(distNorm), 0.0, 1.0).mul(smoothstep(0.04, 0.16, reach));
  const cov = smoothstep(1.08, 0.66, distNorm).mul(smoothstep(0.05, 0.18, reach));
  const edge = smoothstep(1.12, 0.72, distNorm).mul(smoothstep(0.28, 0.76, distNorm)).mul(smoothstep(0.06, 0.18, reach));
  const crest = smoothstep(0.42, 0.0, distNorm).mul(smoothstep(0.08, 0.22, reach));
  const smoothSign = clamp(u.div(max(halfW.mul(0.28), 0.035)), -1.0, 1.0);
  const slope = perp.mul(smoothSign.negate()).mul(cov).mul(mix(0.45, 1.0, reach));

  return { h, cov, edge, crest, slope };
}

export function createGlassMaterial({ frost, streetTex, diffuseTex, wideDiffTex, u, layout, isMobile = false, loopT = 0 }) {
  const m = new THREE.MeshBasicNodeMaterial();
  const W = frost.W, H = frost.H;
  const px = vec2(1 / W, 1 / H);
  const { noiseTile, hoarTile, veilMap } = getSharedNoiseTextures();
  const twinkleRate = loopT > 0
    ? (Math.max(1, Math.round((0.38 * loopT) / (Math.PI * 2))) * Math.PI * 2) / loopT
    : 0.38;

  const fXS = float(layout.xS), fYR = float(layout.yR), fYT = float(layout.yT), fXB = float(layout.xB ?? 9.0);
  const fBarH = float(layout.barHalf ?? 0.014);
  const paneMeters = vec2(layout.rx1 - layout.rx0, layout.ry1 - layout.ry0);

  m.colorNode = Fn(() => {
    const st0 = uv();
    const wp = positionWorld;
    // Physical pane coordinates in millimeters (identical scale on desktop & portrait/mobile!)
    const mm = st0.mul(paneMeters).mul(1000.0);

    // 3D view & light vectors for the oblique photographic camera
    const V = normalize(cameraPosition.sub(wp));
    const ndv = clamp(V.z, 0.05, 1.0);
    const fresnel = float(0.04).add(float(0.96).mul(pow(float(1).sub(ndv), 5.0)));
    const Lroom = normalize(vec3(0.75, 0.48, 1.08).sub(wp));
    const Hroom = normalize(Lroom.add(V));
    const Lout = normalize(vec3(-0.22, 0.35, -0.92));

    // Read frost solver fields
    const c = texture(frost.tex, st0);
    const phi = c.x;
    const fog = c.y;
    const water = c.z;
    const thk = c.w;

    const stNearest = floor(st0.mul(vec2(W, H))).add(0.5).div(vec2(W, H));
    const g2 = texture(frost.tex2, st0);
    const dirSmooth = g2.xy;
    const envBlur = g2.z;
    const baseOrient = texture(frost.tex2, stNearest).w;
    // Continuous frozen-condensation / hoarfrost veil field
    const t3 = texture(frost.tex3, st0);
    const veilField = t3.x;
    const hasFullMode = smoothstep(0.02, 0.16, t3.y);

    // Precomputed photographic pane-wide veil variation, smears, grain roughness, and tileable grain
    const vMap = texture(veilMap, st0);
    const veilThickMod = vMap.r;   // macro clouds + thinner glowing zones + days-old wipe smears
    const veilWisp = vMap.g;       // wispy frost veins & faint wipe-arc streaks
    const grainRough = vMap.b;     // silky low in thin/wiped zones, crisp granular in thicker frost drifts
    const rimeNoise = vMap.a;      // organic cold-edge rime & fern proximity noise

    // Two fast tileable smooth noise lookups replace all 16 3D Perlin noise calls!
    const nFine = texture(noiseTile, mm.mul(0.0046));
    const nMicro = texture(noiseTile, mm.mul(0.024).add(vec2(0.37, 0.19)));

    // Single bilinear fetch into 64-cell tileable Voronoi crystal texture (replaces 9-cell loop!)
    const hoarSample = texture(hoarTile, mm.mul(0.0414).add(vec2(0.11, 0.07)));
    const hoarF1 = hoarSample.r;
    const hoarId = hoarSample.g;
    const hoarTiltVec = hoarSample.ba.mul(2.0).sub(1.0);
    const hoarSpark = smoothstep(0.52, 0.05, hoarF1);

    // Exact same graceful botanical curl as frost.js makeAux
    const curl = sin(st0.x.mul(6.8).add(st0.y.mul(4.9))).mul(mix(0.28, 0.38, hasFullMode))
      .add(cos(st0.x.mul(3.8).sub(st0.y.mul(6.4))).mul(mix(0.15, 0.22, hasFullMode)));
    const theta = baseOrient.add(curl);

    // 3 hexagonal Ih ice crystallographic axes (0°, +60°, +120°)
    const u0 = vec2(cos(theta), sin(theta));
    const u1 = vec2(cos(theta.add(1.04719755)), sin(theta.add(1.04719755)));
    const u2 = vec2(cos(theta.add(2.09439510)), sin(theta.add(2.09439510)));
    const p0 = vec2(u0.y.negate(), u0.x);
    const p1 = vec2(u1.y.negate(), u1.x);
    const p2 = vec2(u2.y.negate(), u2.x);

    // Reuse 2.5-cell samples for macro crystal dome gradient; compute continuous scallop-free
    // meniscus gradient directly from the cleared-vs-frosted/fogged boundary weighted by wet water film!
    const e2 = px.mul(2.5);
    const sL2 = texture(frost.tex, st0.sub(vec2(e2.x, 0)));
    const sR2 = texture(frost.tex, st0.add(vec2(e2.x, 0)));
    const sD2 = texture(frost.tex, st0.sub(vec2(0, e2.y)));
    const sU2 = texture(frost.tex, st0.add(vec2(0, e2.y)));
    const domeGrad = vec2(sR2.x.sub(sL2.x), sU2.x.sub(sD2.x));

    const wetPresent = smoothstep(0.025, 0.095, water);
    let grad, lapLocal, wgrad;
    if (isMobile) {
      grad = domeGrad.mul(0.55);
      lapLocal = phi.sub(sL2.x.add(sR2.x).add(sD2.x).add(sU2.x).mul(0.25));
      const vL2 = texture(frost.tex3, st0.sub(vec2(e2.x, 0))).x;
      const vR2 = texture(frost.tex3, st0.add(vec2(e2.x, 0))).x;
      const vD2 = texture(frost.tex3, st0.sub(vec2(0, e2.y))).x;
      const vU2 = texture(frost.tex3, st0.add(vec2(0, e2.y))).x;
      const bL = clamp(vL2.mul(1.8).add(sL2.y).add(sL2.x.mul(0.7)), 0.0, 1.0);
      const bR = clamp(vR2.mul(1.8).add(sR2.y).add(sR2.x.mul(0.7)), 0.0, 1.0);
      const bD = clamp(vD2.mul(1.8).add(sD2.y).add(sD2.x.mul(0.7)), 0.0, 1.0);
      const bU = clamp(vU2.mul(1.8).add(sU2.y).add(sU2.x.mul(0.7)), 0.0, 1.0);
      wgrad = vec2(bR.sub(bL), bU.sub(bD)).mul(wetPresent).mul(0.22);
    } else {
      const sL1 = texture(frost.tex, st0.sub(vec2(px.x, 0)));
      const sR1 = texture(frost.tex, st0.add(vec2(px.x, 0)));
      const sD1 = texture(frost.tex, st0.sub(vec2(0, px.y)));
      const sU1 = texture(frost.tex, st0.add(vec2(0, px.y)));
      grad = vec2(sR1.x.sub(sL1.x), sU1.x.sub(sD1.x));
      lapLocal = phi.sub(sL1.x.add(sR1.x).add(sD1.x).add(sU1.x).mul(0.25));
      const eM = px.mul(1.5);
      const vL = texture(frost.tex3, st0.sub(vec2(eM.x, 0))).x;
      const vR = texture(frost.tex3, st0.add(vec2(eM.x, 0))).x;
      const vD = texture(frost.tex3, st0.sub(vec2(0, eM.y))).x;
      const vU = texture(frost.tex3, st0.add(vec2(0, eM.y))).x;
      const bL = clamp(vL.mul(1.8).add(sL1.y).add(sL1.x.mul(0.7)), 0.0, 1.0);
      const bR = clamp(vR.mul(1.8).add(sR1.y).add(sR1.x.mul(0.7)), 0.0, 1.0);
      const bD = clamp(vD.mul(1.8).add(sD1.y).add(sD1.x.mul(0.7)), 0.0, 1.0);
      const bU = clamp(vU.mul(1.8).add(sU1.y).add(sU1.x.mul(0.7)), 0.0, 1.0);
      wgrad = vec2(bR.sub(bL), bU.sub(bD)).mul(wetPresent).mul(0.26);
    }
    const gradMag = length(grad);

    // ---- FLANK-AWARE V-CHEVRON ±60° FEATHER BLADE SELECTION ----
    const dl = length(dirSmooth);
    const dNorm = select(dl.greaterThan(0.08), dirSmooth.div(dl.max(1e-4)), u0);
    const dPerp = vec2(dNorm.y.negate(), dNorm.x);

    const bPos = dNorm.mul(0.5).add(dPerp.mul(0.8660254));
    const bNeg = dNorm.mul(0.5).sub(dPerp.mul(0.8660254));

    const side = dot(domeGrad, dPerp);
    const flankNeg = smoothstep(-0.14, 0.14, side);
    const flankPos = float(1.0).sub(flankNeg);

    const alignPos0 = pow(abs(dot(u0, bPos)), 5.0);
    const alignPos1 = pow(abs(dot(u1, bPos)), 5.0);
    const alignPos2 = pow(abs(dot(u2, bPos)), 5.0);
    const alignNeg0 = pow(abs(dot(u0, bNeg)), 5.0);
    const alignNeg1 = pow(abs(dot(u1, bNeg)), 5.0);
    const alignNeg2 = pow(abs(dot(u2, bNeg)), 5.0);

    const wFlank0 = clamp(alignPos0.mul(flankPos).add(alignNeg0.mul(flankNeg)), 0.0, 1.0);
    const wFlank1 = clamp(alignPos1.mul(flankPos).add(alignNeg1.mul(flankNeg)), 0.0, 1.0);
    const wFlank2 = clamp(alignPos2.mul(flankPos).add(alignNeg2.mul(flankNeg)), 0.0, 1.0);

    // ---- TWO-SCALE SMOOTH GLASSY FERN GEOMETRY ----
    const stemCore = smoothstep(mix(0.60, 0.74, hasFullMode), mix(0.88, 0.96, hasFullMode), phi);
    const stemSpine = smoothstep(0.012, 0.14, lapLocal).mul(smoothstep(0.40, 0.74, phi));

    const envPrimary = clamp(envBlur.mul(mix(1.26, 0.92, hasFullMode)).add(phi.mul(mix(0.18, 0.06, hasFullMode))), 0.0, 1.0);
    const spA = mix(float(2.15), float(1.36), hasFullMode);
    const nA0 = featherBlades(mm, u0, p0, envPrimary.mul(wFlank0), spA, float(3.1));
    const nA1 = featherBlades(mm, u1, p1, envPrimary.mul(wFlank1), spA, float(17.4));
    const nA2 = featherBlades(mm, u2, p2, envPrimary.mul(wFlank2), spA, float(31.7));

    const covA = max(max(nA0.cov, nA1.cov), nA2.cov);
    const edgeA = max(max(nA0.edge, nA1.edge), nA2.edge);
    const crestA = max(max(nA0.crest, nA1.crest), nA2.crest);
    const hA = max(max(nA0.h, nA1.h), nA2.h);
    const needleSlopeA = nA0.slope.add(nA1.slope).add(nA2.slope);

    let covB = float(0.0), edgeB = float(0.0), crestB = float(0.0), hB = float(0.0);
    let needleSlopeB = vec2(0.0);
    if (!isMobile) {
      const envFine = clamp(envBlur.mul(mix(1.24, 1.04, hasFullMode)).sub(0.10), 0.0, 1.0);
      const spB = mix(float(1.28), float(0.80), hasFullMode);
      const nB0 = featherBlades(mm, u0, p0, envFine.mul(wFlank0), spB, float(53.2));
      const nB1 = featherBlades(mm, u1, p1, envFine.mul(wFlank1), spB, float(71.8));
      const nB2 = featherBlades(mm, u2, p2, envFine.mul(wFlank2), spB, float(89.5));
      covB = max(max(nB0.cov, nB1.cov), nB2.cov);
      edgeB = max(max(nB0.edge, nB1.edge), nB2.edge);
      crestB = max(max(nB0.crest, nB1.crest), nB2.crest);
      hB = max(max(nB0.h, nB1.h), nB2.h);
      needleSlopeB = nB0.slope.add(nB1.slope).add(nB2.slope);
    }

    const hNeedles = hA.mul(0.78).add(hB.mul(0.28));
    const a = clamp(max(stemCore.mul(0.95), max(covA, covB.mul(0.76))), 0.0, 1.0);

    const outerTipMask = float(1.0).sub(stemCore.mul(0.72));
    const hubSoft = float(1.0).sub(stemCore.mul(0.30));
    const stemEdge = smoothstep(0.34, 0.74, phi).mul(clamp(gradMag.mul(1.45), 0.0, 1.0)).mul(0.64);
    const sharpRim = clamp(max(max(edgeA.mul(0.86).mul(hubSoft), edgeB.mul(0.38).mul(outerTipMask)), stemEdge), 0.0, 1.0);
    const spine = clamp(max(stemSpine.mul(1.18), max(crestA.mul(0.90).mul(hubSoft), crestB.mul(0.30).mul(outerTipMask))), 0.0, 1.0).mul(a);

    // ---- Localized Granular Hoarfrost / Rime (cold putty corners & organic frost-base clusters) ----
    const dFrameL = smoothstep(0.056, 0.0, wp.x.sub(fXS));
    const dFrameB = smoothstep(0.062, 0.0, wp.y.sub(fYR));
    const dFrameT = smoothstep(0.042, 0.0, fYT.sub(wp.y));
    const dFrameBar = smoothstep(0.025, 0.0, abs(wp.x.sub(fXB)).sub(fBarH));
    const edgeCold = max(max(dFrameL, dFrameB), max(dFrameT, dFrameBar));

    const fProxL = smoothstep(0.19, 0.0, wp.x.sub(fXS));
    const fProxB = smoothstep(0.21, 0.0, wp.y.sub(fYR));
    const fProxT = smoothstep(0.13, 0.0, fYT.sub(wp.y));
    const fProxBar = smoothstep(0.11, 0.0, abs(wp.x.sub(fXB)).sub(fBarH));
    const fCornerBL = smoothstep(0.28, 0.0, length(vec2(wp.x.sub(fXS), wp.y.sub(fYR))));
    const fernEdgeProx = clamp(
      max(max(fProxL, fProxB), max(fProxT, fProxBar)).add(fCornerBL.mul(0.42)).mul(mix(0.75, 1.25, rimeNoise)),
      0.0,
      1.0,
    );
    const fernFade = mix(float(1.0), mix(float(0.24), float(0.95), fernEdgeProx), hasFullMode);

    const rimeZone = smoothstep(0.38, 0.88, edgeCold.mul(1.12).add(thk.mul(0.20)).mul(mix(0.28, 1.48, rimeNoise)));
    const rimeEdgeMode = clamp(max(a, smoothstep(0.22, 0.65, envBlur).mul(edgeCold)).mul(rimeZone).mul(mix(0.40, 1.15, hoarSpark)), 0.0, 1.0);
    const softPuttyBand = max(
      max(smoothstep(0.044, 0.0, wp.x.sub(fXS)), smoothstep(0.052, 0.0, wp.y.sub(fYR))),
      max(smoothstep(0.032, 0.0, fYT.sub(wp.y)), smoothstep(0.022, 0.0, abs(wp.x.sub(fXB)).sub(fBarH))),
    );
    const rimeFullMode = clamp(
      softPuttyBand.mul(mix(0.45, 1.25, rimeNoise)).mul(mix(0.65, 1.15, hoarSpark)).mul(veilField).mul(0.62),
      0.0,
      0.65,
    );
    const rime = mix(rimeEdgeMode, rimeFullMode, hasFullMode);

    const cornerCold = smoothstep(0.085, 0.0, min(wp.x.sub(fXS), wp.y.sub(fYR)))
      .add(smoothstep(0.032, 0.0, abs(wp.x.sub(fXB)).sub(fBarH)).mul(0.60));
    const frostDust = smoothstep(0.84, 0.98, hoarId)
      .mul(smoothstep(0.32, 0.04, hoarF1))
      .mul(clamp(cornerCold.mul(smoothstep(0.32, 0.78, rimeNoise)), 0.0, 1.0))
      .mul(float(1.0).sub(a))
      .mul(float(1.0).sub(smoothstep(0.04, 0.22, water)));

    // ---- Photographic Multi-Scale Frozen-Condensation Veil (NO uniform sandpaper!) ----
    // Combines large organic frost patches, days-old curved wipe smears, thinner luminous zones,
    // and silky-vs-granular grain modulation so the center pane reads like real cold glass.
    const hasVeil = smoothstep(0.015, 0.14, veilField);
    const veilMicro = nMicro.g.mul(0.55).add(nMicro.b.mul(0.45));
    const veilPatch = clamp(
      veilThickMod.mul(0.72).add(nFine.r.mul(0.18)).add(nFine.b.mul(0.10)),
      0.0,
      1.0,
    );
    const fernSkirt = smoothstep(0.06, 0.55, envBlur).mul(0.08).mul(fernFade);
    const veilRaw = clamp(
      veilField.mul(mix(0.34, 1.38, veilPatch))
        .add(veilWisp.mul(veilField).mul(0.13))
        .add(fernSkirt.mul(hasVeil)),
      0.0,
      1.0,
    ).mul(hasVeil);

    // Break up "sandpaper": silky smooth condensation in thin middle pockets & old wipe smears,
    // fine crystalline hoarfrost grain concentrated in thicker frost patches & cold frame borders!
    const grainAmp = clamp(
      grainRough.mul(0.88).add(edgeCold.mul(0.55)).add(smoothstep(0.46, 0.85, veilRaw).mul(0.35)),
      0.10,
      1.0,
    );
    const hoarMod = mix(
      mix(0.95, 1.05, nFine.g), // silky smooth soft frost in thin/wiped zones
      mix(0.76, 1.18, hoarSpark), // crisp granular micro-crystals in thicker drifts
      grainAmp,
    );
    const veilGrain = clamp(veilRaw.mul(hoarMod), 0.0, 1.0);
    const veilCryst = smoothstep(0.48, 0.05, hoarF1)
      .mul(mix(0.42, 1.0, hoarId))
      .mul(veilRaw)
      .mul(mix(0.22, 1.0, grainAmp));

    const totalIce = clamp(max(max(a, veilGrain.mul(0.92)), max(rime.mul(0.85), frostDust.mul(0.90))), 0.0, 1.0);

    // ---- Smooth 3D Glassy Faceted Crystal Normal ----
    const stemSlope = grad.mul(-2.6).add(domeGrad.mul(-2.0)).mul(stemCore);
    const fernSlopeWeight = mix(float(1.0), fernFade.mul(0.72).add(0.18), hasFullMode);
    const veilTiltScale = mix(float(0.16), float(0.68), grainAmp);
    const hoarTilt = hoarTiltVec.mul(
      rime.mul(0.80)
        .add(frostDust.mul(0.95))
        .add(veilGrain.mul(veilTiltScale).mul(float(1.0).sub(a.mul(0.30)))),
    );
    const iceSlope = stemSlope.add(needleSlopeA.mul(1.35)).add(needleSlopeB.mul(0.55)).mul(fernSlopeWeight).add(hoarTilt);
    const nIce = normalize(vec3(iceSlope, 1.0));

    // ---- Clean Glassy Street Refraction + Prismatic Chromatic Dispersion + Frosted Diffusion ----
    const refrIce = iceSlope.mul(0.0028).mul(totalIce);
    const refrVeil = hoarTiltVec.mul(veilGrain).mul(mix(0.0014, 0.0046, grainAmp));
    const refrFernGlow = iceSlope.mul(a).mul(hasFullMode).mul(0.0058);
    const refrWater = wgrad.mul(0.0065);
    const fogJitter = nMicro.rg.sub(0.5).mul(2.0);
    const refrFog = fogJitter.mul(fog).mul(0.0018);
    const refr = refrIce.add(refrWater).add(refrFog);

    let clear;
    if (isMobile) {
      clear = texture(streetTex, clamp(screenUV.add(refr), vec2(0.001), vec2(0.999))).rgb;
    } else {
      const dispAmt = sharpRim.mul(0.24).add(a.mul(0.06));
      const refrR = texture(streetTex, clamp(screenUV.add(refr.mul(float(1.0).add(dispAmt))), vec2(0.001), vec2(0.999))).r;
      const refrG = texture(streetTex, clamp(screenUV.add(refr), vec2(0.001), vec2(0.999))).g;
      const refrB = texture(streetTex, clamp(screenUV.add(refr.mul(float(1.0).sub(dispAmt))), vec2(0.001), vec2(0.999))).b;
      clear = vec3(refrR, refrG, refrB);
    }

    const diff = texture(diffuseTex, clamp(screenUV.add(refr.mul(1.35)).add(refrVeil.mul(1.7)).add(refrFernGlow), vec2(0.002), vec2(0.998))).rgb;
    const wideDiff = wideDiffTex
      ? texture(wideDiffTex, clamp(screenUV.add(refrVeil.mul(0.95)).add(refrFernGlow.mul(0.6)), vec2(0.002), vec2(0.998))).rgb
      : diff;
    const lumBack = dot(diff, vec3(0.28, 0.58, 0.14));
    const lumWide = dot(wideDiff, vec3(0.28, 0.58, 0.14));
    const lumClear = dot(clear, vec3(0.28, 0.58, 0.14));

    // ---- PHOTOREAL TRANSLUCENT GLASSY ICE OPTICS ----
    const room = u.room;
    const crystalThick = clamp(thk.mul(0.55).add(hNeedles.mul(0.45)), 0.0, 1.0);
    const veilDiffMix = smoothstep(0.015, 0.22, veilField);
    const veil = clamp(
      a.mul(mix(mix(0.025, 0.11, crystalThick), float(0.018).mul(fernFade), veilDiffMix))
        .add(sharpRim.mul(mix(float(0.09), float(0.018).mul(fernFade), veilDiffMix)))
        .add(rime.mul(0.36))
        .add(frostDust.mul(0.16))
        .add(veilGrain.mul(mix(0.10, 0.30, veilRaw))),
      0.0,
      0.56,
    );
    // Consistent street exposure between clear wet glass and frosted glass:
    // Clear wet glass shows the actual street lights SHARPER and BRIGHTER (both gold AND crimson bokeh!),
    // with a gentle wet-film veiling glare from surrounding bokeh so dark night areas read as translucent
    // cold glass rather than pitch-black cutouts.
    const peakClear = max(clear.r, max(clear.g, clear.b));
    const clearBrightBoost = float(1.0).add(smoothstep(0.09, 0.52, peakClear).mul(0.82));
    const clearExposed = clear.mul(2.15).mul(clearBrightBoost).add(diff.mul(0.24)).add(wideDiff.mul(0.14));
    const transmittedEdge = mix(
      clearExposed,
      clearExposed.mul(0.84).add(diff.mul(0.30)),
      clamp(a.mul(0.18).add(rime.mul(0.50)), 0.0, 0.78),
    );

    // Thinner silky patches & old wipe smears let warm Christmas lights glow slightly tighter & more luminously
    // (staying buttery smooth by blending diff + wideDiff with a soft floor so no tap rings ever appear!).
    const veilClarity = smoothstep(0.28, 0.05, veilRaw).mul(float(1.0).sub(grainAmp.mul(0.55))).mul(0.06);
    const veilSoftBack = mix(diff, wideDiff, clamp(veilRaw.mul(0.72).add(0.18), 0.18, 0.86));
    const veilBack = mix(veilSoftBack, clearExposed.mul(0.52).add(diff.mul(0.28)), veilClarity)
      .mul(mix(1.22, 0.80, veilRaw))
      .mul(mix(0.92, 1.14, veilCryst.mul(0.45).add(veilMicro.mul(0.55))));
    const fernRelief = float(1.0)
      .sub(a.mul(0.04).mul(fernFade).mul(veilDiffMix).mul(float(1.0).sub(sharpRim.mul(0.85))))
      .add(sharpRim.mul(0.05).mul(fernFade).mul(veilDiffMix));
    const transmitted = mix(transmittedEdge, veilBack.mul(fernRelief), veilDiffMix);

    // 1. Forward-scattering of backlit street light
    const scatterWeight = a.mul(mix(float(0.18), float(0.015).mul(fernFade), veilDiffMix))
      .add(sharpRim.mul(mix(float(1.18), float(0.24).mul(fernFade), veilDiffMix)))
      .add(spine.mul(mix(float(0.86), float(0.22).mul(fernFade), veilDiffMix)))
      .add(rime.mul(0.42))
      .add(frostDust.mul(0.42));
    const backLightEdge = clear.mul(1.28).add(diff.mul(1.20)).add(vec3(lumBack.mul(0.16).add(lumClear.mul(0.18))));
    const backLightFull = diff.mul(1.72).add(wideDiff.mul(1.68)).add(vec3(lumWide.mul(0.07).add(lumBack.mul(0.07))));
    const backLight = mix(backLightEdge, backLightFull, veilDiffMix);
    const veilForward = mix(diff, wideDiff, 0.44)
      .mul(veilGrain)
      .mul(mix(0.58, 1.06, veilCryst.mul(0.54).add(veilWisp.mul(0.46))))
      .mul(1.28);
    const forwardGlow = backLight.mul(scatterWeight).mul(mix(0.76, 0.88, veilDiffMix)).add(veilForward);

    // 2. Crisp icy nocturnal blue-silver moonlight scatter
    const skyScatter = vec3(0.48, 0.68, 0.96).mul(
      a.mul(mix(mix(0.015, 0.032, crystalThick), float(0.002).mul(fernFade), veilDiffMix))
        .add(sharpRim.mul(mix(float(0.145), float(0.018).mul(fernFade), veilDiffMix)))
        .add(spine.mul(mix(float(0.130), float(0.017).mul(fernFade), veilDiffMix)))
        .add(rime.mul(0.140))
        .add(frostDust.mul(0.11))
        .add(veilGrain.mul(mix(0.014, 0.090, pow(veilRaw, 1.25))).mul(mix(0.88, 1.18, veilCryst))),
    );

    // 3. Warm indoor lamp light catching 3D faceted crystal prism slopes & granular hoarfrost veil
    const ndlIce = clamp(dot(nIce, Lroom), 0.0, 1.0);
    const roomScatter = vec3(1.0, 0.86, 0.70).mul(room).mul(
      a.mul(ndlIce.mul(mix(float(0.030), float(0.005).mul(fernFade), veilDiffMix)))
        .add(sharpRim.mul(mix(float(0.032).add(ndlIce.mul(0.095)), float(0.005).add(ndlIce.mul(0.026)).mul(fernFade), veilDiffMix)))
        .add(spine.mul(mix(float(0.032).add(ndlIce.mul(0.092)), float(0.005).add(ndlIce.mul(0.024)).mul(fernFade), veilDiffMix)))
        .add(rime.mul(float(0.055).add(ndlIce.mul(0.082))))
        .add(frostDust.mul(0.06))
        .add(veilGrain.mul(float(0.009).add(ndlIce.mul(0.036))).mul(mix(0.86, 1.18, veilCryst))),
    );

    // 4. Razor-sharp glassy specular highlights on the smooth prismatic crystal faces
    const fernSpecScale = mix(float(1.0), fernFade.mul(0.68).add(0.20), veilDiffMix);
    const iceSpecRoom = pow(max(dot(nIce, Hroom), 0.0), 116.0)
      .mul(totalIce)
      .mul(mix(0.55, 1.85, sharpRim.add(spine).min(1.0).mul(fernSpecScale)))
      .mul(float(1.0).sub(rime.mul(0.38)))
      .mul(mix(float(1.0), float(0.46), veilGrain.mul(float(1.0).sub(a))))
      .mul(room)
      .mul(0.98);

    const Hout = normalize(Lout.negate().add(V));
    const iceSpecRim = pow(max(dot(nIce, Hout), 0.0), 64.0)
      .mul(sharpRim.mul(fernSpecScale).add(spine.mul(0.65).mul(fernSpecScale)).add(veilCryst.mul(0.34)))
      .mul(0.38);

    // 5. Crisp HDR pinpoint ice-diamond glints sparkling at crystal edges, spines & hoarfrost facets
    const gc = floor(mm.mul(1.95));
    const gid = gc.x.add(gc.y.mul(4099.0));
    const gh = hash(gid.add(17.0));
    const gJitter = vec2(hash(gid.mul(3.0).add(1.0)), hash(gid.mul(5.0).add(2.0))).sub(0.5).mul(0.68);
    const gpos = fract(mm.mul(1.95)).sub(0.5).sub(gJitter);
    const viewPhase = gh.mul(137.0).add(V.x.mul(380.0)).add(V.y.mul(320.0)).add(u.time.mul(float(twinkleRate)));
    const tw = pow(max(sin(viewPhase), 0.0), 52.0);
    const glintMask = smoothstep(0.13, 0.0, length(gpos))
      .mul(select(gh.greaterThan(0.86), float(1.0), float(0.0)))
      .mul(tw)
      .mul(
        sharpRim.mul(mix(float(1.35), float(0.85).mul(fernFade), veilDiffMix))
          .add(spine.mul(mix(float(0.95), float(0.65).mul(fernFade), veilDiffMix)))
          .add(rime.mul(0.95))
          .add(frostDust.mul(1.25))
          .add(veilCryst.mul(0.92)),
      );
    const glintEnergy = mix(lumBack.mul(4.2).add(lumClear.mul(2.8)), lumWide.mul(5.2).add(lumBack.mul(3.6)), veilDiffMix);
    const glintCol = mix(vec3(0.88, 0.96, 1.0), vec3(1.0, 0.90, 0.70), hash(gid.add(7.0)))
      .mul(glintMask)
      .mul(float(2.0).add(glintEnergy));

    let col = transmitted.mul(float(1.0).sub(veil))
      .add(forwardGlow)
      .add(skyScatter)
      .add(roomScatter)
      .add(vec3(1.0, 0.92, 0.80).mul(iceSpecRoom))
      .add(vec3(0.78, 0.90, 1.0).mul(iceSpecRim))
      .add(glintCol);

    // ---- BREATH CONDENSATION FOG (Silky milky micro-droplet Mie scattering mist, lights glowing softly) ----
    const wispMix = nFine.r.mul(0.62).add(nFine.g.mul(0.38));
    const microDroplets = nMicro.r.mul(0.55).add(nMicro.a.mul(0.45));
    const fogA = smoothstep(0.015, 0.58, fog.mul(mix(0.76, 1.24, wispMix))).mul(0.92);
    const fogDiff = mix(diff, wideDiff, 0.34);
    const fogBack = fogDiff.mul(1.75).add(vec3(lumBack.mul(0.32).add(lumWide.mul(0.18))));
    const fogRoom = vec3(0.96, 0.90, 0.83).mul(room).mul(0.105);
    const fogSky = vec3(0.48, 0.62, 0.84).mul(0.068);
    const dropSparkle = pow(hoarId, 20.0).mul(fogA).mul(0.24);
    const fogCol = fogBack.add(fogRoom).add(fogSky)
      .mul(mix(0.91, 1.09, microDroplets))
      .add(vec3(1.0, 0.92, 0.84).mul(dropSparkle));

    col = mix(col, fogCol, fogA.mul(float(1.0).sub(a.mul(0.45))));

    // ---- WET WATER FILM & NATURAL DIRECTIONAL MENISCUS GLINT ALONG STROKE & DRIP EDGES ----
    // Derived from the continuous frost/fog boundary gradient where wet film is present:
    // ZERO segment scalloping, single razor-delicate bright liquid meniscus catching the room lamp!
    const wl = length(wgrad);
    const nWater = normalize(vec3(wgrad.mul(-4.8), 1.0));
    const rimEdgeMask = smoothstep(0.018, 0.11, wl)
      .mul(float(1.0).sub(a.mul(0.55)))
      .mul(mix(0.55, 1.25, nMicro.g));
    const waterSpec = pow(max(dot(nWater, Hroom), 0.0), 68.0)
      .mul(rimEdgeMask)
      .mul(1.75);
    const waterRim = pow(max(dot(nWater, normalize(vec3(-0.35, 0.45, 0.85).add(V))), 0.0), 30.0)
      .mul(rimEdgeMask)
      .mul(0.52);
    // Subtle directional backlit-bokeh refraction catch right on the thin liquid lip
    const meniscusBackCatch = diff.mul(0.32)
      .add(vec3(1.0, 0.88, 0.72).mul(room).mul(0.048).mul(max(dot(nWater, Lroom), 0.0)))
      .mul(rimEdgeMask);
    // Subtle glossy wet film sheen inside cleared wet glass
    const wetSheen = smoothstep(0.025, 0.095, water).mul(float(1.0).sub(veilDiffMix)).mul(float(1.0).sub(fogA))
      .mul(fresnel.mul(0.22).add(0.018));
    col = col
      .add(meniscusBackCatch)
      .add(vec3(1.0, 0.90, 0.74).mul(waterSpec).mul(room))
      .add(vec3(0.76, 0.88, 1.0).mul(waterRim))
      .add(vec3(0.58, 0.68, 0.86).mul(wetSheen));

    // ---- OBLIQUE GLASS FRESNEL REFLECTION + SUBTLE SMUDGES + FRAME CONTACT AO ----
    const R = vec3(V.x.negate(), V.y.negate(), V.z);
    const lampDirRefl = normalize(vec3(0.55, 0.35, 0.75));
    const lampSpot = exp(length(R.xy.sub(lampDirRefl.xy)).mul(-4.5)).mul(0.085);
    const roomGrad = mix(vec3(0.028, 0.022, 0.018), vec3(0.072, 0.056, 0.042), clamp(R.y.mul(0.5).add(0.5), 0, 1));
    const smudge = mix(rimeNoise, nFine.r, 0.35);
    const glassRefl = roomGrad.add(vec3(1.0, 0.82, 0.62).mul(lampSpot))
      .mul(fresnel.mul(3.2).add(0.18))
      .mul(room)
      .mul(mix(0.76, 1.24, smudge));
    col = col.add(glassRefl.mul(float(1.0).sub(a.mul(0.62))).mul(float(1.0).sub(veilGrain.mul(0.72))).mul(float(1.0).sub(fogA.mul(0.65))));

    // Crisp contact shadow right where the glass meets the wooden putty fillet
    const dLeft = smoothstep(0.0, 0.015, wp.x.sub(fXS));
    const dBot = smoothstep(0.0, 0.017, wp.y.sub(fYR));
    const dTop = smoothstep(0.0, 0.015, fYT.sub(wp.y));
    const dBar = smoothstep(0.0, 0.012, abs(wp.x.sub(fXB)).sub(fBarH));
    const frameAO = mix(0.46, 1.0, min(min(dLeft, dBot), min(dTop, dBar)));
    col = col.mul(frameAO);

    const streetRaw = texture(streetTex, screenUV).rgb;
    return vec4(mix(col, streetRaw, u.view), 1);
  })();

  return m;
}
