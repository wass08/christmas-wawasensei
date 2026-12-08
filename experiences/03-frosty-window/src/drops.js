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
    d.r = Math.min(0.0045, Math.cbrt(v));
    d.feed = Math.min(4.5e-8, d.feed + addFeed);
    d.age = Math.min(d.age, 2.0);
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
    d.r = Math.min(0.0044, rInit);
    d.vx = 0;
    d.vy = 0;
    d.running = false;
    // Individual surface-tension pinning threshold (~2.25..3.25 mm) so only well-pooled drops run,
    // while smaller drops stay beaded along stroke rims & breath patches!
    d.pinCrit = (0.00225 + rng() * 0.00100) * pinBias;
    d.feed = feedVol;
    d.wobSeed = rng() * 100.0;
    d.stretch = 1.0;
    d.trailDist = 0;
    d.nextSatDist = 0.011 + rng() * 0.014;
    d.age = 0;
    d.alpha = 0.01;
    return idx;
  }

  function spawnSatellite(x, y, r) {
    if (!inBounds(x, y)) return;
    if (findNearest(x, y, 0.0045) >= 0) return;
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
    const qSh = q.add(vec2(0.16, 0.22));
    const rSh = length(qSh).div(wob);
    const shadowOuter = smoothstep(1.24, 0.72, rSh).mul(float(1.0).sub(dropMask)).mul(0.34);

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
    // Clear liquid contrast boost: dark sky stays deep velvety blue-black while mini lights pop vividly!
    refrCol = pow(max(refrCol, vec3(0.0)), vec3(1.08)).mul(1.62);

    // ---- 2. Dark Refractive Rim (Total Internal Reflection at Steep Meniscus Edge) ----
    const rimDark = smoothstep(0.58, 0.95, rClamped);
    const innerTint = mix(vec3(0.96, 0.98, 1.02), vec3(0.10, 0.12, 0.16), rimDark.mul(0.90));
    let col = refrCol.mul(innerTint);

    // ---- 3. Internal Focused Caustic Crescent (Lower-Left Opposite Rim Glow) ----
    // Real water drops act as tiny ball lenses focusing room & street light onto their opposite lower lip!
    const oppDir = normalize(vec2(-0.68, -0.73));
    const oppAlign = smoothstep(-0.05, 0.88, dot(normalize(q.add(vec2(1e-4))), oppDir));
    const causticBand = smoothstep(0.42, 0.82, rClamped).mul(smoothstep(1.0, 0.85, rClamped)).mul(oppAlign);
    const causticCol = mix(vec3(0.90, 0.94, 1.0), vec3(1.0, 0.86, 0.66), 0.65);
    col = col.add(causticCol.mul(causticBand).mul(0.32).mul(u.room));

    // ---- 4. Razor-Bright Room-Lamp Specular Glint + Soft Dome Sheen + Moonlight Edge ----
    const ndh = max(dot(N, Hroom), 0.0);
    const specPin = pow(ndh, 210.0).mul(4.4);
    const specSoft = pow(ndh, 30.0).mul(0.24);
    const specMoon = pow(max(dot(N, Hout), 0.0), 90.0).mul(0.45);
    const fresnel = float(0.03).add(float(0.97).mul(pow(float(1.0).sub(clamp(dot(N, V), 0.0, 1.0)), 4.5)));

    col = col
      .add(vec3(1.0, 0.93, 0.82).mul(specPin.add(specSoft)).mul(u.room))
      .add(vec3(0.76, 0.88, 1.0).mul(specMoon))
      .add(vec3(0.14, 0.16, 0.22).mul(fresnel).mul(float(1.0).sub(rimDark.mul(0.5))));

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
    for (let i = 0; i < MAX_DROPS; i++) drops[i].active = false;
    mesh.count = 0;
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

    // ---- 1. Finger Stroke: water pools along stroke rims (lower edge favored by gravity) ----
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
        // Unit perpendicular pointing generally downward when possible
        let nx = -ty;
        let ny = tx;
        if (ny > 0) { nx = -nx; ny = -ny; }

        strokeAccum += segLen;
        const stepDist = isMobile ? 0.0155 : 0.0125;
        let guard = 0;
        while (strokeAccum >= stepDist && guard < 12) {
          strokeAccum -= stepDist;
          guard++;
          const frac = rng();
          const px = ax + dx * frac;
          const py = ay + dy * frac;

          // Stroke half-width in meters (~0.024 * regionH ≈ 0.0109 m)
          const rimR = 0.0092 + rng() * 0.0036;
          // 70% pool on the lower/outer rim (gravity), 30% bead on the upper rim
          const sideSign = rng() < 0.70 ? 1 : -1;
          const sx = px + nx * rimR * sideSign + (rng() - 0.5) * 0.0024;
          const sy = py + ny * rimR * sideSign + (rng() - 0.5) * 0.0024;

          // Selective natural drips: ~14% of lower-rim sites collect enough pooled water to swell & run
          // (producing ~4-6 graceful slender drips per heart instead of a crowded curtain of tracks!),
          // while the rest stay beautifully beaded along the stroke edges!
          const isHeavyCollector = sideSign > 0 && rng() < 0.14;
          const rInit = isHeavyCollector
            ? 0.00175 + rng() * 0.00080
            : 0.00075 + rng() * 0.00085;
          // Capillary feed volume draining slowly over 0.8-3.2 seconds so drips swell & release organically!
          const feedVol = isHeavyCollector
            ? (1.6e-8 + rng() * 2.4e-8)
            : (rng() < 0.30 ? 2.2e-9 : 0);
          spawnOrGrow(sx, sy, rInit, feedVol, 0.0105, isHeavyCollector ? 0.96 : 1.15);
        }
      }
    }

    // ---- 2. Breath Condensation: warm vapor melts frost & forms beaded + running drops ----
    if (breathActive && breathPos && breathAmt > 0.25) {
      breathAccum += dt * Math.min(1.6, breathAmt);
      const spawnInterval = isMobile ? 0.14 : 0.095;
      let guard = 0;
      while (breathAccum >= spawnInterval && guard < 4) {
        breathAccum -= spawnInterval;
        guard++;
        const ang = rng() * Math.PI * 2;
        const rad = Math.sqrt(rng()) * 0.048;
        // Slight downward bias inside breath patch where meltwater gathers
        const bx = breathPos.x * regionW + Math.cos(ang) * rad;
        const by = breathPos.y * regionH + Math.sin(ang) * rad - 0.007;
        const rInit = 0.00085 + rng() * 0.00085;
        const feedVol = rng() < 0.22 ? (1.1e-8 + rng() * 1.6e-8) : 0;
        spawnOrGrow(bx, by, rInit, feedVol, 0.0125, 1.02);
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

      // Capillary drainage from freshly wiped/breathed rim into beaded drops (contemplative 1-3s swell)
      if (d.feed > 1e-12) {
        const drain = Math.min(d.feed, d.feed * (1 - Math.exp(-dt * 0.72)) + 1.0e-9 * dt);
        d.feed -= drain;
        const v = d.r * d.r * d.r + drain;
        d.r = Math.min(0.0045, Math.cbrt(v));
      }

      if (!d.running) {
        // Check if accumulated water exceeds static contact-angle pinning threshold!
        if (d.r >= d.pinCrit) {
          d.running = true;
          d.vy = -0.007;
          released.push({ x: d.x / regionW, y: d.y / regionH, size: d.r / 0.004 });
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

        // Contemplative, realistic cold-glass gravity speed (~1.0-3.8 cm/s) with stick-slip hesitation
        const excess = Math.max(0, d.r - d.pinCrit * 0.60);
        let targetVy = -(0.011 + excess * 18.0);
        // Organic stick-slip hesitation along vertical travel
        const slip = 0.5 + 0.5 * Math.sin(d.y * 125.0 + d.wobSeed * 17.3)
          * Math.cos(d.y * 54.0 + d.wobSeed * 7.1);
        targetVy *= 0.28 + slip * 0.96;

        d.vy += (targetVy - d.vy) * (1 - Math.exp(-dt * 5.8));
        // Slightly wobbly meandering horizontal path as surface tension pulls around micro-defects
        const wob = Math.sin(d.y * 78.0 + d.wobSeed * 11.7) * 0.62
          + Math.sin(d.y * 175.0 + d.wobSeed * 29.3) * 0.38;
        d.vx = wob * Math.abs(d.vy) * 0.30;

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
        const targetStretch = 1.0 + Math.min(0.72, speed * 16.0);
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
            d.r = Math.min(0.0046, Math.cbrt(vTot));
            d.vy -= 0.005; // subtle momentum surge when swallowing a bead
            o.active = false;
          }
        }

        // Leave a slender, delicate crystal-clear wet trail segment for frost.js envK
        if (trailCount < MAX_TRAILS && stepDist > 1e-5) {
          const base = trailCount * 4;
          trailSegs[base] = prevX / regionW;
          trailSegs[base + 1] = prevY / regionH;
          trailSegs[base + 2] = d.x / regionW;
          trailSegs[base + 3] = d.y / regionH;
          // Slender delicate track (~0.72x drop radius so the glossy drop head stands out cleanly!)
          trailMetas[base] = (d.r * 0.72) / regionH;
          trailMetas[base + 1] = 1.0;
          trailMetas[base + 2] = 0;
          trailMetas[base + 3] = 0;
          trailCount++;
        }

        // Gradually lose volume to the wet trail so medium drops naturally slow & re-bead partway down!
        const lossV = stepDist * 4.2e-8;
        const newV = Math.max(0, d.r * d.r * d.r - lossV);
        d.r = Math.cbrt(newV);

        d.trailDist += stepDist;
        if (d.trailDist >= d.nextSatDist && d.r > 0.0015) {
          d.trailDist = 0;
          d.nextSatDist = 0.015 + rng() * 0.024;
          const satR = 0.00062 + rng() * 0.00052;
          spawnSatellite(prevX + (rng() - 0.5) * 0.0010, prevY + d.r * 1.35, satR);
        }

        // Re-pin cleanly as a glistening perched bead when volume depletes below dynamic pinning!
        if (d.r < d.pinCrit * 0.70) {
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
      if (!d.active || d.r < 0.00045 || d.alpha <= 0.005) continue;
      const k = activeCount * 4;
      rectArr[k] = layout.rx0 + d.x;
      rectArr[k + 1] = layout.ry0 + d.y;
      rectArr[k + 2] = d.r;
      rectArr[k + 3] = d.stretch;

      metaArr[k] = d.wobSeed;
      metaArr[k + 1] = Math.min(1, Math.abs(d.vy) * 14.0);
      metaArr[k + 2] = d.alpha;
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
    trailSegs,
    trailMetas,
    getDrops: () => drops,
  };
}
