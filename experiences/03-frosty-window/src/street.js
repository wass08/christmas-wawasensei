// Photographic winter night Christmas street behind the window pane (50mm f/1.4 aesthetic).
// Every mesh writes linear HDR color in RGB and encoded linear view depth in Alpha (`encodeDepth`),
// feeding both the physically-based cat's-eye bokeh gather AND soft foreground sprite occlusion.
import * as THREE from 'three/webgpu';
import {
  uniform, vec2, vec3, vec4, float, uv, positionWorld, positionView, length, smoothstep,
  mix, exp, max, abs, floor, dot, hash, sin,
} from 'three/tsl';
import { encodeDepth } from './bokeh.js';

export const GROUND_Y = -2.4;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeStreetMat(rgbNode, { depthWrite = true } = {}) {
  const m = new THREE.MeshBasicNodeMaterial({ depthWrite });
  const viewZ = positionView.z.negate();
  m.fragmentNode = vec4(rgbNode, encodeDepth(viewZ));
  return m;
}

// Warm vintage streetlamp lanterns: [x, y, z, intensity]
const LAMPS = [
  [-5.2, 0.90, -5.4, 1.45],
  [0.95, 1.18, -9.0, 1.25],
  [-11.0, 1.28, -14.5, 1.05],
  [-7.2, 1.15, -22.5, 0.85],
];

// Deep, physically rich linear spectral chromaticities (rich amber/gold/ruby/emerald at medium exposure;
// roll smoothly toward glowing incandescent cream-white at high HDR energy / additive overlaps!)
const WARM_BULBS = [
  [1.0, 0.38, 0.05], // deep 2300K warm amber-gold
  [1.0, 0.50, 0.11], // classic 2600K incandescent fairy light
  [1.0, 0.62, 0.21], // 2900K cozy warm white
  [1.0, 0.31, 0.03], // rich candle honey-amber
];
const JEWEL_BULBS = [
  [1.0, 0.025, 0.012], // deep festive ruby crimson
  [1.0, 0.032, 0.016], // warm ruby red (weighted 2x for classic Christmas warmth)
  [0.024, 0.80, 0.16], // rich pine emerald green
  [1.0, 0.36, 0.03],   // glowing tangerine amber
  [0.12, 0.42, 1.0],   // luminous cobalt-sapphire accent
];

export function createStreet({ seed = 23 } = {}) {
  const r = rng(seed);
  const base = new THREE.Scene();
  const lights = [];

  // Slow-drifting distant car ruby tail lights & far headlights
  const dynamicLights = [
    { p: [-12.0, GROUND_Y + 0.72, -14.2], c: [1.0, 0.016, 0.008], i: 2.2, r: 0.055, tw: -1 },
    { p: [-10.7, GROUND_Y + 0.72, -14.2], c: [1.0, 0.016, 0.008], i: 2.2, r: 0.055, tw: -1 },
    { p: [-18.0, GROUND_Y + 0.68, -24.0], c: [1.0, 0.66, 0.28], i: 1.9, r: 0.065, tw: -1 },
    { p: [-16.6, GROUND_Y + 0.68, -24.0], c: [1.0, 0.66, 0.28], i: 1.9, r: 0.065, tw: -1 },
  ];

  const uT = uniform(0);
  const lampU = LAMPS.map((l) => uniform(new THREE.Vector4(...l)));

  const pickWarm = () => WARM_BULBS[Math.floor(r() * WARM_BULBS.length)];
  const pickJewel = () => JEWEL_BULBS[Math.floor(r() * JEWEL_BULBS.length)];
  // Realistic log-normal bulb intensity variation: deep dim recessed bulbs + blazing luminous hero bulbs!
  const bulbEnergy = (baseI) => baseI * (0.26 + Math.pow(r(), 1.80) * 2.75);

  // Analytic night lighting: deep dark velvet midnight shadows + localized warm tungsten pools
  const lit = (albedo, n, extra = vec3(0)) => {
    let acc = vec3(0.0010, 0.0020, 0.0058).mul(albedo);
    for (const L of lampU) {
      const d = L.xyz.sub(positionWorld);
      const dist2 = dot(d, d);
      const ndl = max(dot(n, d.div(dist2.sqrt())), 0.0).mul(0.85).add(0.15);
      acc = acc.add(vec3(1.0, 0.42, 0.11).mul(L.w).mul(ndl).mul(albedo).mul(float(2.4).div(dist2.add(2.2))));
    }
    return acc.add(extra);
  };

  // ---- 1. Deep Velvet Midnight Sky (rich dark navy-black so bokeh glows dramatically!) ----
  {
    const y = uv().y;
    const x = uv().x;
    const skyBase = mix(vec3(0.0035, 0.0040, 0.0095), vec3(0.0003, 0.0008, 0.0032), smoothstep(0.06, 0.50, y));
    const townGlow = vec3(0.0095, 0.0042, 0.0014)
      .mul(exp(max(y.sub(0.14), 0.0).mul(-14.0)))
      .mul(float(0.65).add(sin(x.mul(6.5).add(0.8)).mul(0.35)));
    const sky = new THREE.Mesh(
      new THREE.PlaneGeometry(340, 150),
      makeStreetMat(skyBase.add(townGlow), { depthWrite: false }),
    );
    sky.position.set(-16, 26, -85);
    base.add(sky);
  }

  // ---- 2. Dark Snowy Cobblestone Street Catching Localized Golden Reflections ----
  {
    const p = positionWorld;
    const tracks = smoothstep(0.42, 0.0, abs(abs(p.x.add(6.5)).sub(1.9)).sub(0.32)).mul(smoothstep(-4, -10, p.z)).mul(0.50);
    const cobble = hash(floor(p.xz.mul(3.0))).mul(0.28).add(0.72);
    const snow = vec3(0.16, 0.21, 0.34).mul(float(1).sub(tracks)).mul(cobble);
    // Warm golden reflection pools on snow/wet cobbles beneath the market stalls & tree
    const shopBounce = vec3(0.095, 0.040, 0.010)
      .mul(smoothstep(-7.5, -15.5, p.z))
      .mul(smoothstep(-26.0, -17.0, p.z))
      .mul(float(0.45).add(sin(p.x.mul(0.55).add(1.0)).mul(0.55)));
    // Subtle specular reflection puddles of the warm lights on damp cobblestone tracks
    const puddle = smoothstep(0.55, 0.92, sin(p.x.mul(1.7).add(sin(p.z.mul(0.9)).mul(1.2))).mul(0.5).add(0.5))
      .mul(smoothstep(-4.5, -11.5, p.z))
      .mul(smoothstep(-19.0, -11.5, p.z));
    const cobbleSpec = vec3(0.14, 0.065, 0.016).mul(puddle);
    const groundM = makeStreetMat(lit(snow, vec3(0, 1, 0), shopBounce.add(cobbleSpec)));

    const g = new THREE.Mesh(new THREE.PlaneGeometry(160, 95), groundM);
    g.rotation.x = -Math.PI / 2;
    g.position.set(-14, GROUND_Y, -45);
    base.add(g);
  }

  // ---- 3. Shadowed European Old-Town Facades & Glowing Warm Shopfronts ----
  const facadeZ = -18.0;
  const winMat = (warmth, level, curtain, hasHotLamp) => {
    const q = uv();
    const side = smoothstep(0.24, 0.04, q.x).add(smoothstep(0.76, 0.96, q.x)).mul(curtain);
    const hot = exp(length(q.sub(vec2(0.52, 0.38))).mul(-3.2)).mul(hasHotLamp ? 1.9 : 0.65);
    const cross = smoothstep(0.036, 0.010, abs(q.x.sub(0.5))).max(smoothstep(0.036, 0.010, abs(q.y.sub(0.54))));
    const col = mix(vec3(1.0, 0.34, 0.06), vec3(1.0, 0.54, 0.16), warmth);
    const rgb = col.mul(level).mul(float(0.38).add(hot)).mul(float(1).sub(side.mul(0.68))).mul(float(1).sub(cross.mul(0.72)));
    return makeStreetMat(rgb);
  };
  const darkWin = makeStreetMat(vec3(0.0012, 0.0020, 0.0055));

  let x = -34;
  while (x < 16) {
    const w = 4.6 + r() * 3.8;
    const h = 4.2 + r() * 2.8;
    const z = facadeZ - r() * 3.8;
    const wallCol = [
      [0.045, 0.032, 0.028],
      [0.035, 0.038, 0.052],
      [0.052, 0.038, 0.030],
      [0.030, 0.032, 0.046],
    ][Math.floor(r() * 4)];
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, 3.2),
      makeStreetMat(lit(vec3(...wallCol), vec3(0, 0, 1))),
    );
    body.position.set(x + w / 2, GROUND_Y + h / 2, z - 1.6);
    base.add(body);

    // Dark silhouetted pitched roof
    const roof = new THREE.Mesh(
      new THREE.CylinderGeometry(0.01, w * 0.60, 1.5 + r() * 1.1, 4, 1),
      makeStreetMat(lit(vec3(0.035, 0.045, 0.085), vec3(0, 1, 0.35).normalize())),
    );
    roof.rotation.y = Math.PI / 4;
    roof.scale.z = 0.5;
    roof.position.set(x + w / 2, GROUND_Y + h + 0.65, z - 1.6);
    base.add(roof);

    const floorStep = 2.5 + r() * 0.45;
    const floors = Math.floor((h - 0.8) / floorStep);
    const cols = Math.max(2, Math.floor(w / (1.9 + r() * 0.65)));
    for (let f = 0; f < floors; f++) {
      for (let c = 0; c < cols; c++) {
        const wx = x + (c + 0.5) * (w / cols) + (r() - 0.5) * 0.14;
        const wy = GROUND_Y + 1.55 + f * floorStep;
        const shop = f === 0 && r() < 0.42;
        const on = r() < 0.30;
        const ww = shop ? (w / cols) * 0.84 : (0.70 + r() * 0.34);
        const wh = shop ? 1.85 : (1.10 + r() * 0.40);
        const level = shop ? (0.78 + r() * 0.85) : (0.36 + r() * 0.75);
        const mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(ww, wh),
          on || shop ? winMat(r(), level, r() < 0.65 ? 1 : 0, shop || r() < 0.5) : darkWin,
        );
        mesh.position.set(wx, wy, z + 0.04);
        base.add(mesh);

        // Occasional warm pendant / advent star inside glowing shopfronts & cozy windows
        if (shop && r() < 0.72) {
          const nShop = 1 + Math.floor(r() * 3);
          for (let s = 0; s < nShop; s++) {
            lights.push({
              p: [wx + (r() - 0.5) * ww * 0.68, wy + (r() - 0.35) * 0.65, z + 0.14],
              c: pickWarm(),
              i: bulbEnergy(0.75),
              r: 0.022 + r() * 0.024,
              tw: r() < 0.25 ? r() : -1,
            });
          }
        } else if (on && r() < 0.45) {
          lights.push({
            p: [wx + (r() - 0.5) * 0.22, wy - 0.08 + r() * 0.24, z + 0.12],
            c: pickWarm(),
            i: bulbEnergy(0.85),
            r: 0.018,
            tw: r() < 0.3 ? r() : -1,
          });
        }
      }
    }

    // Organic drooping fairy-light swags on select eaves (NEVER flat coin rows: natural sag + gaps + jitter!)
    if (r() < 0.42) {
      const swags = 1 + Math.floor(r() * 2);
      const swagW = (w - 0.5) / swags;
      const eaveY = GROUND_Y + h - 0.18;
      for (let sw = 0; sw < swags; sw++) {
        const sx0 = x + 0.25 + sw * swagW;
        const n = 5 + Math.floor(r() * 4);
        for (let k = 0; k < n; k++) {
          if (r() < 0.16) continue; // natural dark gaps
          const t = (k + 0.3 + r() * 0.4) / n;
          const sag = Math.sin(t * Math.PI) * (0.28 + r() * 0.12);
          lights.push({
            p: [sx0 + t * swagW, eaveY - sag + (r() - 0.5) * 0.06, z + 0.20 + (r() - 0.5) * 0.08],
            c: r() < 0.85 ? pickWarm() : pickJewel(),
            i: bulbEnergy(0.62),
            r: 0.008,
            tw: r() < 0.45 ? r() : -1,
          });
        }
      }
    }
    x += w + 0.28;
  }

  // ---- 4. Vintage Streetlamp Lanterns (voluptuous creamy golden orbs with seamless hot core!) ----
  for (const [lx, ly, lz, li] of LAMPS) {
    // Large vintage frosted-glass lantern globe (physRadius 0.165m -> creamy soft glowing golden orb)
    lights.push({
      p: [lx, ly + 0.12, lz],
      c: [1.0, 0.44, 0.09],
      i: 3.9 * li,
      r: 0.165,
      tw: -1,
    });
    // Soft luminous inner mantle (r = 0.065 -> blends seamlessly into a single glowing incandescent orb!)
    lights.push({
      p: [lx, ly + 0.13, lz + 0.04],
      c: [1.0, 0.78, 0.40],
      i: 2.5 * li,
      r: 0.065,
      tw: -1,
    });
  }

  // ---- 5. Organic Decorated Christmas Trees (scattered natural boughs, NOT ruler-straight rows!) ----
  const addChristmasTree = (tx, tz, th, baseRad, bulbCount, multiColor) => {
    const tm = makeStreetMat(lit(vec3(0.006, 0.018, 0.010), vec3(0, 0.25, 1).normalize()));
    const cone = new THREE.Mesh(new THREE.ConeGeometry(baseRad, th, 14), tm);
    cone.position.set(tx, GROUND_Y + th / 2 + 0.28, tz);
    base.add(cone);

    // Organic branch-cluster distribution: golden-angle spiral with heavy organic branch-bough jitter,
    // varied radial depth inside foliage (deep bulbs dimmer, front tips brighter), and dark evergreen gaps!
    for (let k = 0; k < bulbCount; k++) {
      // Slightly denser near middle/lower boughs, tapering cleanly toward the crown
      const uRaw = Math.pow(r(), 0.86);
      const u = Math.max(0.03, Math.min(0.96, uRaw));
      // Camera-facing hemisphere with natural irregular angular clustering
      const ang = (r() - 0.5) * Math.PI * 1.18 + Math.sin(u * 14.0) * 0.25;
      // Leave occasional organic dark foliage pockets for real contrast
      if (Math.sin(ang * 3.1 + u * 9.5) > 0.78 && r() < 0.65) continue;

      const y = GROUND_Y + 0.52 + u * (th - 0.62) + (r() - 0.5) * 0.26;
      const outerR = baseRad * (1 - u * 0.90) + 0.06;
      // Some bulbs sit proudly on branch tips (depthFactor ~1.0), others tucked inside boughs (~0.70, dimmer!)
      const tipFactor = 0.72 + r() * 0.34;
      const rad = outerR * tipFactor;

      const useJewel = multiColor && r() < 0.22;
      const c = useJewel ? pickJewel() : pickWarm();
      // Wide dynamic range: front tip bulbs shine luminously, tucked bulbs glow gently in deep color!
      const intensity = bulbEnergy(0.82) * (0.42 + 0.90 * Math.pow(Math.max(0, tipFactor - 0.65) / 0.41, 1.15));

      lights.push({
        p: [tx + Math.sin(ang) * rad, y, tz + Math.cos(ang) * rad],
        c,
        i: intensity,
        r: 0.007 + r() * 0.005,
        tw: r() < 0.55 ? r() : -1,
      });
    }

    // Glowing warm golden topper star (tight soft cluster)
    const topY = GROUND_Y + th + 0.40;
    lights.push({ p: [tx, topY, tz + 0.06], c: [1.0, 0.70, 0.25], i: 3.1, r: 0.034, tw: -1 });
    lights.push({ p: [tx - 0.11, topY - 0.09, tz + 0.08], c: [1.0, 0.50, 0.11], i: 1.35, r: 0.010, tw: 0.25 });
    lights.push({ p: [tx + 0.10, topY - 0.07, tz + 0.08], c: [1.0, 0.50, 0.11], i: 1.35, r: 0.010, tw: 0.72 });
  };

  // Hero Christmas tree right-of-center (dense warm gold + rich ruby/emerald jewel ornaments)
  addChristmasTree(-3.4, -10.5, 5.4, 1.85, 155, true);
  // Secondary distant warm-gold tree on left side of the square
  addChristmasTree(-10.8, -15.2, 4.4, 1.45, 78, false);

  // ---- 6. Graceful Diagonal Perspective Catenary String Lights (near 1.8m -> far 18m!) ----
  // Sweeping across depth so nearer bulbs have visibly smaller tighter CoC + strong 3D camera parallax,
  // while distant garlands saturate smoothly toward CoC_inf!
  const catenaries = [
    // Ultra-near outdoor balcony/eave warm fairy string (z = -1.7..-4.4m -> visibly smaller crisp bright discs!)
    { a: [-0.25, 0.92, -1.75], b: [-4.2, 1.55, -5.2], n: 12, warmRatio: 0.95, sag: 0.42, gain: 0.95 },
    // Near-mid sweeping diagonal festive swag
    { a: [1.6, 1.75, -3.4], b: [-6.4, 2.35, -9.2], n: 16, warmRatio: 0.88, sag: 0.82, gain: 1.15 },
    // Mid-street sweeping diagonal garland (warm gold + subtle ruby/emerald notes)
    { a: [-1.1, 1.88, -6.4], b: [-11.4, 2.68, -13.8], n: 17, warmRatio: 0.76, sag: 1.05, gain: 1.05 },
    // Higher distant warm canopy line receding down the avenue
    { a: [3.2, 2.55, -8.5], b: [-8.6, 3.15, -17.2], n: 15, warmRatio: 0.92, sag: 0.95, gain: 0.92 },
    // Lower Christmas-market garland softly threading the midground
    { a: [-1.5, 0.05, -12.5], b: [-10.5, 0.40, -16.2], n: 14, warmRatio: 0.82, sag: 0.42, gain: 0.88 },
  ];

  for (const cat of catenaries) {
    for (let k = 1; k < cat.n; k++) {
      if (r() < 0.10) continue; // occasional natural dark gap
      const t = (k + (r() - 0.5) * 0.28) / cat.n;
      const sag = Math.sin(t * Math.PI) * cat.sag;
      const isWarm = r() < cat.warmRatio;
      const c = isWarm ? pickWarm() : pickJewel();
      const bx = cat.a[0] + (cat.b[0] - cat.a[0]) * t + (r() - 0.5) * 0.14;
      const by = cat.a[1] + (cat.b[1] - cat.a[1]) * t - sag + (r() - 0.5) * 0.10;
      const bz = cat.a[2] + (cat.b[2] - cat.a[2]) * t + (r() - 0.5) * 0.12;

      lights.push({
        p: [bx, by, bz],
        c,
        i: bulbEnergy(0.76) * cat.gain,
        r: 0.008,
        tw: r() < 0.45 ? r() : -1,
      });
      // Delicate hanging icicle/pendant pair on select points
      if (k % 5 === 0 && r() < 0.70) {
        lights.push({
          p: [bx + (r() - 0.5) * 0.08, by - 0.22 - r() * 0.12, bz],
          c: pickWarm(),
          i: bulbEnergy(0.55) * cat.gain,
          r: 0.007,
          tw: r(),
        });
      }
    }
  }

  // ---- 7. Warm Glowing Christmas Market Chalets (textured amber interior pools, never flat cream slabs!) ----
  {
    const mkStallMat = (seedOff) => {
      const q = uv();
      // Warm glowing interior lamp pool fading toward dark wooden edges & stall posts
      const edgeVig = smoothstep(0.0, 0.22, q.x).mul(smoothstep(1.0, 0.78, q.x))
        .mul(smoothstep(0.0, 0.25, q.y)).mul(smoothstep(1.0, 0.72, q.y));
      const post = smoothstep(0.05, 0.015, abs(q.x.sub(0.34))).max(smoothstep(0.05, 0.015, abs(q.x.sub(0.68))));
      const lampSpot = exp(length(q.sub(vec2(0.50 + seedOff, 0.56))).mul(-3.6)).mul(1.85);
      const col = vec3(1.0, 0.42, 0.08).mul(float(0.32).add(lampSpot)).mul(edgeVig).mul(float(1.0).sub(post.mul(0.75)));
      return makeStreetMat(col);
    };
    const stalls = [
      { x: -7.8, z: -14.2, w: 2.5, off: -0.08 },
      { x: -12.6, z: -16.0, w: 2.6, off: 0.06 },
      { x: 0.7, z: -13.6, w: 2.4, off: -0.04 },
    ];
    for (const s of stalls) {
      const glowBox = new THREE.Mesh(new THREE.PlaneGeometry(s.w * 0.86, 1.25), mkStallMat(s.off));
      glowBox.position.set(s.x, GROUND_Y + 1.18, s.z + 0.05);
      base.add(glowBox);
      // Warm draped chalet bulbs (natural sagging garland + organic jitter so never a flat horizontal line!)
      for (let k = 0; k < 5; k++) {
        if (r() < 0.15) continue;
        const u = (k + 0.4 + r() * 0.25) / 5 - 0.5;
        const sag = (0.25 - u * u) * 1.1;
        lights.push({
          p: [s.x + u * s.w * 0.94 + (r() - 0.5) * 0.22, GROUND_Y + 2.02 - sag + (r() - 0.5) * 0.18, s.z + 0.35 + (r() - 0.5) * 0.20],
          c: pickWarm(),
          i: bulbEnergy(0.75),
          r: 0.008,
          tw: r() < 0.4 ? r() : -1,
        });
      }
    }
  }

  // ---- 8. Deep Receding Avenue Bokeh Tapestry (z = -22m..-48m, dreamy translucent far orbs!) ----
  for (let k = 0; k < 58; k++) {
    const z = -22 - Math.pow(r(), 1.15) * 26;
    const xCenter = z * 0.50;
    const xPos = xCenter + (r() - 0.5) * (15 + (-z) * 0.42);
    const yPos = GROUND_Y + 0.40 + Math.pow(r(), 1.25) * 4.4;
    const kind = r();
    let c, intensity, rad;
    if (kind < 0.70) {
      c = pickWarm();
      intensity = 0.18 + Math.pow(r(), 1.6) * 0.68;
      rad = 0.012 + r() * 0.014;
    } else if (kind < 0.88) {
      c = [1.0, 0.02, 0.01];
      intensity = 0.25 + Math.pow(r(), 1.5) * 0.72;
      rad = 0.016;
    } else {
      c = [0.06, 0.28, 1.0];
      intensity = 0.20 + Math.pow(r(), 1.5) * 0.50;
      rad = 0.014;
    }
    lights.push({
      p: [xPos, yPos, z],
      c,
      i: intensity,
      r: rad,
      tw: r() < 0.35 ? r() : -1,
    });
  }

  // ---- 9. Passing Figure in Dark Winter Coat (softly occludes bokeh behind them as they stroll) ----
  const walker = new THREE.Group();
  {
    const m = makeStreetMat(lit(vec3(0.008, 0.008, 0.011), vec3(0, 0, 1)));
    const scarf = makeStreetMat(lit(vec3(0.22, 0.018, 0.014), vec3(0, 0, 1)));
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.29, 0.96, 4, 10), m);
    body.position.y = 1.00;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.155, 12, 8), m);
    head.position.y = 1.72;
    const sc = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.06, 6, 12), scarf);
    sc.rotation.x = Math.PI / 2;
    sc.position.y = 1.54;
    const legs = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 0.62, 4, 8), m);
    legs.position.y = 0.42;
    walker.add(body, head, sc, legs);
    walker.position.set(-7.5, GROUND_Y, -5.8);
    base.add(walker);
  }

  let dynamicMesh = null;

  return {
    base,
    lights,
    dynamicLights,
    uT,
    setDynamicMesh(mesh) {
      dynamicMesh = mesh;
    },
    update(t) {
      uT.value = t;
      const period = 30;
      const ph = ((t + 9.0) % period) / period;
      walker.position.x = -12.5 + ph * 19.0;
      walker.position.y = GROUND_Y + Math.abs(Math.sin(t * 4.8)) * 0.04;
      walker.visible = ph < 0.84;

      if (dynamicMesh && dynamicMesh.userData.posAttr) {
        const arr = dynamicMesh.userData.posAttr.array;
        const carPh1 = ((t * 0.040 + 0.32) % 1.0);
        const cx1 = -16.0 + carPh1 * 22.0;
        const cz1 = -13.6 - carPh1 * 2.2;
        arr[0] = cx1;        arr[1] = GROUND_Y + 0.72; arr[2] = cz1;
        arr[4] = cx1 + 1.25; arr[5] = GROUND_Y + 0.72; arr[6] = cz1;

        const carPh2 = ((t * 0.030 + 0.68) % 1.0);
        const cx2 = 2.0 - carPh2 * 26.0;
        const cz2 = -22.5;
        arr[8] = cx2;         arr[9] = GROUND_Y + 0.70; arr[10] = cz2;
        arr[12] = cx2 + 1.35; arr[13] = GROUND_Y + 0.70; arr[14] = cz2;

        dynamicMesh.userData.posAttr.needsUpdate = true;
      }
    },
  };
}
