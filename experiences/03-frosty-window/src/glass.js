// Photorealistic frosted window glass shader (WebGPU TSL):
//   - Two-scale smooth glassy fern frost: GPU Kobayashi macro stems + flank-aware V-chevron ±60°
//     faceted feather blades anchored to each frond's exact crystallographic axes & growth vector!
//     Each flank sweeps smoothly forward-left (+60°) or forward-right (-60°) with ZERO crisscrossing
//     stipple, ZERO brushed streaks, and crisp Nyquist-clean smooth prismatic ice facets.
//   - Physically motivated translucent ice optics: high transmission of dark night & bokeh through
//     thin glassy ice faces, bright forward-scattered backlit street glow at crystal edges & ribs,
//     sharp specular facets, pinpoint glints, and localized sparkling granular hoarfrost at cold edges.
//   - Milky micro-droplet breath condensation + wet finger-wipe meniscus + oblique glass Fresnel.
import * as THREE from 'three/webgpu';
import {
  Fn, uv, screenUV, texture, vec2, vec3, vec4, float, smoothstep, mix, clamp, length, dot,
  max, min, pow, abs, exp, sin, cos, floor, fract, hash, normalize, mx_noise_float, select,
  positionWorld, cameraPosition,
} from 'three/tsl';

// Crisp 2D jittered Voronoi for localized granular hoarfrost crystals (cold corners & rime only)
function voronoiGrain(p) {
  const ip = floor(p);
  const fp = fract(p);
  const d1 = float(8.0).toVar();
  const id = float(0.0).toVar();
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const nb = vec2(i, j);
      const cell = ip.add(nb);
      const cid = cell.x.mul(127.1).add(cell.y.mul(311.7));
      const rx = fract(sin(cid).mul(43758.5453));
      const ry = fract(sin(cid.add(19.19)).mul(28461.1731));
      const pt = nb.add(vec2(rx, ry).mul(0.80).add(0.10)).sub(fp);
      const dist = dot(pt, pt);
      const isCloser = dist.lessThan(d1);
      d1.assign(select(isCloser, dist, d1));
      id.assign(select(isCloser, rx, id));
    }
  }
  const f1 = d1.sqrt();
  const tiltA = id.mul(6.2831853);
  const tilt = vec2(cos(tiltA), sin(tiltA)).mul(id.mul(0.65).add(0.35));
  return { f1, id, tilt };
}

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
  // Gentle organic length variation so neighboring fern pinnae have natural botanical lengths
  const segMod = sin(t.mul(0.20).add(r1.mul(6.2831853))).mul(0.20).add(0.84);
  const reach = clamp(env.mul(mix(0.62, 1.32, r2)).mul(segMod), 0.0, 1.0);

  // Blade tapers smoothly in width to a razor-sharp crystal tip as `reach` drops toward the edge!
  const halfW = pow(reach, 0.80).mul(0.40);
  const distNorm = abs(u).div(max(halfW, 0.02));

  // Smooth triangular crystal prism height (1 at crisp central crest, 0 at outer edge)
  const h = clamp(float(1.0).sub(distNorm), 0.0, 1.0).mul(smoothstep(0.04, 0.16, reach));
  // Smooth anti-aliased blade coverage (zero sub-pixel aliasing!)
  const cov = smoothstep(1.08, 0.66, distNorm).mul(smoothstep(0.05, 0.18, reach));
  // Crisp, smoothly anti-aliased luminous outer bevel edge of each glassy crystal blade
  const edge = smoothstep(1.12, 0.72, distNorm).mul(smoothstep(0.28, 0.76, distNorm)).mul(smoothstep(0.06, 0.18, reach));
  // Smooth glossy central prism ridge crest
  const crest = smoothstep(0.42, 0.0, distNorm).mul(smoothstep(0.08, 0.22, reach));
  // Smooth anti-aliased roof-prism slope (soft bevel across u=0 eliminates 1-pixel crest aliasing!)
  const smoothSign = clamp(u.div(max(halfW.mul(0.28), 0.035)), -1.0, 1.0);
  const slope = perp.mul(smoothSign.negate()).mul(cov).mul(mix(0.45, 1.0, reach));

  return { h, cov, edge, crest, slope };
}

export function createGlassMaterial({ frost, streetTex, diffuseTex, wideDiffTex, u, layout }) {
  const m = new THREE.MeshBasicNodeMaterial();
  const W = frost.W, H = frost.H;
  const px = vec2(1 / W, 1 / H);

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
    // Continuous frozen-condensation / hoarfrost veil field (0 in ?frost=edge & wiped strokes, 0.36..1 on full pane)
    const veilField = texture(frost.tex3, st0).x;

    // Exact same graceful botanical curl as frost.js makeAux
    const hasFullMode = smoothstep(0.02, 0.16, texture(frost.tex3, st0).y);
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

    // Exact 1-cell & 2.5-cell phase-field gradients for the smooth macro crystal stem & flank side
    const pL = texture(frost.tex, st0.sub(vec2(px.x, 0))).x;
    const pR = texture(frost.tex, st0.add(vec2(px.x, 0))).x;
    const pD = texture(frost.tex, st0.sub(vec2(0, px.y))).x;
    const pU = texture(frost.tex, st0.add(vec2(0, px.y))).x;
    const grad = vec2(pR.sub(pL), pU.sub(pD));
    const gradMag = length(grad);

    const e2 = px.mul(2.5);
    const pL2 = texture(frost.tex, st0.sub(vec2(e2.x, 0))).x;
    const pR2 = texture(frost.tex, st0.add(vec2(e2.x, 0))).x;
    const pD2 = texture(frost.tex, st0.sub(vec2(0, e2.y))).x;
    const pU2 = texture(frost.tex, st0.add(vec2(0, e2.y))).x;
    const domeGrad = vec2(pR2.sub(pL2), pU2.sub(pD2));

    // Water gradient for finger-wipe meniscus
    const wx = texture(frost.tex, st0.add(vec2(e2.x, 0))).z.sub(texture(frost.tex, st0.sub(vec2(e2.x, 0))).z);
    const wy = texture(frost.tex, st0.add(vec2(0, e2.y))).z.sub(texture(frost.tex, st0.sub(vec2(0, e2.y))).z);
    const wgrad = vec2(wx, wy);

    // ---- FLANK-AWARE V-CHEVRON ±60° FEATHER BLADE SELECTION (ZERO CROSSING STIPPLE!) ----
    const dl = length(dirSmooth);
    const dNorm = select(dl.greaterThan(0.08), dirSmooth.div(dl.max(1e-4)), u0);
    const dPerp = vec2(dNorm.y.negate(), dNorm.x);

    // Exact +60° and -60° forward-sweeping feather directions relative to stem growth direction
    const bPos = dNorm.mul(0.5).add(dPerp.mul(0.8660254));
    const bNeg = dNorm.mul(0.5).sub(dPerp.mul(0.8660254));

    // Determine which side of the stem we sit on via smooth inward gradient `domeGrad`
    const side = dot(domeGrad, dPerp);
    const flankNeg = smoothstep(-0.14, 0.14, side); // 1 on -dPerp flank, 0 on +dPerp flank
    const flankPos = float(1.0).sub(flankNeg);

    // Pick ONLY the lattice axis matching the active flank's 60° chevron angle (eliminates crisscross mesh!)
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
    // In full mode, make stems & feather blades noticeably finer, slimmer, and lacier than edge mode,
    // and fade them smoothly from the cold frame edges & corners into the thin veil toward the middle.
    const stemCore = smoothstep(mix(0.60, 0.74, hasFullMode), mix(0.88, 0.96, hasFullMode), phi);
    const lapLocal = phi.sub(pL.add(pR).add(pD).add(pU).mul(0.25));
    const stemSpine = smoothstep(0.012, 0.14, lapLocal).mul(smoothstep(0.40, 0.74, phi));

    // 2. Primary smooth glassy ±60° feather blades (2.15mm edge mode -> ultra-fine 1.36mm full mode)
    const envPrimary = clamp(envBlur.mul(mix(1.26, 0.92, hasFullMode)).add(phi.mul(mix(0.18, 0.06, hasFullMode))), 0.0, 1.0);
    const spA = mix(float(2.15), float(1.36), hasFullMode);
    const nA0 = featherBlades(mm, u0, p0, envPrimary.mul(wFlank0), spA, float(3.1));
    const nA1 = featherBlades(mm, u1, p1, envPrimary.mul(wFlank1), spA, float(17.4));
    const nA2 = featherBlades(mm, u2, p2, envPrimary.mul(wFlank2), spA, float(31.7));

    // 3. Delicate fine secondary lacy fringe needles (1.28mm edge mode -> ultra-delicate 0.80mm full mode)
    const envFine = clamp(envBlur.mul(mix(1.24, 1.04, hasFullMode)).sub(0.10), 0.0, 1.0);
    const spB = mix(float(1.28), float(0.80), hasFullMode);
    const nB0 = featherBlades(mm, u0, p0, envFine.mul(wFlank0), spB, float(53.2));
    const nB1 = featherBlades(mm, u1, p1, envFine.mul(wFlank1), spB, float(71.8));
    const nB2 = featherBlades(mm, u2, p2, envFine.mul(wFlank2), spB, float(89.5));

    const covA = max(max(nA0.cov, nA1.cov), nA2.cov);
    const covB = max(max(nB0.cov, nB1.cov), nB2.cov);
    const edgeA = max(max(nA0.edge, nA1.edge), nA2.edge);
    const edgeB = max(max(nB0.edge, nB1.edge), nB2.edge);
    const crestA = max(max(nA0.crest, nA1.crest), nA2.crest);
    const crestB = max(max(nB0.crest, nB1.crest), nB2.crest);
    const hNeedles = max(max(nA0.h, nA1.h), nA2.h).mul(0.78).add(max(max(nB0.h, nB1.h), nB2.h).mul(0.28));

    // Crisp union of thin central stem + smooth ±60° chevron feather blades
    const a = clamp(max(stemCore.mul(0.95), max(covA, covB.mul(0.76))), 0.0, 1.0);

    // Crisp luminous crystal bevel edge: keep primary feathers sleek & glassy, secondary fringe subtle
    // on outer margins only, and soften interior hub seams so stems read as continuous glass-ice veins!
    const outerTipMask = float(1.0).sub(stemCore.mul(0.72));
    const hubSoft = float(1.0).sub(stemCore.mul(0.30));
    const stemEdge = smoothstep(0.34, 0.74, phi).mul(clamp(gradMag.mul(1.45), 0.0, 1.0)).mul(0.64);
    const sharpRim = clamp(max(max(edgeA.mul(0.86).mul(hubSoft), edgeB.mul(0.38).mul(outerTipMask)), stemEdge), 0.0, 1.0);
    // Crisp continuous central prism ridge down every main stem & primary feather blade
    const spine = clamp(max(stemSpine.mul(1.18), max(crestA.mul(0.90).mul(hubSoft), crestB.mul(0.30).mul(outerTipMask))), 0.0, 1.0).mul(a);

    // ---- Localized Granular Hoarfrost / Rime (cold putty corners & organic frost-base clusters) ----
    const dFrameL = smoothstep(0.056, 0.0, wp.x.sub(fXS));
    const dFrameB = smoothstep(0.062, 0.0, wp.y.sub(fYR));
    const dFrameT = smoothstep(0.042, 0.0, fYT.sub(wp.y));
    const dFrameBar = smoothstep(0.025, 0.0, abs(wp.x.sub(fXB)).sub(fBarH));
    const edgeCold = max(max(dFrameL, dFrameB), max(dFrameT, dFrameBar));

    // Broad organic edge/corner proximity for fading fern crystal visibility smoothly into the veil
    const fProxL = smoothstep(0.19, 0.0, wp.x.sub(fXS));
    const fProxB = smoothstep(0.21, 0.0, wp.y.sub(fYR));
    const fProxT = smoothstep(0.13, 0.0, fYT.sub(wp.y));
    const fProxBar = smoothstep(0.11, 0.0, abs(wp.x.sub(fXB)).sub(fBarH));
    const fCornerBL = smoothstep(0.28, 0.0, length(vec2(wp.x.sub(fXS), wp.y.sub(fYR))));
    const fProxNoise = mx_noise_float(vec3(mm.mul(0.016), 73.1)).mul(0.5).add(0.5);
    const fernEdgeProx = clamp(
      max(max(fProxL, fProxB), max(fProxT, fProxBar)).add(fCornerBL.mul(0.42)).mul(mix(0.75, 1.25, fProxNoise)),
      0.0,
      1.0,
    );
    // In edge mode (?frost=edge), ferns stay 1.0 everywhere; in full mode, stronger near edges/corners
    // and whisper-subtle toward the middle of the pane so the thin condensation veil is the star!
    const fernFade = mix(float(1.0), mix(float(0.24), float(0.95), fernEdgeProx), hasFullMode);

    const rimePatch1 = mx_noise_float(vec3(mm.mul(0.024), 21.0)).mul(0.5).add(0.5);
    const rimePatch2 = mx_noise_float(vec3(mm.mul(0.070), 43.7)).mul(0.5).add(0.5);
    const rimeNoise = rimePatch1.mul(0.60).add(rimePatch2.mul(0.40));

    // Crisp fine granular hoarfrost (~0.38mm delicate sparkling micro-ice granules)
    const hoar = voronoiGrain(mm.mul(2.65).add(vec2(17.3, 9.1)));
    const hoarSpark = smoothstep(0.52, 0.05, hoar.f1);
    const rimeZone = smoothstep(0.38, 0.88, edgeCold.mul(1.12).add(thk.mul(0.20)).mul(mix(0.28, 1.48, rimeNoise)));
    const rimeEdgeMode = clamp(max(a, smoothstep(0.22, 0.65, envBlur).mul(edgeCold)).mul(rimeZone).mul(mix(0.40, 1.15, hoarSpark)), 0.0, 1.0);
    // In full mode, keep cold-frame rime as a soft continuous powdery frost drift along the wood fillet
    // (NEVER tracing thick opaque white paint onto the fern frond silhouettes!)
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

    // Sparse delicate hoarfrost crystal dust clinging to the cold glass near the frame & corner
    const cornerCold = smoothstep(0.085, 0.0, min(wp.x.sub(fXS), wp.y.sub(fYR)))
      .add(smoothstep(0.032, 0.0, abs(wp.x.sub(fXB)).sub(fBarH)).mul(0.60));
    const frostDust = smoothstep(0.84, 0.98, hoar.id)
      .mul(smoothstep(0.32, 0.04, hoar.f1))
      .mul(clamp(cornerCold.mul(smoothstep(0.32, 0.78, rimeNoise)), 0.0, 1.0))
      .mul(float(1.0).sub(a))
      .mul(float(1.0).sub(smoothstep(0.04, 0.22, water)));

    // ---- Continuous Granular Frozen-Condensation Veil (full-pane hoarfrost underneath the ferns) ----
    const hasVeil = smoothstep(0.02, 0.16, veilField);
    // Rich multi-scale organic frost drift & delicate frozen-dew variation (never flat uniform noise!)
    const veilMacro = mx_noise_float(vec3(mm.mul(0.013), 11.7)).mul(0.5).add(0.5);
    const veilFine1 = mx_noise_float(vec3(mm.mul(0.040), 5.3)).mul(0.5).add(0.5);
    const veilFine2 = mx_noise_float(vec3(mm.mul(0.165), 17.9)).mul(0.5).add(0.5);
    const veilMicro = mx_noise_float(vec3(mm.mul(0.92), 51.2)).mul(0.5).add(0.5);
    const veilPatch = veilMacro.mul(0.42).add(veilFine1.mul(0.30)).add(veilFine2.mul(0.18)).add(veilMicro.mul(0.10));
    // Whisper-fine crystalline frost-wisp veins woven inside the frozen condensation veil
    const wispVeilA = abs(mx_noise_float(vec3(mm.mul(0.055), 37.1)));
    const wispVeilB = abs(mx_noise_float(vec3(mm.mul(0.20), 63.4)));
    const lacyVeil = smoothstep(0.32, 0.02, wispVeilA).mul(0.55).add(smoothstep(0.28, 0.02, wispVeilB).mul(0.45));
    // Very subtle frost skirt blending fern edges seamlessly into the veil (no thick halo!)
    const fernSkirt = smoothstep(0.06, 0.55, envBlur).mul(0.08).mul(fernFade);
    const veilRaw = clamp(
      veilField.mul(mix(0.48, 1.32, veilPatch))
        .add(lacyVeil.mul(veilField).mul(0.14))
        .add(fernSkirt.mul(hasVeil)),
      0.0,
      1.0,
    ).mul(hasVeil);
    const veilGrain = clamp(veilRaw.mul(mix(0.78, 1.18, hoarSpark)), 0.0, 1.0);
    const veilCryst = smoothstep(0.48, 0.05, hoar.f1).mul(mix(0.42, 1.0, hoar.id)).mul(veilRaw);

    const totalIce = clamp(max(max(a, veilGrain.mul(0.92)), max(rime.mul(0.85), frostDust.mul(0.90))), 0.0, 1.0);

    // ---- Smooth 3D Glassy Faceted Crystal Normal ----
    const needleSlopeA = nA0.slope.add(nA1.slope).add(nA2.slope);
    const needleSlopeB = nB0.slope.add(nB1.slope).add(nB2.slope);
    const stemSlope = grad.mul(-2.6).add(domeGrad.mul(-2.0)).mul(stemCore);
    const fernSlopeWeight = mix(float(1.0), fernFade.mul(0.72).add(0.18), hasFullMode);
    const hoarTilt = hoar.tilt.mul(rime.mul(0.80).add(frostDust.mul(0.95)).add(veilGrain.mul(0.72).mul(float(1.0).sub(a.mul(0.30)))));
    const iceSlope = stemSlope.add(needleSlopeA.mul(1.35)).add(needleSlopeB.mul(0.55)).mul(fernSlopeWeight).add(hoarTilt);
    const nIce = normalize(vec3(iceSlope, 1.0));

    // ---- Clean Glassy Street Refraction + Prismatic Chromatic Dispersion + Two-Scale Frosted Diffusion ----
    const refrIce = iceSlope.mul(0.0028).mul(totalIce);
    const refrVeil = hoar.tilt.mul(veilGrain).mul(0.0046);
    // Subtle optical lensing of backlit glow through the transparent faceted fern crystal ridges
    const refrFernGlow = iceSlope.mul(a).mul(hasFullMode).mul(0.0058);
    const refrWater = wgrad.mul(0.011);
    const fogJitter = vec2(
      mx_noise_float(vec3(mm.mul(0.32), 2.1)),
      mx_noise_float(vec3(mm.mul(0.32), 7.3)),
    );
    const refrFog = fogJitter.mul(fog).mul(0.0018);
    const refr = refrIce.add(refrWater).add(refrFog);

    const dispAmt = sharpRim.mul(0.24).add(a.mul(0.06));
    const refrR = texture(streetTex, screenUV.add(refr.mul(float(1.0).add(dispAmt)))).r;
    const refrG = texture(streetTex, screenUV.add(refr)).g;
    const refrB = texture(streetTex, screenUV.add(refr.mul(float(1.0).sub(dispAmt)))).b;
    const clear = vec3(refrR, refrG, refrB);
    const diff = texture(diffuseTex, clamp(screenUV.add(refr.mul(1.35)).add(refrVeil.mul(1.7)).add(refrFernGlow), vec2(0.002), vec2(0.998))).rgb;
    const wideDiff = wideDiffTex
      ? texture(wideDiffTex, clamp(screenUV.add(refrVeil.mul(0.95)).add(refrFernGlow.mul(0.6)), vec2(0.002), vec2(0.998))).rgb
      : diff;
    const lumBack = dot(diff, vec3(0.28, 0.58, 0.14));
    const lumWide = dot(wideDiff, vec3(0.28, 0.58, 0.14));
    const lumClear = dot(clear, vec3(0.28, 0.58, 0.14));

    // ---- PHOTOREAL TRANSLUCENT GLASSY ICE OPTICS ----
    // Works seamlessly for BOTH ?frost=edge (veilField = 0, crystal-clear dark center glass)
    // AND full frosted pane (veilField > 0, thin frozen-condensation veil as the star with
    // soft warm backlit halos and whisper-delicate translucent crystalline fronds near edges/corners!).
    const room = u.room;

    const crystalThick = clamp(thk.mul(0.55).add(hNeedles.mul(0.45)), 0.0, 1.0);
    // Edge mode: thin crystal faces stay glassy & transparent. Full mode: veil smoothly diffuses
    // direct street view into soft warm backlit halos (zero sharp bokeh leaking through the veil!).
    const veilDiffMix = smoothstep(0.02, 0.24, veilField);
    const veil = clamp(
      a.mul(mix(mix(0.025, 0.11, crystalThick), float(0.018).mul(fernFade), veilDiffMix))
        .add(sharpRim.mul(mix(float(0.09), float(0.018).mul(fernFade), veilDiffMix)))
        .add(rime.mul(0.36))
        .add(frostDust.mul(0.16))
        .add(veilGrain.mul(mix(0.13, 0.30, veilRaw))),
      0.0,
      0.56,
    );
    const transmittedEdge = mix(clear, clear.mul(0.84).add(diff.mul(0.26)), clamp(a.mul(0.18).add(rime.mul(0.50)), 0.0, 0.78));
    // Through full-pane thin hoarfrost veil: lights bloom into lush, soft, finely-sparkling warm halos!
    const veilBack = mix(diff, wideDiff, clamp(veilRaw.mul(0.64).add(0.14), 0.14, 0.80))
      .mul(mix(1.52, 0.96, veilRaw))
      .mul(mix(0.86, 1.22, veilCryst.mul(0.58).add(veilMicro.mul(0.42))));
    // Subtle glassy optical relief where crystal facets meet the veil — NEVER a dark curtain cutout!
    const fernRelief = float(1.0)
      .sub(a.mul(0.04).mul(fernFade).mul(veilDiffMix).mul(float(1.0).sub(sharpRim.mul(0.85))))
      .add(sharpRim.mul(0.05).mul(fernFade).mul(veilDiffMix));
    const transmitted = mix(transmittedEdge, veilBack.mul(fernRelief), veilDiffMix);

    // 1. Forward-scattering of backlit street light:
    //    In full mode, the thin frozen-condensation veil carries the lush soft warm glow while
    //    crystal edges & spines catch delicate translucent glints of light (not white shapes!).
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
      .mul(mix(0.56, 1.06, veilCryst.mul(0.62).add(lacyVeil.mul(0.38))))
      .mul(1.30);
    const forwardGlow = backLight.mul(scatterWeight).mul(mix(0.76, 0.88, veilDiffMix)).add(veilForward);

    // 2. Crisp icy nocturnal blue-silver moonlight scatter:
    //    In full mode, ferns stay glassy & whisper-delicate against dark sky (you discover them when
    //    looking closer or where light grazes them), while the fine veil reads cleanly as thin frost.
    const skyScatter = vec3(0.48, 0.68, 0.96).mul(
      a.mul(mix(mix(0.015, 0.032, crystalThick), float(0.002).mul(fernFade), veilDiffMix))
        .add(sharpRim.mul(mix(float(0.145), float(0.018).mul(fernFade), veilDiffMix)))
        .add(spine.mul(mix(float(0.130), float(0.017).mul(fernFade), veilDiffMix)))
        .add(rime.mul(0.140))
        .add(frostDust.mul(0.11))
        .add(veilGrain.mul(mix(0.016, 0.092, pow(veilRaw, 1.25))).mul(mix(0.84, 1.22, veilCryst))),
    );

    // 3. Warm indoor lamp light catching the 3D faceted crystal prism slopes & granular hoarfrost veil
    const ndlIce = clamp(dot(nIce, Lroom), 0.0, 1.0);
    const roomScatter = vec3(1.0, 0.86, 0.70).mul(room).mul(
      a.mul(ndlIce.mul(mix(float(0.030), float(0.005).mul(fernFade), veilDiffMix)))
        .add(sharpRim.mul(mix(float(0.032).add(ndlIce.mul(0.095)), float(0.005).add(ndlIce.mul(0.026)).mul(fernFade), veilDiffMix)))
        .add(spine.mul(mix(float(0.032).add(ndlIce.mul(0.092)), float(0.005).add(ndlIce.mul(0.024)).mul(fernFade), veilDiffMix)))
        .add(rime.mul(float(0.055).add(ndlIce.mul(0.082))))
        .add(frostDust.mul(0.06))
        .add(veilGrain.mul(float(0.010).add(ndlIce.mul(0.038))).mul(mix(0.82, 1.22, veilCryst))),
    );

    // 4. Razor-sharp glassy specular highlights on the smooth prismatic crystal faces!
    const fernSpecScale = mix(float(1.0), fernFade.mul(0.68).add(0.20), veilDiffMix);
    const iceSpecRoom = pow(max(dot(nIce, Hroom), 0.0), 116.0)
      .mul(totalIce)
      .mul(mix(0.55, 1.85, sharpRim.add(spine).min(1.0).mul(fernSpecScale)))
      .mul(float(1.0).sub(rime.mul(0.38)))
      .mul(mix(float(1.0), float(0.52), veilGrain.mul(float(1.0).sub(a))))
      .mul(room)
      .mul(0.98);

    const Hout = normalize(Lout.negate().add(V));
    const iceSpecRim = pow(max(dot(nIce, Hout), 0.0), 64.0)
      .mul(sharpRim.mul(fernSpecScale).add(spine.mul(0.65).mul(fernSpecScale)).add(veilCryst.mul(0.34)))
      .mul(0.38);

    // 5. Crisp HDR pinpoint ice-diamond glints sparkling at crystal edges, spines & hoarfrost facets!
    const gc = floor(mm.mul(1.95));
    const gid = gc.x.add(gc.y.mul(4099.0));
    const gh = hash(gid.add(17.0));
    const gJitter = vec2(hash(gid.mul(3.0).add(1.0)), hash(gid.mul(5.0).add(2.0))).sub(0.5).mul(0.68);
    const gpos = fract(mm.mul(1.95)).sub(0.5).sub(gJitter);
    const viewPhase = gh.mul(137.0).add(V.x.mul(380.0)).add(V.y.mul(320.0)).add(u.time.mul(0.38));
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

    // ---- BREATH CONDENSATION FOG (Silky milky micro-droplet Mie scattering mist) ----
    const wisp1 = mx_noise_float(vec3(mm.mul(0.028), 31.0)).mul(0.5).add(0.5);
    const wisp2 = mx_noise_float(vec3(mm.mul(0.085), 47.0)).mul(0.5).add(0.5);
    const micro1 = mx_noise_float(vec3(mm.mul(0.78), 61.3)).mul(0.5).add(0.5);
    const micro2 = mx_noise_float(vec3(mm.mul(1.65).add(vec2(13.7, 7.1)), 83.9)).mul(0.5).add(0.5);
    const microDroplets = micro1.mul(0.55).add(micro2.mul(0.45));

    const fogA = smoothstep(0.02, 0.72, fog.mul(mix(0.68, 1.26, wisp1.mul(0.7).add(wisp2.mul(0.3))))).mul(0.90);
    const fogBack = diff.mul(1.85).add(vec3(lumBack).mul(0.50));
    const fogRoom = vec3(0.92, 0.87, 0.81).mul(room).mul(0.14);
    const fogSky = vec3(0.46, 0.56, 0.74).mul(0.055);
    const dropSparkle = pow(hoar.id, 20.0).mul(fogA).mul(0.38);
    const fogCol = fogBack.add(fogRoom).add(fogSky)
      .mul(mix(0.88, 1.12, microDroplets))
      .add(vec3(1.0, 0.92, 0.84).mul(dropSparkle));

    col = mix(col, fogCol, fogA.mul(float(1.0).sub(a.mul(0.50))));

    // ---- DELICATE WATER FILM & FINGER-STROKE MENISCUS ----
    const wl = length(wgrad);
    const nWater = normalize(vec3(wgrad.mul(-6.2), 1.0));
    const waterSpec = pow(max(dot(nWater, Hroom), 0.0), 115.0)
      .mul(smoothstep(0.015, 0.095, wl))
      .mul(float(1.0).sub(a.mul(0.6)))
      .mul(1.35);
    const waterRim = pow(max(dot(nWater, normalize(vec3(-0.3, 0.4, 0.9).add(V))), 0.0), 60.0)
      .mul(smoothstep(0.02, 0.11, wl))
      .mul(float(1.0).sub(a.mul(0.6)))
      .mul(0.25);
    col = col
      .add(vec3(1.0, 0.86, 0.68).mul(waterSpec).mul(room))
      .add(vec3(0.72, 0.82, 0.96).mul(waterRim));

    // ---- OBLIQUE GLASS FRESNEL REFLECTION + SUBTLE SMUDGES + FRAME CONTACT AO ----
    const R = vec3(V.x.negate(), V.y.negate(), V.z);
    const lampDirRefl = normalize(vec3(0.55, 0.35, 0.75));
    const lampSpot = exp(length(R.xy.sub(lampDirRefl.xy)).mul(-4.5)).mul(0.060);
    const roomGrad = mix(vec3(0.020, 0.016, 0.013), vec3(0.056, 0.043, 0.032), clamp(R.y.mul(0.5).add(0.5), 0, 1));
    const smudge = mx_noise_float(vec3(wp.xy.mul(5.5), 9.0)).mul(0.5).add(0.5);
    const glassRefl = roomGrad.add(vec3(1.0, 0.80, 0.58).mul(lampSpot))
      .mul(fresnel.mul(2.8).add(0.14))
      .mul(room)
      .mul(mix(0.72, 1.28, smudge));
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
