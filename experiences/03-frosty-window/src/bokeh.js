// Physically-based full-frame 50mm f/1.4 optical bokeh & DoF system (WebGPU TSL):
//  - Unified thin-lens Circle of Confusion CoC(z) = CoC_inf * |1 - focusDist / z| shared
//    between the HDR street gather and instanced point-light bokeh sprites.
//  - Depth-encoded RGBA16F street buffer (alpha = viewZ / (viewZ + DEPTH_SCALE)) for
//    bleed-free depth-aware bokeh gather AND soft out-of-focus foreground occlusion of sprites.
//  - Cat's-eye mechanical vignetting (swirl toward frame corners), finite bulb convolution
//    (crisp edges for mini fairy bulbs, creamy soft penumbra for large lamp globes),
//    spherical-aberration soap-bubble rim, subtle aspherical onion rings, pupil micro-dust,
//    and per-channel longitudinal chromatic aberration (LoCA) edge dispersion.
import * as THREE from 'three/webgpu';
import {
  Fn, Loop, vec2, vec3, vec4, float, uv, screenUV, texture, cos, sin, sqrt, length, smoothstep,
  mix, max, min, clamp, fract, instancedBufferAttribute, cameraProjectionMatrix, cameraViewMatrix,
  positionGeometry, varying, time, select, abs,
} from 'three/tsl';
import { getSharedNoiseTextures } from './noiseTex.js';

export const FOCUS_M = 0.55;      // focus plane on the frosted window pane (~0.55 m)
export const DEPTH_SCALE = 4.5;   // hyperbolic depth encoding scale (high precision 0.5m..50m)

/** Encode positive linear camera distance (meters) into [0, 1] for RGBA16F alpha channel. */
export const encodeDepth = (viewZ) => {
  const z = max(viewZ, 0.05);
  return clamp(z.div(z.add(DEPTH_SCALE)), 0.0, 0.996);
};

/** Decode linear camera distance (meters) from [0, 1] alpha channel. */
export const decodeDepth = (enc) => {
  const e = clamp(enc, 0.0, 0.996);
  return e.mul(DEPTH_SCALE).div(max(float(1.0).sub(e), 0.004));
};

/** Normalized thin-lens Circle of Confusion (0 at focus plane -> 1 at infinity). */
export const thinLensCoC = (viewZ, focusM = FOCUS_M) => {
  const z = max(viewZ, 0.08);
  return clamp(abs(float(1.0).sub(float(focusM).div(z))), 0.015, 1.0);
};

/**
 * Depth-preserving 3x3 tent pre-filter for half-res HDR street buffer.
 * Softens 2px sub-tap footprints so the circular bokeh gather is 100% free of tap stippling
 * while preserving sharp depth in alpha for crisp foreground/background separation.
 */
export function preBlurStreet(baseTex, texelSize) {
  return Fn(() => {
    const st = uv();
    const c0 = texture(baseTex, st);
    const z0 = decodeDepth(c0.a);
    const acc = c0.rgb.mul(4.0).toVar();
    const wSum = float(4.0).toVar();

    const offsets = [
      [-1, -1, 1], [0, -1, 2], [1, -1, 1],
      [-1,  0, 2],             [1,  0, 2],
      [-1,  1, 1], [0,  1, 2], [1,  1, 1],
    ];
    for (const [ox, oy, kw] of offsets) {
      const s = texture(baseTex, st.add(vec2(ox, oy).mul(texelSize).mul(1.35)));
      const zs = decodeDepth(s.a);
      // Only blend samples at similar depth so near exterior sill doesn't bleed into far street
      const depthOk = smoothstep(1.8, 0.25, abs(zs.sub(z0)).div(max(min(z0, zs), 0.6)));
      const w = float(kw).mul(depthOk);
      acc.addAssign(s.rgb.mul(w));
      wSum.addAssign(w);
    }
    return vec4(acc.div(wSum), c0.a);
  })();
}

/**
 * Physically-based Cat's-Eye Circular Aperture Bokeh Gather on the HDR street buffer.
 *  - Uses the exact same CoC(z) and corner cat's-eye vignetting as the point-light sprites.
 *  - Bright HDR areas (shopfronts, lit windows, lamp reflections) take on true circular/cat's-eye
 *    aperture bokeh shapes with a subtle soap-bubble rim instead of flat Gaussian smears.
 */
export function bokehGather(preTex, { coc, aspect, focusDist }, taps = 80) {
  return Fn(() => {
    const st = uv();
    const center = texture(preTex, st);
    const z0 = decodeDepth(center.a);
    const coc0 = thinLensCoC(z0, focusDist);

    // Cat's-eye optical vignetting ellipse matching point-light bokeh sprites
    const ndc = st.mul(2.0).sub(1.0);
    const sc = ndc.mul(vec2(aspect.mul(0.62), 1.0));
    const radLen = length(sc);
    const vigAmt = smoothstep(0.12, 1.20, radLen).mul(0.42);
    const dir = sc.div(max(radLen, 0.0001));
    const perp = vec2(dir.y.negate(), dir.x);
    const axisScale = float(1.0).sub(vigAmt.mul(0.46));
    const perpScale = sqrt(max(float(1.0).sub(vigAmt.mul(vigAmt).mul(0.24)), 0.55));
    const shiftVec = dir.mul(vigAmt.mul(-0.46));

    const maxRad = vec2(coc.div(aspect), coc);
    const acc = vec3(0.0).toVar();
    const wSum = float(0.0001).toVar();

    // Near-focused foreground (e.g. exterior windowsill) should not receive background bleed
    const isNearFg = smoothstep(0.42, 0.18, coc0);

    Loop(taps, ({ i }) => {
      const fi = float(i).add(0.5);
      const ang = fi.mul(2.39996323);
      const r = sqrt(fi.div(float(taps)));
      const p = vec2(cos(ang), sin(ang)).mul(r);

      // Warp unit disc into cat's-eye aperture so 100% of taps do useful work
      const pAlong = p.x.mul(dir.x).add(p.y.mul(dir.y));
      const pPerp = p.x.mul(perp.x).add(p.y.mul(perp.y));
      const pCat = dir.mul(pAlong.mul(axisScale)).add(perp.mul(pPerp.mul(perpScale))).add(shiftVec);

      const tapUV = clamp(st.add(pCat.mul(maxRad)), vec2(0.001), vec2(0.999));
      const s = texture(preTex, tapUV);
      const zS = decodeDepth(s.a);
      const cocS = thinLensCoC(zS, focusDist);

      // Scatter-as-gather validity: sample at distance r contributes if its CoC reaches center
      const cocReach = smoothstep(r.sub(0.12), r.add(0.08), cocS);
      // Block far background samples from bleeding onto the near-focused exterior windowsill
      const bgBehindNear = smoothstep(0.4, 1.5, zS.sub(z0)).mul(isNearFg);
      const fgMask = float(1.0).sub(bgBehindNear);

      // Subtle spherical-aberration aperture rim weight so bright windows get crisp bokeh shapes
      const rimW = float(0.86).add(smoothstep(0.55, 0.94, r).mul(0.28));
      const w = cocReach.mul(fgMask).mul(rimW);

      acc.addAssign(s.rgb.mul(w));
      wSum.addAssign(w);
    });

    const blurred = acc.div(wSum);
    // Keep near-focused foreground crisp by blending gently toward center sample when coc0 is tiny
    const sharpMix = smoothstep(0.22, 0.06, coc0);
    return vec4(mix(blurred, center.rgb, sharpMix), center.a);
  })();
}

/** Fast golden-angle disc blur for frost subsurface diffuse backlight (`diffRT`). */
export function discBlur(tex, rad, taps = 44) {
  return Fn(() => {
    const acc = vec3(0).toVar();
    const st = uv();
    Loop(taps, ({ i }) => {
      const fi = float(i).add(0.5);
      const a = fi.mul(2.39996323);
      const r = sqrt(fi.div(float(taps)));
      acc.addAssign(texture(tex, clamp(st.add(vec2(cos(a), sin(a)).mul(r).mul(rad)), vec2(0.001), vec2(0.999))).rgb);
    });
    return vec4(acc.div(float(taps)), 1);
  })();
}

// Smooth maximum for clean optical cat's-eye corner intersections
const smax = (a, b, k) => {
  const h = max(float(k).sub(abs(a.sub(b))), 0.0).div(float(k));
  return max(a, b).add(h.mul(h).mul(float(k).mul(0.25)));
};

/**
 * Physically-based HDR Bokeh Sprites integrated with the exact same thin-lens optics.
 *
 * lights: [{
 *   p: [x, y, z],    // world position (meters)
 *   c: [r, g, b],    // rich linear chromaticity
 *   i: intensity,    // HDR luminous intensity (1.0 = standard fairy bulb, 4..9 = bright lamp)
 *   r?: physRadius,  // physical light-source radius in meters (default 0.008m mini bulb)
 *   tw?: phase,      // <0 steady, >=0 organic twinkle seed
 * }]
 * u: { coc, aspect, gain, focusDist, tanHalfFov, resY, time }
 * baseTex: depth-encoded street render target texture for real foreground silhouette occlusion
 */
export function createBokeh(lights, u, { snow = false, baseTex = null, isMobile = false, loopT = 0 } = {}) {
  const { noiseTile } = getSharedNoiseTextures();
  const n = lights.length;
  const pa = new Float32Array(n * 4);
  const ca = new Float32Array(n * 4);
  const sa = new Float32Array(n * 4); // x = physRadius, y = seed, z = animRate1, w = animRate2

  const snapRad = (w) => (loopT > 0 ? (Math.max(1, Math.round((w * loopT) / (Math.PI * 2))) * Math.PI * 2) / loopT : w);
  const snapCyc = (c) => (loopT > 0 ? Math.max(1, Math.round(c * loopT)) / loopT : c);

  lights.forEach((l, k) => {
    const ph = l.tw ?? -1;
    pa.set([...l.p, ph], k * 4);
    ca.set([...l.c, l.i], k * 4);
    const rate1 = snow
      ? snapCyc(0.028 + Math.max(0, ph) * 0.024)
      : snapRad(1.2 + Math.max(0, ph) * 2.0);
    const rate2 = snow
      ? snapRad(0.32 + Math.max(0, ph) * 0.28)
      : snapRad(3.2 + Math.max(0, ph) * 2.5);
    sa.set([l.r ?? (snow ? 0.006 : 0.008), ((k * 0.6180339887) % 1), rate1, rate2], k * 4);
  });

  const posAttr = new THREE.InstancedBufferAttribute(pa, 4);
  const iP = instancedBufferAttribute(posAttr);
  const iC = instancedBufferAttribute(new THREE.InstancedBufferAttribute(ca, 4));
  const iS = instancedBufferAttribute(new THREE.InstancedBufferAttribute(sa, 4));
  const uClk = u.time ?? time;

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const worldPos = Fn(() => {
    if (!snow) return iP.xyz;
    // Gently drifting snow flakes in 3D space outside the window (snapped to whole cycles in loop mode)
    const ph = iP.w;
    const speed = iS.z;
    const swayRate = iS.w;
    const y = fract(ph.mul(7.31).sub(uClk.mul(speed))).mul(7.2).sub(2.4);
    const sway = sin(uClk.mul(swayRate).add(ph.mul(41.0))).mul(0.26);
    const x = iP.x.add(sway);
    return vec3(x, y, iP.z);
  });

  const vCenter = varying(vec2(0), 'vBokehCenter');
  const vTotalR = varying(float(0.03), 'vBokehTotalR');
  const vSrcFrac = varying(float(0.05), 'vBokehSrcFrac');
  const vDepth = varying(float(10.0), 'vBokehDepth');
  const vCocNorm = varying(float(1.0), 'vBokehCocNorm');

  mat.vertexNode = Fn(() => {
    const wp = worldPos();
    const clip = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(wp, 1.0));
    const viewZ = max(clip.w, 0.08);

    // Exact thin-lens CoC (screen-height radius fraction)
    const cocNorm = thinLensCoC(viewZ, u.focusDist);
    const cocScreen = cocNorm.mul(u.coc);

    // Finite physical light source angular radius on screen (convolves with lens CoC)
    const srcScreen = iS.x.div(viewZ.mul(u.tanHalfFov).mul(2.0));
    const totalR = cocScreen.add(srcScreen);

    vCenter.assign(clip.xy.div(max(clip.w, 0.001)));
    vTotalR.assign(totalR);
    vSrcFrac.assign(clamp(srcScreen.mul(1.85).div(max(totalR, 0.0005)), 0.0, 0.72));
    vDepth.assign(viewZ);
    vCocNorm.assign(cocNorm);

    // Pad quad slightly (1.08x) so LoCA dispersion & AA never clip on quad edges
    const quadRad = totalR.mul(1.08);
    // PlaneGeometry(1,1) has positionGeometry.xy in [-0.5, 0.5]; in NDC screen height is 2.0,
    // so radius totalR (fraction of screen height) corresponds to NDC half-extent 2*totalR.
    const off = positionGeometry.xy.mul(4.0).mul(vec2(float(1.0).div(u.aspect), 1.0)).mul(quadRad);
    return vec4(clip.xy.add(off.mul(clip.w)), clip.z, clip.w);
  })();

  mat.colorNode = Fn(() => {
    // q spans [-1.08, 1.08] across the padded quad; unit disc sits at |q| = 1.0
    const q = uv().mul(2.0).sub(1.0).mul(1.08);
    const r1 = length(q);

    // ---- 1. True Cat's-Eye Mechanical Vignetting (swirl toward frame corners) ----
    const sc = vCenter.mul(vec2(u.aspect.mul(0.64), 1.0));
    const radLen = length(sc);
    const vigAmt = smoothstep(0.14, 1.15, radLen).mul(0.54);
    const shift = sc.div(max(radLen, 0.0001)).mul(vigAmt);
    const r2 = length(q.add(shift));
    const rEff = smax(r1, r2, 0.048);

    // ---- 2. Razor-Crisp 1080p AA + Physical Finite-Bulb Convolution Penumbra ----
    const radPx = max(vTotalR.mul(u.resY), 1.0);
    const pxAA = float(2.2).div(radPx);
    const baseAA = snow
      ? clamp(float(0.55).add(vCocNorm.mul(0.22)), 0.45, 0.80)
      : max(max(pxAA, float(0.028)), vSrcFrac);

    // ---- 3. Longitudinal Chromatic Aberration (LoCA) — True Per-Channel Edge ----
    // Behind focus, fast primes exhibit a delicate emerald-cyan outer edge & warm inner shift.
    const pointness = snow ? float(0.0) : smoothstep(0.40, 0.05, vSrcFrac);
    const caShift = float(0.011).mul(pointness);
    const mR = smoothstep(1.0, float(1.0).sub(baseAA), rEff.mul(float(1.0).add(caShift.mul(1.10))));
    const mG = smoothstep(1.0, float(1.0).sub(baseAA), rEff.mul(float(1.0).sub(caShift.mul(0.65))));
    const mB = smoothstep(1.0, float(1.0).sub(baseAA), rEff.mul(float(1.0).add(caShift.mul(0.25))));
    const discRGB = vec3(mR, mG, mB);

    // ---- 4. Optical Pupil Profile: Soap-Bubble Rim, Onion Rings & Micro-Dust ----
    const seed = iS.y;
    // Spherical aberration subtle soap-bubble outer bevel (follows BOTH cat's-eye edges!)
    const soapProfile = float(0.86)
      .add(smoothstep(0.56, 0.91, rEff).mul(0.28))
      .sub(smoothstep(0.93, 1.0, rEff).mul(0.10));
    // Soft large globes (streetlamps) & snow are lushly center-weighted
    const softProfile = float(0.50).add(smoothstep(0.96, 0.0, r1).mul(0.76));
    const pupilProfile = snow ? softProfile : mix(softProfile, soapProfile, pointness);

    // Faint concentric aspherical onion-ring micro-texture (~5% on crisp point bulbs)
    const onionMask = smoothstep(0.10, 0.44, r1).mul(smoothstep(1.0, 0.84, r1)).mul(pointness);
    const onion = float(1.0).add(
      sin(r1.mul(32.0).add(seed.mul(6.283))).mul(0.044)
        .add(sin(r1.mul(63.0).add(seed.mul(19.1))).mul(0.022))
        .mul(onionMask),
    );

    // Subtle real-lens glass mottling & tiny pupil dust specks (1 fast texture lookup, zero 3D noise!)
    let dustFactor = float(1.0);
    if (!isMobile && !snow) {
      const mTex = texture(noiseTile, q.mul(0.32).add(vCenter.mul(0.08)));
      const mottle = mTex.g.sub(0.5).mul(0.14).add(mTex.b.sub(0.5).mul(0.07));
      const dSpeck1 = smoothstep(0.11, 0.03, length(q.sub(vec2(0.26, -0.21)))).mul(0.105);
      const dSpeck2 = smoothstep(0.08, 0.02, length(q.sub(vec2(-0.34, 0.19)))).mul(0.085);
      dustFactor = float(1.0).add(mottle.mul(pointness)).sub(dSpeck1.add(dSpeck2).mul(pointness));
    }

    // ---- 5. Subtle Organic Bulb Twinkle (scintillation / filament shimmer, loop-snapped when loopT > 0) ----
    const tw = select(
      iP.w.lessThan(0.0),
      float(1.0),
      sin(uClk.mul(iS.z).add(iP.w.mul(47.0))).mul(0.10)
        .add(sin(uClk.mul(iS.w).add(iP.w.mul(19.0))).mul(0.045))
        .add(0.93),
    );

    // ---- 6. Energy Conservation + HDR Core + Mechanical Vignetting Falloff ----
    // Smaller CoC concentrates the same bulb's energy into a brighter disc!
    const areaBoost = clamp(u.coc.mul(u.coc).div(max(vTotalR.mul(vTotalR), 0.00012)), 0.20, 3.8);
    // Gentle optical cos^4 vignetting toward extreme corners
    const cornerDim = float(1.0).sub(vigAmt.mul(0.30));
    // Bright HDR bulbs & lamps have a luminous hot interior so tone-mapping rolls the core to warm white
    // while keeping deeply saturated color around the disc edge!
    const hotCore = float(1.0).add(
      smoothstep(0.82, 0.0, r1).mul(smoothstep(0.95, 3.6, iC.w)).mul(snow ? 0.0 : 0.65),
    );

    // ---- 7. Soft Out-of-Focus Foreground Occlusion (5-tap diagonal on desktop, 1-tap on mobile) ----
    let occVis = float(1.0);
    if (baseTex) {
      const cDepth = decodeDepth(texture(baseTex, screenUV).a);
      const v0 = float(1.0).sub(smoothstep(1.1, 3.2, vDepth.sub(cDepth)));
      if (isMobile) {
        occVis = v0.mul(0.84).add(0.16);
      } else {
        const occCoc = thinLensCoC(cDepth, u.focusDist);
        const dxy = vec2(occCoc.mul(u.coc).mul(0.65).div(u.aspect), occCoc.mul(u.coc).mul(0.65));
        const visAt = (uvOff) => {
          const d = decodeDepth(texture(baseTex, clamp(screenUV.add(uvOff), vec2(0.001), vec2(0.999))).a);
          return float(1.0).sub(smoothstep(1.1, 3.2, vDepth.sub(d)));
        };
        const v1 = visAt(vec2(dxy.x, dxy.y));
        const v2 = visAt(vec2(dxy.x.negate(), dxy.y));
        const v3 = visAt(vec2(dxy.x, dxy.y.negate()));
        const v4 = visAt(vec2(dxy.x.negate(), dxy.y.negate()));
        const avgVis = v0.mul(0.28).add(v1.add(v2).add(v3).add(v4).mul(0.18));
        occVis = avgVis.mul(0.84).add(0.16);
      }
    }

    const energy = iC.w.mul(u.gain).mul(snow ? 1.0 : tw).mul(areaBoost).mul(cornerDim).mul(hotCore).mul(occVis);
    const out = iC.rgb.mul(energy).mul(discRGB).mul(pupilProfile).mul(onion).mul(dustFactor);
    return vec4(max(out, vec3(0.0)), 1.0);
  })();

  const geo = new THREE.PlaneGeometry(1, 1);
  const mesh = new THREE.InstancedMesh(geo, mat, n);
  mesh.frustumCulled = false;
  mesh.userData.posAttr = posAttr;
  return mesh;
}

/**
 * Multi-depth falling winter snow outside the window:
 *  - Soft ghostly flakes close to the glass (large faint translucent discs with warm/cool catch)
 *  - Subtle mid-air snow drifting through golden streetlamp pools
 */
export function snowLights(n = 180, seed = 5) {
  let a = seed;
  const r = () => ((a = (a * 1664525 + 1013904223) >>> 0) / 4294967296);
  const out = [];
  for (let k = 0; k < n; k++) {
    const layer = r();
    // 18% very close foreground flakes (in front of or just behind focus -> big soft dreamy discs)
    // 32% near-mid (1.2..3.2m), 50% mid-street (3.2..11m)
    let z, i, rad;
    if (layer < 0.24) {
      // Very close drifting snowflakes just outside the pane -> large ghostly faint translucent discs!
      z = -1.05 - r() * 1.25;
      i = 0.022 + r() * 0.028;
      rad = 0.028 + r() * 0.024;
    } else if (layer < 0.56) {
      z = -2.3 - r() * 2.8;
      i = 0.015 + r() * 0.020;
      rad = 0.018 + r() * 0.018;
    } else {
      z = -5.1 - Math.pow(r(), 1.3) * 8.0;
      i = 0.008 + r() * 0.014;
      rad = 0.012 + r() * 0.014;
    }
    // Center X along the oblique camera sightline (x ≈ 0.50 * z)
    const xCenter = z * 0.50;
    const spreadX = 1.6 + (-z) * 1.35;
    const x = xCenter + (r() - 0.5) * spreadX;
    // Flakes near warm streetlamps catch golden amber light; others catch cool moonlit blue
    const warmCatch = r() < 0.55;
    const c = warmCatch ? [1.0, 0.68, 0.34] : [0.58, 0.74, 1.0];
    out.push({ p: [x, 0, z], c, i, r: rad, tw: r() });
  }
  return out;
}
