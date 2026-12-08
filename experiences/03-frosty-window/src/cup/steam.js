// Photorealistic volumetric hot-chocolate steam (WebGPU TSL):
// - Tall (~22-30 cm) sculpted silk-ribbon tendrils rising with slow curling and vertical stretching
// - Secondary fainter wisp that organically splits away from and merges back into the main plume
// - Occasional gentle drift from a cold-window convection air current
// - Hardware-filtered 2D noise texture lookup (3 fetches/px, zero 3D Perlin ALU) & lean 3-layer
//   desktop / 2-layer mobile stack for high FPS on phones and desktop alike.
import * as THREE from 'three/webgpu';
import {
  uv, positionLocal, positionWorld, normalWorld, cameraPosition, uniform, texture,
  vec2, vec3, float, mix, smoothstep, clamp, length, dot, pow, abs, sin, cos, exp, max,
  normalize,
} from 'three/tsl';
import { getSharedNoiseTextures } from '../noiseTex.js';

/**
 * Gracefully twisted, softly curved 3D vertical ribbon mesh anchored at y = 0 (cocoa surface)
 * rising to `height` meters. Subtle cylindrical curvature prevents flat-plane slicing.
 */
function createSteamRibbonGeometry({
  widthBot = 0.048,
  widthTop = 0.165,
  height = 0.30,
  curveRadius = 0.072,
  twist = 0.85,
  baseLeanX = 0.018,
  baseLeanZ = 0.006,
  segsX = 10,
  segsY = 32,
}) {
  const geo = new THREE.PlaneGeometry(1, 1, segsX, segsY);
  const pos = geo.attributes.position;
  const uvAttr = geo.attributes.uv;

  for (let i = 0; i < pos.count; i++) {
    const u = uvAttr.getX(i); // 0..1 across ribbon width
    const v = uvAttr.getY(i); // 0..1 bottom..top
    const s = u * 2 - 1;      // -1..1

    // Smooth buoyant spread: compact near hot rim -> graceful expansion as tendrils curl upward
    const spread = Math.pow(v, 0.78);
    const halfW = THREE.MathUtils.lerp(widthBot, widthTop, spread) * 0.5;
    const xFlat = s * halfW;

    // Gentle cylindrical arc for natural 3D volume
    const arcAngle = xFlat / Math.max(0.032, curveRadius);
    const x = Math.sin(arcAngle) * curveRadius;
    const z = (Math.cos(arcAngle) - 1.0) * curveRadius;

    // Smooth helical twist along height so overlapping ribbons fold & weave in 3D
    const tw = twist * Math.pow(v, 1.25);
    const ct = Math.cos(tw);
    const st = Math.sin(tw);
    const rx = x * ct - z * st;
    const rz = x * st + z * ct;

    const y = v * height;
    pos.setXYZ(
      i,
      rx + baseLeanX * Math.pow(v, 1.38),
      y,
      rz + baseLeanZ * Math.pow(v, 1.38),
    );
  }

  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * TSL shader for a single translucent curling gossamer steam ribbon.
 * Uses 3 fast lookups into the shared tileable noise texture (zero 3D Perlin ALU).
 */
function createSteamRibbonMaterial({
  uTime,
  uPush,
  uDraft,
  noiseTile,
  layout,
  seed = 0,
  riseSpeed = 0.058,
  densityScale = 0.22,
  ribbonTightness = 3.1,
  noiseFreq = 1.0,
  height = 0.30,
  swayAmp = 0.022,
  splitAmp = 0.0,
  splitPhase = 0.0,
  topStart = 0.44,
  topMinCut = 0.72,
  topMaxCut = 0.99,
  loopT = 0,
}) {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
  });

  const snapRad = (w) => (loopT > 0 ? (Math.max(1, Math.round((w * loopT) / (Math.PI * 2))) * Math.PI * 2) / loopT : w);
  const snapCyc = (c) => (loopT > 0 ? Math.max(1, Math.round(c * loopT)) / loopT : c);

  const st = uv();
  const h = st.y;                         // 0 = liquid surface, 1 = top dissipation
  const across = st.x.sub(0.5).mul(2.0);  // -1..1 across ribbon width
  const t = uTime;
  const fSeed = float(seed);

  // ---- 1. Slow Traveling Upward S-Curve Meander + Split/Merge + Cold-Window Draft ----
  const hBend = pow(h, 1.15);
  const wave1 = sin(h.mul(5.4).sub(t.mul(snapRad(0.62))).add(fSeed)).mul(float(swayAmp));
  const wave2 = cos(h.mul(2.9).sub(t.mul(snapRad(0.34))).add(fSeed.mul(2.1))).mul(float(swayAmp * 0.80));
  const waveZ = sin(h.mul(4.1).sub(t.mul(snapRad(0.50))).add(fSeed.mul(1.6))).mul(float(swayAmp * 0.75));

  // Optional secondary-wisp split/merge lateral drift (smoothly peels away, curls, then rejoins!)
  const splitWave = sin(t.mul(snapRad(0.27)).add(float(splitPhase)))
    .mul(sin(t.mul(snapRad(0.14)).add(float(splitPhase * 1.7)).add(0.9)).mul(0.45).add(0.55));
  const splitX = splitWave.mul(float(splitAmp)).mul(pow(h, 0.85));
  const splitZ = cos(t.mul(snapRad(0.23)).add(float(splitPhase))).mul(float(splitAmp * 0.42)).mul(pow(h, 0.95));

  // Occasional gentle cold-window convection draft wafting across (+X) and slightly forward (+Z)
  const draftPow = pow(h, 1.32);
  const roomDraftX = pow(h, 1.45).mul(0.028)
    .add(uDraft.x.mul(draftPow))
    .add(uPush.x.mul(0.056).mul(hBend));
  const roomDraftZ = pow(h, 1.45).mul(0.010)
    .add(uDraft.y.mul(draftPow))
    .add(uPush.y.mul(0.034).mul(hBend));

  mat.positionNode = positionLocal.add(
    vec3(
      wave1.add(wave2).mul(hBend).add(splitX).add(roomDraftX),
      float(0.0),
      waveZ.mul(hBend).add(splitZ).add(roomDraftZ),
    ),
  );

  // ---- 2. Fragment: True 2D Curl-Advected Silky Gossamer Vapor with Gentle Vertical Stretching ----
  const wp = positionWorld;

  // Gentle vertical stretch as warm vapor rises and thins out
  const hStretch = h.div(float(1.0).add(h.mul(0.32)));
  const xFlow = st.x.mul(float(0.85 * noiseFreq));

  let warpUV, filamentUV, fTex2UV;
  if (loopT > 0) {
    // Exact integer-tile UV scrolling over [0, loopT] so tileable noiseTile wraps seamlessly at t = T!
    const yBase = hStretch.mul(float(height * 3.4 * noiseFreq));
    const warpRateY = snapCyc(riseSpeed * 3.4 * noiseFreq * 0.42);
    const filRateY = snapCyc(riseSpeed * 3.4 * noiseFreq * 0.44);
    const fineRateY = snapCyc(0.08);
    warpUV = vec2(
      xFlow.mul(0.46).add(yBase.mul(0.11)).add(fSeed.mul(0.173)),
      yBase.mul(0.42).sub(xFlow.mul(0.09)).sub(t.mul(warpRateY)).add(fSeed.mul(0.291)),
    );
    const wTexLoop = texture(noiseTile, warpUV);
    const ang1L = wTexLoop.r.mul(6.2831853).add(t.mul(snapRad(0.16)));
    const ang2L = wTexLoop.b.mul(6.2831853).sub(t.mul(snapRad(0.22)));
    const curl1L = vec2(cos(ang1L), sin(ang1L));
    const curl2L = vec2(cos(ang2L), sin(ang2L));
    const curlGrowL = mix(float(0.06), float(0.42), pow(h, 0.80));
    filamentUV = vec2(xFlow.mul(0.56).add(yBase.mul(0.08)), yBase.mul(0.44).sub(t.mul(filRateY)))
      .add(curl1L.mul(curlGrowL))
      .add(curl2L.mul(curlGrowL.mul(0.40)))
      .add(vec2(fSeed.mul(0.317), fSeed.mul(0.113)));
    // Use integer 2.0 scale on filamentUV so 2.0 * integer scroll = exact integer wrap!
    fTex2UV = filamentUV.mul(2.0).add(vec2(0.31, t.mul(-fineRateY)));
    var curl1 = curl1L;
    var curl2 = curl2L;
  } else {
    const yFlow = hStretch.mul(float(height * 3.4 * noiseFreq)).sub(t.mul(float(riseSpeed * 3.4 * noiseFreq)));
    warpUV = vec2(
      xFlow.mul(0.46).add(yFlow.mul(0.11)).add(fSeed.mul(0.173)).add(t.mul(0.014)),
      yFlow.mul(0.42).sub(xFlow.mul(0.09)).add(fSeed.mul(0.291)),
    );
    const wTex = texture(noiseTile, warpUV);
    const ang1 = wTex.r.mul(6.2831853).add(t.mul(0.16));
    const ang2 = wTex.b.mul(6.2831853).sub(t.mul(0.22));
    var curl1 = vec2(cos(ang1), sin(ang1));
    var curl2 = vec2(cos(ang2), sin(ang2));
    const curlGrow = mix(float(0.06), float(0.42), pow(h, 0.80));
    filamentUV = vec2(xFlow.mul(0.56).add(yFlow.mul(0.08)), yFlow.mul(0.44))
      .add(curl1.mul(curlGrow))
      .add(curl2.mul(curlGrow.mul(0.40)))
      .add(vec2(fSeed.mul(0.317), fSeed.mul(0.113)));
    fTex2UV = filamentUV.mul(1.85).add(vec2(0.31, t.mul(-0.08)));
  }

  // Fetch 2: Multi-octave smooth vapor FBM + wispy filigree (ZERO closed topographic contour rings!)
  const fTex = texture(noiseTile, filamentUV);
  const fTex2 = texture(noiseTile, fTex2UV);
  const shredNoise = fTex.r;

  // Single organic curling sinuous vapor core
  const spineShift = curl1.x.mul(mix(float(0.16), float(0.56), h))
    .add(curl2.x.mul(0.20).mul(h));
  const spineDist = across.sub(spineShift);
  const spineWidth = mix(float(0.30), float(0.60), h);
  const silkCore = exp(spineDist.div(spineWidth).pow(2.0).negate());

  // Soft billowing multi-octave vapor density (airy filaments separated by clear air gaps, never rings!)
  const fbmMain = fTex.r.mul(0.42).add(fTex.g.mul(0.36)).add(fTex.b.mul(0.22));
  const fbmFine = fTex2.g.mul(0.55).add(fTex2.b.mul(0.45));
  const billow = smoothstep(0.26, 0.78, fbmMain);
  const fineWisp = smoothstep(0.34, 0.84, fbmFine);
  const wispyCore = pow(clamp(billow.mul(0.68).add(fineWisp.mul(0.44)), 0.0, 1.0), float(ribbonTightness * 0.68));

  const wispSignal = silkCore.mul(wispyCore.mul(0.92).add(billow.mul(0.22)));

  // ---- 3. Tall, Smooth Volumetric Envelopes (reaches 22-30 cm cleanly, dissolves organically) ----
  const acrossFade = pow(clamp(float(1.0).sub(across.mul(across)), 0.0, 1.0), 1.75);
  // Start slightly above the cocoa surface so the marshmallows stay crisp & un-hazed
  const botFade = smoothstep(0.025, 0.14, h);
  // High, wispy dissipation: stays delicate & readable well past mid-height, shreds softly at 22-30 cm
  const topCutoff = mix(float(topMinCut), float(topMaxCut), shredNoise);
  const topFade = smoothstep(topCutoff, float(topStart), h).mul(smoothstep(1.0, 0.84, h));

  // Grazing view-angle fade so curved ribbons never show a polygon edge
  const V = normalize(cameraPosition.sub(wp));
  const ndv = abs(dot(normalize(normalWorld), V));
  const viewFade = pow(smoothstep(0.08, 0.55, ndv), 1.2);

  const density = clamp(wispSignal.mul(acrossFade).mul(botFade).mul(topFade).mul(viewFade), 0.0, 1.0);

  // ---- 4. Physically Motivated Dual Lighting: Backlit Window Mie Scatter + Warm Lamp Side-Key ----
  // Soft directional density gradient toward the warm 3000K lamp (+X, +Y) for luminous warm crests
  const lampTex = texture(noiseTile, filamentUV.add(vec2(0.036, 0.018)));
  const fbmLamp = lampTex.r.mul(0.42).add(lampTex.g.mul(0.36)).add(lampTex.b.mul(0.22));
  const lampCrest = clamp(fbmMain.sub(fbmLamp).mul(3.4).add(0.38), 0.0, 1.0)
    .mul(smoothstep(-0.65, 0.85, across));

  const fXS = float(layout.xS);
  const fYR = float(layout.yR);
  const inWindowX = smoothstep(fXS.sub(0.015), fXS.add(0.065), wp.x);
  const inWindowY = smoothstep(fYR.sub(0.025), fYR.add(0.050), wp.y);
  const windowBacklight = inWindowX.mul(inWindowY);

  const bokehDist = length(vec2(wp.x.sub(-0.08).div(0.28), wp.y.sub(0.04).div(0.20)));
  const warmBokeh = exp(bokehDist.mul(bokehDist).negate());

  const lampColor = vec3(1.26, 0.93, 0.62);
  const coolBacklit = vec3(0.80, 0.90, 1.07);
  const warmBacklit = vec3(1.18, 0.96, 0.74);
  const backlitColor = mix(coolBacklit, warmBacklit, clamp(warmBokeh.mul(0.86).add(0.14), 0.0, 1.0));

  const backlitStrength = mix(float(0.14), float(1.06), windowBacklight);
  const radiance = backlitColor.mul(backlitStrength.mul(0.84))
    .add(lampColor.mul(lampCrest.mul(0.70)));

  mat.colorNode = radiance;
  // Delicate airy optical density: clearly readable 20-30 cm tall tendrils, never smoky!
  const visibility = mix(float(0.22), float(1.0), clamp(windowBacklight.add(lampCrest.mul(0.45)), 0.0, 1.0));
  mat.opacityNode = clamp(density.mul(float(densityScale)).mul(visibility), 0.0, 0.30);

  return mat;
}

/**
 * Layered volumetric curling steam plume anchored at the hot chocolate surface.
 * Desktop: 3 sculpted ribbons (primary tall ~30 cm hero plume, fainter splitting/merging ~27 cm
 * secondary wisp, and a cross-depth ~22 cm tendril).
 * Mobile: 2 lightweight ribbons (primary tall plume + fainter splitting/merging wisp).
 */
export function createSteam({ layout, isMobile = false, baseCameraYaw = 0.78, loopT = 0 } = {}) {
  const group = new THREE.Group();
  const uTime = uniform(0);
  const uPush = uniform(new THREE.Vector2(0, 0));
  const uDraft = uniform(new THREE.Vector2(0, 0));
  const { noiseTile } = getSharedNoiseTextures();

  const desktopLayers = [
    // Layer 1: Primary tall graceful S-curling silk tendril rising ~28-30 cm
    {
      widthBot: 0.050, widthTop: 0.172, height: 0.315, curveRadius: 0.074,
      twist: 0.92, baseLeanX: 0.012, baseLeanZ: 0.005, yaw: baseCameraYaw - 0.10,
      ox: -0.004, oz: 0.002, seed: 1.4, riseSpeed: 0.056, densityScale: 0.245,
      ribbonTightness: 1.95, noiseFreq: 0.96, swayAmp: 0.024,
      splitAmp: 0.0, splitPhase: 0.0, topStart: 0.42, topMinCut: 0.72, topMaxCut: 0.99,
    },
    // Layer 2: Secondary fainter gossamer wisp that organically splits off & merges back (~26-28 cm)
    {
      widthBot: 0.038, widthTop: 0.150, height: 0.285, curveRadius: 0.062,
      twist: -1.10, baseLeanX: 0.020, baseLeanZ: -0.004, yaw: baseCameraYaw + 0.18,
      ox: 0.006, oz: -0.003, seed: 7.3, riseSpeed: 0.062, densityScale: 0.160,
      ribbonTightness: 2.15, noiseFreq: 1.08, swayAmp: 0.026,
      splitAmp: 0.048, splitPhase: 0.7, topStart: 0.38, topMinCut: 0.66, topMaxCut: 0.97,
    },
    // Layer 3: Cross-depth counter-twisting curl for volumetric 3D parallax & warm rim connection (~22 cm)
    {
      widthBot: 0.046, widthTop: 0.135, height: 0.230, curveRadius: 0.064,
      twist: 0.78, baseLeanX: 0.004, baseLeanZ: 0.007, yaw: baseCameraYaw - 0.38,
      ox: -0.005, oz: 0.005, seed: 15.8, riseSpeed: 0.050, densityScale: 0.165,
      ribbonTightness: 2.00, noiseFreq: 1.04, swayAmp: 0.020,
      splitAmp: -0.018, splitPhase: 2.4, topStart: 0.34, topMinCut: 0.64, topMaxCut: 0.95,
    },
  ];

  const layers = isMobile ? [desktopLayers[0], desktopLayers[1]] : desktopLayers;
  const segsX = isMobile ? 7 : 10;
  const segsY = isMobile ? 22 : 32;

  for (let i = 0; i < layers.length; i++) {
    const cfg = layers[i];
    const geo = createSteamRibbonGeometry({
      widthBot: cfg.widthBot,
      widthTop: cfg.widthTop,
      height: cfg.height,
      curveRadius: cfg.curveRadius,
      twist: cfg.twist,
      baseLeanX: cfg.baseLeanX,
      baseLeanZ: cfg.baseLeanZ,
      segsX,
      segsY,
    });
    const mat = createSteamRibbonMaterial({
      uTime,
      uPush,
      uDraft,
      noiseTile,
      layout,
      seed: cfg.seed,
      riseSpeed: cfg.riseSpeed,
      densityScale: isMobile ? cfg.densityScale * 1.18 : cfg.densityScale,
      ribbonTightness: cfg.ribbonTightness,
      noiseFreq: cfg.noiseFreq,
      height: cfg.height,
      swayAmp: cfg.swayAmp,
      splitAmp: cfg.splitAmp,
      splitPhase: cfg.splitPhase,
      topStart: cfg.topStart,
      topMinCut: cfg.topMinCut,
      topMaxCut: cfg.topMaxCut,
      loopT,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cfg.ox, 0, cfg.oz);
    mesh.rotation.y = cfg.yaw;
    mesh.renderOrder = 10 + i;
    mesh.frustumCulled = false;
    group.add(mesh);
  }

  const pushTarget = new THREE.Vector2(0, 0);
  const pushCur = new THREE.Vector2(0, 0);

  return {
    group,
    uTime,
    setPointerImpulse(ix, iy) {
      pushTarget.set(
        THREE.MathUtils.clamp(ix, -1.0, 1.0),
        THREE.MathUtils.clamp(iy, -1.0, 1.0),
      );
    },
    update(t, dt) {
      uTime.value = t;
      if (loopT > 0) {
        uPush.value.set(0, 0);
        const w = (Math.PI * 2) / loopT;
        const gustEnv = Math.max(0, Math.sin(t * w + 0.5) * Math.sin(t * w + 1.9) + 0.12);
        const gust = gustEnv * gustEnv;
        const swayDir = 0.65 + 0.35 * Math.sin(t * w + 0.8);
        uDraft.value.set(
          gust * 0.058 * swayDir + Math.sin(t * w) * 0.010,
          gust * 0.028 + Math.cos(t * w) * 0.005,
        );
        return;
      }
      pushCur.lerp(pushTarget, 1 - Math.exp(-dt * 2.8));
      pushTarget.multiplyScalar(Math.exp(-dt * 1.8));
      uPush.value.copy(pushCur);

      // Deterministic occasional gentle cold-window air current drift:
      // calm rising periods punctuated every ~14-20s by a soft sideways + slightly forward waft
      const gustEnv = Math.max(0, Math.sin(t * 0.24 + 0.5) * Math.sin(t * 0.11 + 1.9) + 0.12);
      const gust = gustEnv * gustEnv;
      const swayDir = 0.65 + 0.35 * Math.sin(t * 0.17 + 0.8);
      uDraft.value.set(
        gust * 0.068 * swayDir + Math.sin(t * 0.19) * 0.010,
        gust * 0.032 + Math.cos(t * 0.15) * 0.005,
      );
    },
  };
}
