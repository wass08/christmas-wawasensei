// Deterministic water droplet simulation & photorealistic optical water-lens renderer (WebGPU TSL):
//   - Water collects along finger-stroke edges (with gravity bias on lower rims) & breath-melted zones
//   - Drops nucleate, grow via capillary drainage & coalescence; small drops stay beaded & pinned
//   - Drops exceeding their surface-tension pinning threshold break loose and run down the glass
//     under gravity with a wobbly stick-slip path, coalescing with beads in their way, pinching off
//     tiny satellite beads, and feeding trail segments back to frost.js to carve crystal-clear tracks
//   - 100% deterministic: seeded PRNG (no Math.random(), no wall-clock calls), stepped strictly by dt
//   - Photorealistic optical drop rendering: convex water-lens inverted sharper mini-image of the
//     street lights behind, dark total-internal-reflection rim, subtle contact shadow, razor-bright
//     warm room-lamp specular glint, and luminous lower internal caustic crescent.
import * as THREE from 'three/webgpu';
import {
  Fn, uv, screenUV, texture, vec2, vec3, vec4, float, smoothstep, mix, clamp, length, dot,
  max, min, pow, abs, sin, cos, sqrt, atan, normalize, instancedBufferAttribute,
  cameraProjectionMatrix, cameraViewMatrix, positionGeometry, cameraPosition, varying,
} from 'three/tsl';

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createDrops({
  layout,
  regionW,
  regionH,
  streetTex,
  baseTex,
  u,
  isMobile = false,
  seed = 41,
}) {
  const MAX_DROPS = isMobile ? 110 : 200;
  const MAX_TRAILS = isMobile ? 16 : 32;

  const barMinX = layout.xB - layout.barHalf - layout.rx0;
  const barMaxX = layout.xB + layout.barHalf - layout.rx0;

  let rng = makeRng(seed);
  let simTime = 0;
  let strokeAccum = 0;
  let breathAccum = 0;
  let globalFade = 1.0;
  let strokeHalfWidthM = 0.0080;

  // Pre-allocated pool of water droplets (zero per-frame GC churn!)
  const drops = Array.from({ length: MAX_DROPS }, () => ({
    active: false,
    x: 0,       // meters from rx0 (0..regionW)
    y: 0,       // meters from ry0 (0..regionH)
    r: 0,       // physical radius in meters (0.00055..0.0046)
    vx: 0,
    vy: 0,
    running: false,
    pinCrit: 0.0024,
    feed: 0,    // pooled meniscus water draining slowly into this drop (volume-equivalent r^3)
    wobSeed: 0,
    stretch: 1,
    trailDist: 0,
    nextSatDist: 0.015,
    age: 0,
    alpha: 1,
  }));

  // GPU instance buffers:
  // iRect: (worldX, worldY, radiusM, stretch)
  // iMeta: (seed, speedNorm, alpha, 0)
  const rectArr = new Float32Array(MAX_DROPS * 4);
  const metaArr = new Float32Array(MAX_DROPS * 4);
  const rectAttr = new THREE.InstancedBufferAttribute(rectArr, 4);
  const metaAttr = new THREE.InstancedBufferAttribute(metaArr, 4);

  // Trail segments uploaded to frost.js envK each frame when drops are moving
  const trailSegs = new Float32Array(MAX_TRAILS * 4);  // ax, ay, bx, by (pane UV)
  const trailMetas = new Float32Array(MAX_TRAILS * 4); // radiusUV, strength, 0, 0

  function inBounds(x, y) {
    if (x < 0.008 || x > regionW - 0.008 || y < 0.005 || y > regionH - 0.008) return false;
    if (x > barMinX - 0.004 && x < barMaxX + 0.004) return false;
    return true;
  }

  function findSlot() {
    let oldestIdx = -1;
    let oldestScore = -1;
    for (let i = 0; i < MAX_DROPS; i++) {
      if (!drops[i].active) return i;
      // If pool is full, prefer replacing tiny old stationary beads rather than active runners
      if (!drops[i].running) {
        const score = drops[i].age / Math.max(0.0005, drops[i].r);
        if (score > oldestScore) {
          oldestScore = score;
          oldestIdx = i;
        }
      }
    }
    return oldestIdx;
  }

  function findNearest(x, y, maxDist) {
    let best = -1;
    let bestD2 = maxDist * maxDist;
    for (let i = 0; i < MAX_DROPS; i++) {
      const d = drops[i];
      if (!d.active) continue;
      const dx = d.x - x;
      const dy = d.y - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = i;
      }
    }
    return best;
  }

  function addVolume(d, addR, addFeed = 0) {
    const v = d.r * d.r * d.r + addR * addR * addR;
    d.r = Math.min(0.0030, Math.cbrt(v));
    d.feed = Math.min(2.2e-8, d.feed + addFeed);
    d.age = Math.min(d.age, 2.0);
  }

  function hasNearbyHeavy(x, y, minDist) {
    const d2Max = minDist * minDist;
    for (let i = 0; i < MAX_DROPS; i++) {
      const d = drops[i];
      if (!d.active) continue;
      if (!d.running && d.feed < 3.0e-9 && d.r < d.pinCrit * 0.85) continue;
      const dx = d.x - x;
      const dy = d.y - y;
      if (dx * dx + dy * dy < d2Max) return true;
    }
    return false;
  }

  function countActiveOrPendingRunners() {
    let n = 0;
    for (let i = 0; i < MAX_DROPS; i++) {
      const d = drops[i];
      if (!d.active) continue;
      if (d.running || d.feed >= 3.0e-9) n++;
    }
    return n;
  }

  function spawnOrGrow(x, y, rInit, feedVol, mergeDist, pinBias = 1.0) {
    if (!inBounds(x, y)) return -1;
    const near = findNearest(x, y, mergeDist);
    if (near >= 0) {
      const d = drops[near];
      const wOld = d.r * d.r * d.r;
      const wNew = rInit * rInit * rInit;
      const tot = wOld + wNew;
      if (!d.running) {
        d.x = (d.x * wOld + x * wNew) / tot;
        d.y = (d.y * wOld + y * wNew) / tot;
      }
      addVolume(d, rInit, feedVol);
      return near;
    }

    const idx = findSlot();
    if (idx < 0) return -1;
    const d = drops[idx];
    d.active = true;
    d.x = x;
    d.y = y;
    d.r = Math.min(0.0029, rInit);
    d.vx = 0;
    d.vy = 0;
    d.running = false;
    // Realistic small drop head pinning threshold (~1.85..2.45 mm radius)
    d.pinCrit = (0.00185 + rng() * 0.00060) * pinBias;
    d.feed = feedVol;
    d.wobSeed = rng() * 100.0;
    d.stretch = 1.0;
    d.trailDist = 0;
    d.nextSatDist = 0.008 + rng() * 0.011;
    d.age = 0;
    d.alpha = 0.01;
    return idx;
  }

  function spawnSatellite(x, y, r) {
    if (!inBounds(x, y)) return;
    if (findNearest(x, y, 0.0038) >= 0) return;
    const idx = findSlot();
    if (idx < 0) return;
    const d = drops[idx];
    d.active = true;
    d.x = x;
    d.y = y;
    d.r = r;
    d.vx = 0;
    d.vy = 0;
    d.running = false;
    d.pinCrit = 0.0024 + rng() * 0.0008;
    d.feed = 0;
    d.wobSeed = rng() * 100.0;
    d.stretch = 1.0;
    d.trailDist = 0;
    d.nextSatDist = 0.02;
    d.age = 0;
    d.alpha = 0.92;
  }

  // ---- Photorealistic Optical Water Droplet Shader (Instanced Quads on z = 0.00045) ----
  const iRect = instancedBufferAttribute(rectAttr);
  const iMeta = instancedBufferAttribute(metaAttr);

  const vLocal = varying(vec2(0), 'vDropLocal');
  const vWorld = varying(vec3(0), 'vDropWorld');
  const vRadius = varying(float(0.002), 'vDropRadius');
  const vStretch = varying(float(1.0), 'vDropStretch');
  const vSeed = varying(float(0.0), 'vDropSeed');
  const vAlpha = varying(float(1.0), 'vDropAlpha');

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  mat.vertexNode = Fn(() => {
    const rM = iRect.z;
    const stretch = iRect.w;
    // Extra quad padding for soft contact shadow & crisp sub-pixel AA
    const padX = float(1.65);
    const padY = float(1.85);
    const loc = positionGeometry.xy.mul(2.0).mul(vec2(padX, padY));
    const wp = vec3(
      iRect.x.add(loc.x.mul(rM)),
      iRect.y.add(loc.y.mul(rM).mul(stretch)),
      float(0.00045),
    );
    vLocal.assign(loc);
    vWorld.assign(wp);
    vRadius.assign(rM);
    vStretch.assign(stretch);
    vSeed.assign(iMeta.x);
    vAlpha.assign(iMeta.z);
    return cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(wp, 1.0));
  })();

  mat.fragmentNode = Fn(() => {
    // Organic gravity-slumped teardrop shape:
    // Bottom half stays plump and rounded; upper tail tapers slightly when drop is stretched/running!
    const qRaw = vLocal;
    const isUpper = smoothstep(-0.15, 0.85, qRaw.y);
    const taper = mix(float(1.0), float(1.0).add(vStretch.sub(1.0).mul(0.85)), isUpper);
    // Gravity settles drop center slightly downward inside its footprint
    const q = vec2(qRaw.x.mul(taper), qRaw.y.add(0.08));
    const ang = atan(q.y, q.x);
    const wob = float(1.0)
      .add(sin(ang.mul(3.0).add(vSeed.mul(13.1))).mul(0.042))
      .add(cos(ang.mul(5.0).sub(vSeed.mul(21.7))).mul(0.022));
    const r = length(q).div(wob);

    // Crisp anti-aliased water boundary
    const edgeAA = float(0.08);
    const dropMask = smoothstep(float(1.0).add(edgeAA), float(1.0).sub(edgeAA), r);

    // Subtle directional contact shadow cast downward-left (opposite upper-right room lamp!)
    const qSh = q.add(vec2(0.14, 0.20));
    const rSh = length(qSh).div(wob);
    const shadowOuter = smoothstep(1.18, 0.72, rSh).mul(float(1.0).sub(dropMask)).mul(0.20);

    // 3D hemispherical / gravity-slumped water dome normal
    const rClamped = min(r, 0.99);
    const nz = sqrt(max(float(0.04), float(1.0).sub(rClamped.mul(rClamped))));
    // Gravity makes the lower meniscus bulge steeper than the upper meniscus!
    const slopeX = q.x.mul(1.12);
    const slopeY = q.y.mul(1.12).sub(float(0.16).mul(float(1.0).sub(rClamped.mul(0.45))));
    const N = normalize(vec3(slopeX, slopeY, nz.mul(0.68)));

    const wp = vWorld;
    const V = normalize(cameraPosition.sub(wp));
    const Lroom = normalize(vec3(0.75, 0.48, 1.08).sub(wp));
    const Hroom = normalize(Lroom.add(V));
    const Lout = normalize(vec3(-0.22, 0.35, -0.92));
    const Hout = normalize(Lout.negate().add(V));

    // ---- 1. Convex Water-Lens Refraction: Inverted, Sharper Mini-Image of Street Behind ----
    // Spherical water dome (IOR 1.333) inverts rays top<->bottom and left<->right and compresses a wide
    // cone of the background into the drop, turning blurry street bokeh into crisp inverted mini-lights!
    // In WebGPU TSL screenUV, x increases left->right and y increases top->bottom:
    //   +q.x (right of drop) samples LEFT (-x); +q.y (top of drop) samples BELOW (+y)!
    const lensPower = mix(float(0.052), float(0.095), smoothstep(0.0008, 0.0038, vRadius));
    const lensCurve = float(1.0).add(rClamped.mul(rClamped).mul(0.42));
    const refrVec = vec2(
      N.x.negate().mul(lensPower).div(u.aspect),
      N.y.mul(lensPower),
    ).mul(lensCurve);

    const uvG = clamp(screenUV.add(refrVec), vec2(0.002), vec2(0.998));
    let streetRefr;
    if (isMobile) {
      streetRefr = texture(streetTex, uvG).rgb;
    } else {
      const uvR = clamp(screenUV.add(refrVec.mul(1.045)), vec2(0.002), vec2(0.998));
      const uvB = clamp(screenUV.add(refrVec.mul(0.955)), vec2(0.002), vec2(0.998));
      streetRefr = vec3(
        texture(streetTex, uvR).r,
        texture(streetTex, uvG).g,
        texture(streetTex, uvB).b,
      );
    }

    // Blend in sharp un-blurred base street buffer (windows/sky/buildings) for extra crisp miniature detail!
    const sharpRefr = baseTex ? texture(baseTex, uvG).rgb : streetRefr;
    let refrCol = mix(streetRefr, sharpRefr.mul(1.45), 0.24);
    // Clear liquid contrast boost: refracted inverted mini-lights pop brightly like crystal beads!
    refrCol = pow(max(refrCol, vec3(0.0)), vec3(1.02)).mul(2.15).add(vec3(0.022, 0.030, 0.048));

    // ---- 2. Delicate Refractive Rim (Total Internal Reflection at Steep Meniscus Edge) ----
    const rimDark = smoothstep(0.62, 0.96, rClamped);
    const innerTint = mix(vec3(0.98, 1.0, 1.03), vec3(0.22, 0.27, 0.36), rimDark.mul(0.78));
    let col = refrCol.mul(innerTint);

    // ---- 3. Internal Focused Caustic Crescent (Lower-Left Opposite Rim Glow) ----
    // Real water drops act as tiny ball lenses focusing room & street light onto their opposite lower lip!
    const oppDir = normalize(vec2(-0.68, -0.73));
    const oppAlign = smoothstep(-0.05, 0.88, dot(normalize(q.add(vec2(1e-4))), oppDir));
    const causticBand = smoothstep(0.42, 0.82, rClamped).mul(smoothstep(1.0, 0.85, rClamped)).mul(oppAlign);
    const causticCol = mix(vec3(0.90, 0.94, 1.0), vec3(1.0, 0.88, 0.70), 0.65);
    col = col.add(causticCol.mul(causticBand).mul(0.48).mul(u.room));

    // ---- 4. Razor-Bright Room-Lamp Specular Glint + Soft Dome Sheen + Moonlight Edge ----
    const ndh = max(dot(N, Hroom), 0.0);
    const specPin = pow(ndh, 190.0).mul(5.2);
    const specSoft = pow(ndh, 28.0).mul(0.28);
    const specMoon = pow(max(dot(N, Hout), 0.0), 80.0).mul(0.55);
    const fresnel = float(0.04).add(float(0.96).mul(pow(float(1.0).sub(clamp(dot(N, V), 0.0, 1.0)), 4.2)));

    col = col
      .add(vec3(1.0, 0.94, 0.84).mul(specPin.add(specSoft)).mul(u.room))
      .add(vec3(0.78, 0.90, 1.0).mul(specMoon))
      .add(vec3(0.20, 0.24, 0.34).mul(fresnel).mul(float(1.0).sub(rimDark.mul(0.4))));

    // Premultiply-friendly composite of drop body + soft exterior contact shadow
    const totalAlpha = clamp(dropMask.add(shadowOuter), 0.0, 1.0).mul(vAlpha);
    const finalRGB = mix(vec3(0.01, 0.012, 0.018), col, dropMask.div(max(dropMask.add(shadowOuter), 0.001)));

    return vec4(finalRGB, totalAlpha);
  })();

  const geo = new THREE.PlaneGeometry(1, 1);
  const mesh = new THREE.InstancedMesh(geo, mat, MAX_DROPS);
  mesh.count = 0;
  mesh.renderOrder = 3;
  mesh.frustumCulled = false;

  function reset(newSeed = seed) {
    rng = makeRng(newSeed);
    simTime = 0;
    strokeAccum = 0;
    breathAccum = 0;
    globalFade = 1.0;
    for (let i = 0; i < MAX_DROPS; i++) drops[i].active = false;
    mesh.count = 0;
  }

  function setGlobalFade(f) {
    globalFade = Math.max(0, Math.min(1, f));
    if (globalFade <= 0.002) {
      for (let i = 0; i < MAX_DROPS; i++) drops[i].active = false;
      mesh.count = 0;
    }
  }

  function setWipeRadius(rMeters) {
    strokeHalfWidthM = Math.max(0.003, rMeters);
  }

  function update({
    dt,
    breathActive = false,
    breathPos = null,
    breathAmt = 0,
    wipeOn = false,
    wipeA = null,
    wipeB = null,
  }) {
    if (dt <= 0) return { activeCount: mesh.count, movingCount: 0, trailCount: 0, released: [] };
    simTime += dt;

    const released = [];

    // ---- 1. Finger Stroke: water pools along lower stroke rims; only 2-5 sparse drops break loose! ----
    if (wipeOn && wipeA && wipeB) {
      const ax = wipeA.x * regionW;
      const ay = wipeA.y * regionH;
      const bx = wipeB.x * regionW;
      const by = wipeB.y * regionH;
      const dx = bx - ax;
      const dy = by - ay;
      const segLen = Math.hypot(dx, dy);

      if (segLen > 1e-4) {
        const tx = dx / segLen;
        const ty = dy / segLen;
        // Unit perpendicular pointing downward whenever possible
        let nx = -ty;
        let ny = tx;
        if (ny > 0) { nx = -nx; ny = -ny; }

        // How strongly this rim faces downward (1.0 on flat bottom slopes, 0.0 on vertical walls)
        const downwardFacing = Math.max(0, -ny);
        // Prefer pooling on the lower parts of strokes (where gravity drains melted frost water)
        const lowPaneBias = Math.max(0, Math.min(1, (0.58 - (ay / regionH)) / 0.34));

        strokeAccum += segLen;
        const stepDist = isMobile ? 0.0175 : 0.0145;
        let guard = 0;
        while (strokeAccum >= stepDist && guard < 10) {
          strokeAccum -= stepDist;
          guard++;
          const frac = rng();
          const px = ax + dx * frac;
          const py = ay + dy * frac;

          // Stroke half-width in meters (tracks active wipeR so handwriting & broad strokes both align)
          const rimR = strokeHalfWidthM * (0.92 + rng() * 0.24);
          // 75% bead on the lower rim, 25% tiny sessile beads on upper rim
          const sideSign = rng() < 0.75 ? 1 : -1;
          const sx = px + nx * rimR * sideSign + (rng() - 0.5) * 0.0016;
          const sy = py + ny * rimR * sideSign + (rng() - 0.5) * 0.0016;

          // Only ~2-4 delicate drips per heart/word: concentrated strictly on lower/bottom curves
          // where meltwater drains & pools under gravity (never starting from top lobes/arches!).
          const yNorm = py / regionH;
          const isLowerRim = sideSign > 0 && downwardFacing > 0.30 && yNorm < 0.51;
          const lowWeight = Math.max(0.15, Math.min(1.0, (0.52 - yNorm) / 0.24));
          const poolChance = isLowerRim
            ? (0.18 + 0.38 * downwardFacing * lowWeight)
            : 0;
          const canPool = poolChance > 0
            && countActiveOrPendingRunners() < 4
            && !hasNearbyHeavy(sx, sy, 0.028);
          const isHeavyCollector = canPool && rng() < poolChance;

          const rInit = isHeavyCollector
            ? 0.00175 + rng() * 0.00045
            : 0.00055 + rng() * 0.00055;
          // Varied feed volumes so most drips stop partway down (4-12 cm) with their lens head visible,
          // while at most 1 heavier drip reaches farther down toward the sill!
          const feedVol = isHeavyCollector
            ? (4.2e-9 + rng() * 9.8e-9)
            : 0;
          spawnOrGrow(sx, sy, rInit, feedVol, 0.0085, isHeavyCollector ? (0.94 + rng() * 0.14) : 1.55);
        }
      }
    }

    // ---- 2. Breath Condensation: warm vapor forms fine sessile micro-beads inside the misty patch ----
    if (breathActive && breathPos && breathAmt > 0.25) {
      breathAccum += dt * Math.min(1.6, breathAmt);
      const spawnInterval = isMobile ? 0.20 : 0.14;
      let guard = 0;
      while (breathAccum >= spawnInterval && guard < 3) {
        breathAccum -= spawnInterval;
        guard++;
        const ang = rng() * Math.PI * 2;
        const rad = Math.sqrt(rng()) * 0.044;
        const bx = breathPos.x * regionW + Math.cos(ang) * rad;
        const by = breathPos.y * regionH + Math.sin(ang) * rad - 0.005;
        const rInit = 0.00048 + rng() * 0.00048;
        // Breath micro-beads stay delicate & perched on the fogged glass (only finger strokes trigger main runs)
        spawnOrGrow(bx, by, rInit, 0, 0.011, 1.55);
      }
    }

    // ---- 3. Step Drop Physics: Growth, Pinning Release, Wobbly Gravity Run, Coalescence, Trails ----
    let trailCount = 0;
    let movingCount = 0;

    for (let i = 0; i < MAX_DROPS; i++) {
      const d = drops[i];
      if (!d.active) continue;

      d.age += dt;
      d.alpha = Math.min(1.0, d.alpha + dt * 5.0);

      // Capillary drainage from freshly wiped rim into pooled drops (natural 0.8-2.4s swell)
      if (d.feed > 1e-12) {
        const drain = Math.min(d.feed, d.feed * (1 - Math.exp(-dt * 1.25)) + 8.0e-10 * dt);
        d.feed -= drain;
        const v = d.r * d.r * d.r + drain;
        d.r = Math.min(0.0030, Math.cbrt(v));
      }

      if (!d.running) {
        // Check if accumulated water exceeds static contact-angle pinning threshold!
        if (d.r >= d.pinCrit) {
          d.running = true;
          d.vy = -0.0045;
          released.push({ x: d.x / regionW, y: d.y / regionH, size: Math.min(1, d.r / 0.0026) });
        } else {
          // Relax stretch back to round sessile bead
          d.stretch += (1.0 - d.stretch) * (1 - Math.exp(-dt * 8.0));
          // Gentle fade out only after sitting untouched for a very long time (55-70s)
          if (d.age > 55.0) {
            d.alpha = Math.max(0, 1.0 - (d.age - 55.0) / 14.0);
            if (d.alpha <= 0.005) d.active = false;
          }
        }
      }

      if (d.running) {
        movingCount++;
        const prevX = d.x;
        const prevY = d.y;

        // Contemplative, realistic cold-glass gravity speed (~1.0-3.4 cm/s) with stick-slip hesitation
        const excess = Math.max(0, d.r - d.pinCrit * 0.68);
        let targetVy = -(0.011 + excess * 18.0);
        // Organic stick-slip hesitation & speed surges along vertical travel
        const slip = 0.5 + 0.5 * Math.sin(d.y * 145.0 + d.wobSeed * 17.3)
          * Math.cos(d.y * 62.0 + d.wobSeed * 7.1);
        targetVy *= 0.25 + slip * 1.05;

        d.vy += (targetVy - d.vy) * (1 - Math.exp(-dt * 5.8));
        // Slightly wobbly meandering horizontal path as surface tension pulls around micro-defects
        const wob = Math.sin(d.y * 92.0 + d.wobSeed * 11.7) * 0.62
          + Math.sin(d.y * 195.0 + d.wobSeed * 29.3) * 0.38;
        d.vx = wob * Math.abs(d.vy) * 0.38;

        d.x += d.vx * dt;
        d.y += d.vy * dt;

        // Keep clear of the vertical muntin bar
        if (d.x > barMinX - 0.004 && d.x < barMaxX + 0.004) {
          d.x = prevX;
          d.vx = 0;
        }
        d.x = Math.max(0.006, Math.min(regionW - 0.006, d.x));

        const stepDist = Math.hypot(d.x - prevX, d.y - prevY);
        const speed = Math.abs(d.vy);
        const targetStretch = 1.0 + Math.min(0.65, speed * 18.0);
        d.stretch += (targetStretch - d.stretch) * (1 - Math.exp(-dt * 8.0));

        // Coalesce with any smaller/nearby beads swept up along its path -> realistic surge!
        for (let j = 0; j < MAX_DROPS; j++) {
          if (j === i) continue;
          const o = drops[j];
          if (!o.active) continue;
          const reach = (d.r + o.r) * 1.25;
          const dx = o.x - d.x;
          const dy = o.y - d.y;
          if (dx * dx + dy * dy < reach * reach) {
            const vTot = d.r * d.r * d.r + o.r * o.r * o.r;
            d.r = Math.min(0.0028, Math.cbrt(vTot));
            d.vy -= 0.004; // subtle momentum surge when swallowing a bead
            o.active = false;
          }
        }

        // Leave a narrow, delicate clear wet hairline trail (~1.4-2.2 mm wide) for frost.js envK
        if (trailCount < MAX_TRAILS && stepDist > 1e-5) {
          const base = trailCount * 4;
          trailSegs[base] = prevX / regionW;
          trailSegs[base + 1] = prevY / regionH;
          trailSegs[base + 2] = d.x / regionW;
          trailSegs[base + 3] = d.y / regionH;
          // Slender track (~0.36x drop radius) so the convex jewel drop head visibly leads a hairline track!
          trailMetas[base] = Math.max(0.00055, d.r * 0.36) / regionH;
          trailMetas[base + 1] = 1.0;
          trailMetas[base + 2] = 0;
          trailMetas[base + 3] = 0;
          trailCount++;
        }

        // Lose volume to the wet trail & tiny satellite beads so most drips naturally slow & stop partway!
        const dropDrag = 1.35e-7 + 0.95e-7 * (0.5 + 0.5 * Math.sin(d.wobSeed * 4.3));
        const lossV = stepDist * dropDrag;
        const newV = Math.max(0, d.r * d.r * d.r - lossV);
        d.r = Math.cbrt(newV);

        d.trailDist += stepDist;
        if (d.trailDist >= d.nextSatDist && d.r > 0.0014) {
          d.trailDist = 0;
          d.nextSatDist = 0.0085 + rng() * 0.012;
          const satR = 0.00058 + rng() * 0.00044;
          spawnSatellite(prevX + (rng() - 0.5) * 0.0006, prevY + d.r * 1.45, satR);
        }

        // Re-pin cleanly as a glistening perched lens bead partway down the glass!
        if (d.r < d.pinCrit * 0.85) {
          d.running = false;
          d.vx = 0;
          d.vy = 0;
          d.age = 0;
        }

        // Drain off cleanly at the bottom wooden putty fillet
        if (d.y < 0.005) {
          d.alpha = Math.max(0, d.y / 0.005);
          if (d.y <= 0.001) d.active = false;
        }
      }
    }

    // ---- 4. Pack Active Drops into GPU Instance Buffers ----
    let activeCount = 0;
    for (let i = 0; i < MAX_DROPS; i++) {
      const d = drops[i];
      const effAlpha = d.alpha * globalFade;
      if (!d.active || d.r < 0.00045 || effAlpha <= 0.005) continue;
      const k = activeCount * 4;
      rectArr[k] = layout.rx0 + d.x;
      rectArr[k + 1] = layout.ry0 + d.y;
      rectArr[k + 2] = d.r;
      rectArr[k + 3] = d.stretch;

      metaArr[k] = d.wobSeed;
      metaArr[k + 1] = Math.min(1, Math.abs(d.vy) * 14.0);
      metaArr[k + 2] = effAlpha;
      metaArr[k + 3] = 0;
      activeCount++;
    }

    mesh.count = activeCount;
    if (activeCount > 0) {
      rectAttr.needsUpdate = true;
      metaAttr.needsUpdate = true;
    }

    return { activeCount, movingCount, trailCount, trailSegs, trailMetas, released };
  }

  return {
    mesh,
    reset,
    update,
    setGlobalFade,
    setWipeRadius,
    trailSegs,
    trailMetas,
    getDrops: () => drops,
  };
}
