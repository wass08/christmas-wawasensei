// Photorealistic volumetric hot-chocolate steam (WebGPU TSL):
// - Sculpted, intertwining 3D curving silk-ribbon tendrils (ZERO sprite blobs, ZERO fuzzy fog pillar!)
// - Real-time upward-propagating sinuous S-curve waves + 3D domain-warped curl-noise filaments
// - Crisp-yet-soft luminous folded vapor ridges separated by clear air gaps (true gossamer look)
// - Physically motivated Mie forward-scattered window/bokeh backlight (glows against bright window,
//   nearly invisible against dark wood/plaster) + warm 3000K lamp side-key crests
// - Gentle damped pointer/hand breeze deflection; lightweight 3-ribbon mobile path
import * as THREE from 'three/webgpu';
import {
  uv, positionLocal, positionWorld, normalWorld, cameraPosition, uniform,
  vec2, vec3, float, mix, smoothstep, clamp, length, dot, pow, abs, sin, cos, exp,
  normalize, mx_noise_float, mx_noise_vec3,
} from 'three/tsl';

/**
 * Builds a gracefully twisted, softly curved 3D vertical ribbon mesh anchored at y = 0 (cocoa surface)
 * rising to `height` meters. Subtle cylindrical curvature avoids flat-plane intersections.
 */
function createSteamRibbonGeometry({
  widthBot = 0.048,
  widthTop = 0.135,
  height = 0.25,
  curveRadius = 0.068,
  twist = 0.65,
  baseLeanX = 0.014,
  baseLeanZ = 0.005,
  segsX = 12,
  segsY = 38,
}) {
  const geo = new THREE.PlaneGeometry(1, 1, segsX, segsY);
  const pos = geo.attributes.position;
  const uvAttr = geo.attributes.uv;

  for (let i = 0; i < pos.count; i++) {
    const u = uvAttr.getX(i); // 0..1 across ribbon width
    const v = uvAttr.getY(i); // 0..1 bottom..top
    const s = u * 2 - 1;      // -1..1

    // Smooth buoyant spread: compact near hot rim -> graceful expansion as eddies curl outward
    const spread = Math.pow(v, 0.82);
    const halfW = THREE.MathUtils.lerp(widthBot, widthTop, spread) * 0.5;
    const xFlat = s * halfW;

    // Gentle cylindrical arc so the ribbon wraps smoothly in 3D volume
    const arcAngle = xFlat / Math.max(0.032, curveRadius);
    const x = Math.sin(arcAngle) * curveRadius;
    const z = (Math.cos(arcAngle) - 1.0) * curveRadius;

    // Smooth helical twist along height so overlapping ribbons fold & weave in 3D
    const tw = twist * Math.pow(v, 1.35);
    const ct = Math.cos(tw);
    const st = Math.sin(tw);
    const rx = x * ct - z * st;
    const rz = x * st + z * ct;

    const y = v * height;
    pos.setXYZ(
      i,
      rx + baseLeanX * Math.pow(v, 1.45),
      y,
      rz + baseLeanZ * Math.pow(v, 1.45),
    );
  }

  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * TSL shader for a single translucent curling gossamer steam ribbon.
 * Produces thin, sinuous, twisting luminous vapor folds with clear transparent air between them.
 */
function createSteamRibbonMaterial({
  uTime,
  uPush,
  layout,
  seed = 0,
  riseSpeed = 0.072,
  densityScale = 0.24,
  ribbonTightness = 3.2,
  noiseFreq = 1.0,
  height = 0.25,
  swayAmp = 0.018,
  isLowVeil = false,
}) {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
  });

  const st = uv();
  const h = st.y;                         // 0 = liquid surface, 1 = top dissipation
  const across = st.x.sub(0.5).mul(2.0);  // -1..1 across ribbon width
  const t = uTime;
  const fSeed = float(seed);

  // ---- 1. Vertex-Level Traveling Upward S-Curve Buoyant Meander + Pointer Breeze ----
  // Traveling upward wave (h * k - t * w) makes real curls visibly glide, arc & twist upward!
  const hBend = pow(h, 1.20);
  const wave1 = sin(h.mul(6.2).sub(t.mul(0.92)).add(fSeed)).mul(float(swayAmp));
  const wave2 = cos(h.mul(3.4).sub(t.mul(0.48)).add(fSeed.mul(2.1))).mul(float(swayAmp * 0.78));
  const waveZ = sin(h.mul(4.9).sub(t.mul(0.76)).add(fSeed.mul(1.6))).mul(float(swayAmp * 0.78));

  // Gentle natural warm-room draft drifting lazily upward-right across the frosted pane
  const roomDraftX = pow(h, 1.48).mul(0.042).add(uPush.x.mul(0.058).mul(hBend));
  const roomDraftZ = pow(h, 1.48).mul(0.016).add(uPush.y.mul(0.036).mul(hBend));

  mat.positionNode = positionLocal.add(
    vec3(
      wave1.add(wave2).mul(hBend).add(roomDraftX),
      float(0.0),
      waveZ.mul(hBend).add(roomDraftZ),
    ),
  );

  // ---- 2. Fragment: 3D Domain-Warped Curl-Advected Silky Gossamer Filaments ----
  const wp = positionWorld;

  // Upward-advected 3D coordinates (slightly slower higher up as thermal buoyancy decelerates)
  const yFlow = h.mul(height).sub(t.mul(riseSpeed));
  const p3 = vec3(
    positionLocal.x.mul(1.25),
    yFlow.mul(0.68),
    positionLocal.z.mul(1.25),
  ).mul(float(16.0 * noiseFreq)).add(vec3(fSeed.mul(6.7), fSeed.mul(2.9), fSeed.mul(5.1)));

  // Two-stage 3D curl-like domain warping: laminar near rim -> graceful sideways curls higher up!
  const curlGrow = mix(float(0.24), float(1.95), pow(h, 0.88));
  const macroSwirl = mx_noise_vec3(p3.mul(0.36).add(vec3(t.mul(0.06), t.mul(-0.18), t.mul(0.05))));
  const pStage1 = p3.add(macroSwirl.mul(curlGrow));
  // Secondary tighter vortex eddy curl in the upper plume
  const microSwirl = mx_noise_vec3(pStage1.mul(0.88).add(vec3(3.7, t.mul(-0.28), 7.2)));
  const pWarped = pStage1.add(microSwirl.mul(curlGrow.mul(0.46))).mul(vec3(1.22, 0.46, 1.22));

  // A) Primary sinuous gossamer ribbon spine snaking organically across the ribbon width!
  const spineShift = macroSwirl.x.mul(mix(float(0.22), float(0.78), h))
    .add(microSwirl.x.mul(0.28).mul(h));
  const spineDist = across.sub(spineShift);
  const spineWidth = mix(float(0.20), float(0.46), h);
  // Dual-edge folded ribbon profile (like viewing a curved translucent silk sheet!)
  const spineCore = exp(spineDist.div(spineWidth).pow(2.0).negate());
  const spineEdgeL = exp(spineDist.add(spineWidth.mul(0.55)).div(spineWidth.mul(0.32)).pow(2.0).negate());
  const spineEdgeR = exp(spineDist.sub(spineWidth.mul(0.55)).div(spineWidth.mul(0.32)).pow(2.0).negate());
  const silkRibbon = spineCore.mul(0.42).add(spineEdgeL.add(spineEdgeR).mul(0.58));

  // B) Sharp-yet-soft 3D folded curl-sheet ridges (1 - |noise| peaks cleanly along 3D zero-sheets!)
  const nMain = mx_noise_float(pWarped);
  const foldRidge = pow(clamp(float(1.0).sub(abs(nMain).mul(1.38)), 0.0, 1.0), float(ribbonTightness));

  // C) Secondary delicate fine curling wisps (breaks up any uniformity, creates airy filigree!)
  const pFine = pWarped.mul(2.1).add(vec3(2.4, t.mul(-0.24), 5.3));
  const nFine = mx_noise_float(pFine);
  const fineWisp = pow(clamp(float(1.0).sub(abs(nFine).mul(1.45)), 0.0, 1.0), float(ribbonTightness * 0.85));

  // Combine into airy, unmistakable curling silk wisps (leaving crystal-clear air gaps!)
  const wispSignal = isLowVeil
    ? foldRidge.mul(0.55).add(fineWisp.mul(0.35)).add(spineCore.mul(0.28))
    : silkRibbon.mul(foldRidge.mul(0.78).add(fineWisp.mul(0.42)).add(0.10))
      .add(foldRidge.mul(fineWisp).mul(0.45));

  // ---- 3. Smooth Volumetric Envelopes (ZERO hard boundaries, crisp cocoa surface!) ----
  const acrossFade = pow(clamp(float(1.0).sub(across.mul(across)), 0.0, 1.0), 1.8);

  // Start cleanly slightly above the hot chocolate surface so the marshmallows stay crisp & un-hazed!
  const botFade = isLowVeil
    ? smoothstep(0.01, 0.14, h)
    : smoothstep(0.035, 0.18, h);

  // Turbulent organic shredding at the top: wispy tips curl out & vanish completely before h = 1!
  const shredNoise = mx_noise_float(pStage1.mul(0.75).add(vec3(9.3, 1.8, 4.4))).mul(0.5).add(0.5);
  const topCutoff = mix(float(0.52), float(0.96), shredNoise);
  const topFade = smoothstep(topCutoff, float(0.18), h).mul(smoothstep(1.0, 0.78, h));

  // Grazing view-angle fade so curved ribbons NEVER show a sharp edge-on polygon slice!
  const V = normalize(cameraPosition.sub(wp));
  const ndv = abs(dot(normalize(normalWorld), V));
  const viewFade = pow(smoothstep(0.08, 0.58, ndv), 1.25);

  const density = clamp(wispSignal.mul(acrossFade).mul(botFade).mul(topFade).mul(viewFade), 0.0, 1.0);

  // ---- 4. Physically Motivated Dual Lighting: Backlit Window Mie Scatter + Warm Lamp Side-Key ----
  // Directional density gradient toward the warm 3000K lamp (+X, +Y, +Z) -> luminous warm fold crests!
  const nLampShift = mx_noise_float(pWarped.add(vec3(0.36, 0.14, 0.24)));
  const ridgeLamp = pow(clamp(float(1.0).sub(abs(nLampShift).mul(1.38)), 0.0, 1.0), float(ribbonTightness));
  const lampCrest = clamp(foldRidge.sub(ridgeLamp).mul(3.0).add(0.32), 0.0, 1.0)
    .mul(smoothstep(-0.65, 0.85, across));

  // World-space backlight from the bright frosty window & warm golden Christmas bokeh:
  // Glows when backlit against the bright glass, quietly fades to near-invisible against dark wood/plaster!
  const fXS = float(layout.xS);
  const fYR = float(layout.yR);
  const inWindowX = smoothstep(fXS.sub(0.015), fXS.add(0.065), wp.x);
  const inWindowY = smoothstep(fYR.sub(0.025), fYR.add(0.050), wp.y);
  const windowBacklight = inWindowX.mul(inWindowY);

  // Warm golden bokeh pockets behind lower-center pane vs cool icy blue moonlight higher up
  const bokehDist = length(vec2(wp.x.sub(-0.08).div(0.26), wp.y.sub(0.02).div(0.18)));
  const warmBokeh = exp(bokehDist.mul(bokehDist).negate());

  const lampColor = vec3(1.26, 0.93, 0.62);     // 3000K warm tungsten key rim
  const coolBacklit = vec3(0.78, 0.89, 1.06);   // cold winter moonlight forward scatter
  const warmBacklit = vec3(1.18, 0.96, 0.74);   // warm bokeh forward scatter
  const backlitColor = mix(coolBacklit, warmBacklit, clamp(warmBokeh.mul(0.86).add(0.14), 0.0, 1.0));

  const backlitStrength = mix(float(0.12), float(1.02), windowBacklight);
  const radiance = backlitColor.mul(backlitStrength.mul(0.80))
    .add(lampColor.mul(lampCrest.mul(0.72)));

  mat.colorNode = radiance;
  // Whisper-delicate, airy optical density — thin curling wisps, NEVER smoky!
  const visibility = mix(float(0.20), float(1.0), clamp(windowBacklight.add(lampCrest.mul(0.42)), 0.0, 1.0));
  mat.opacityNode = clamp(density.mul(float(densityScale)).mul(visibility), 0.0, 0.30);

  return mat;
}

/**
 * Layered volumetric curling steam plume anchored at the hot chocolate surface.
 * Desktop: 5 sculpted intertwining hero silk-ribbons + 1 whisper-soft low rim veil (6 total).
 * Mobile: 3 lightweight hero curling ribbons.
 */
export function createSteam({ layout, isMobile = false, baseCameraYaw = 0.78 } = {}) {
  const group = new THREE.Group();
  const uTime = uniform(0);
  const uPush = uniform(new THREE.Vector2(0, 0));

  const desktopLayers = [
    // Hero Ribbon 1: tall, graceful primary S-curling silk tendril rising highest (~26 cm)
    {
      widthBot: 0.046, widthTop: 0.155, height: 0.265, curveRadius: 0.072,
      twist: 0.95, baseLeanX: 0.028, baseLeanZ: 0.008, yaw: baseCameraYaw - 0.16,
      ox: -0.006, oz: 0.003, seed: 1.4, riseSpeed: 0.076, densityScale: 0.195,
      ribbonTightness: 3.35, noiseFreq: 1.05, swayAmp: 0.028, isLowVeil: false,
    },
    // Hero Ribbon 2: counter-twisting curling silk tendril weaving around Ribbon 1 (~24 cm)
    {
      widthBot: 0.044, widthTop: 0.148, height: 0.245, curveRadius: 0.068,
      twist: -1.02, baseLeanX: 0.006, baseLeanZ: -0.006, yaw: baseCameraYaw + 0.18,
      ox: 0.008, oz: -0.004, seed: 7.3, riseSpeed: 0.068, densityScale: 0.190,
      ribbonTightness: 3.45, noiseFreq: 1.12, swayAmp: 0.026, isLowVeil: false,
    },
    // Hero Ribbon 3: delicate slender curling wisp drifting softly toward the warm right bokeh (~22 cm)
    {
      widthBot: 0.036, widthTop: 0.128, height: 0.225, curveRadius: 0.056,
      twist: 1.18, baseLeanX: 0.038, baseLeanZ: 0.004, yaw: baseCameraYaw + 0.02,
      ox: 0.002, oz: 0.007, seed: 14.8, riseSpeed: 0.082, densityScale: 0.175,
      ribbonTightness: 3.70, noiseFreq: 1.24, swayAmp: 0.030, isLowVeil: false,
    },
    // Hero Ribbon 4: angled cross-depth ribbon for true 3D volumetric parallax from oblique view (~19 cm)
    {
      widthBot: 0.040, widthTop: 0.118, height: 0.195, curveRadius: 0.060,
      twist: -0.82, baseLeanX: -0.006, baseLeanZ: 0.009, yaw: baseCameraYaw - 0.44,
      ox: -0.008, oz: -0.006, seed: 21.6, riseSpeed: 0.062, densityScale: 0.155,
      ribbonTightness: 3.30, noiseFreq: 1.18, swayAmp: 0.022, isLowVeil: false,
    },
    // Hero Ribbon 5: delicate upper-mid swirling filigree curl (~17 cm)
    {
      widthBot: 0.038, widthTop: 0.105, height: 0.175, curveRadius: 0.054,
      twist: 0.78, baseLeanX: 0.018, baseLeanZ: -0.005, yaw: baseCameraYaw + 0.42,
      ox: 0.005, oz: 0.006, seed: 29.1, riseSpeed: 0.058, densityScale: 0.145,
      ribbonTightness: 3.45, noiseFreq: 1.22, swayAmp: 0.019, isLowVeil: false,
    },
    // Layer 6: whisper-soft warm rim wisp hugging the first ~9 cm right above the mug mouth
    {
      widthBot: 0.056, widthTop: 0.086, height: 0.095, curveRadius: 0.062,
      twist: 0.30, baseLeanX: 0.006, baseLeanZ: 0.002, yaw: baseCameraYaw,
      ox: 0.0, oz: 0.0, seed: 37.5, riseSpeed: 0.048, densityScale: 0.085,
      ribbonTightness: 2.8, noiseFreq: 1.10, swayAmp: 0.010, isLowVeil: true,
    },
  ];

  const layers = isMobile
    ? [desktopLayers[0], desktopLayers[1], desktopLayers[2]]
    : desktopLayers;

  const segsX = isMobile ? 8 : 12;
  const segsY = isMobile ? 24 : 38;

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
      layout,
      seed: cfg.seed,
      riseSpeed: cfg.riseSpeed,
      densityScale: isMobile ? cfg.densityScale * 1.25 : cfg.densityScale,
      ribbonTightness: cfg.ribbonTightness,
      noiseFreq: cfg.noiseFreq,
      height: cfg.height,
      swayAmp: cfg.swayAmp,
      isLowVeil: cfg.isLowVeil,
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
      pushCur.lerp(pushTarget, 1 - Math.exp(-dt * 2.8));
      pushTarget.multiplyScalar(Math.exp(-dt * 1.8));
      uPush.value.copy(pushCur);
    },
  };
}
