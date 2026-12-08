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

// Warm vintage streetlamp lanterns: [x, y, z, intensity] — 3 calm hierarchical anchors with generous dark space
const LAMPS = [
  [-7.8, 1.18, -8.4, 1.15],
  [0.65, 1.05, -9.2, 1.02],
  [-13.0, 1.08, -18.2, 0.70],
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
  [1.0, 0.028, 0.012], // deep festive ruby crimson
  [1.0, 0.040, 0.016], // warm ruby red
  [1.0, 0.34, 0.03],   // glowing honey-tangerine amber
  [0.03, 0.68, 0.16],  // restrained pine emerald green
];

export function createStreet({ seed = 23, loopT = 0 } = {}) {
  const r = rng(seed);
  const base = new THREE.Scene();
  const lights = [];

  // Single quiet distant passing car with soft ruby taillights (subtle motion, never dominating)
  const dynamicLights = [
    { p: [-12.0, GROUND_Y + 0.70, -19.2], c: [1.0, 0.020, 0.010], i: 0.78, r: 0.034, tw: -1 },
    { p: [-10.8, GROUND_Y + 0.70, -19.2], c: [1.0, 0.020, 0.010], i: 0.78, r: 0.034, tw: -1 },
  ];

  const uT = uniform(0);
  const lampU = LAMPS.map((l) => uniform(new THREE.Vector4(...l)));

  const pickWarm = () => WARM_BULBS[Math.floor(r() * WARM_BULBS.length)];
  const pickJewel = () => JEWEL_BULBS[Math.floor(r() * JEWEL_BULBS.length)];
  // Realistic log-normal bulb intensity variation: deep dim recessed bulbs + luminous hero bulbs
  const bulbEnergy = (baseI) => baseI * (0.24 + Math.pow(r(), 2.0) * 2.15);

  // Analytic night lighting: atmospheric moonlit winter street shadows + localized warm tungsten pools
  const lit = (albedo, n, extra = vec3(0)) => {
    let acc = vec3(0.015, 0.023, 0.046).mul(albedo);
    for (const L of lampU) {
      const d = L.xyz.sub(positionWorld);
      const dist2 = dot(d, d);
      const ndl = max(dot(n, d.div(dist2.sqrt())), 0.0).mul(0.85).add(0.15);
      acc = acc.add(vec3(1.0, 0.42, 0.11).mul(L.w).mul(ndl).mul(albedo).mul(float(2.4).div(dist2.add(2.2))));
    }
    return acc.add(extra);
  };

  // ---- 1. Deep Velvet Midnight Winter Sky (luminous winter indigo-navy so clear glass never reads pitch-black!) ----
  {
    const y = uv().y;
    const x = uv().x;
    const skyBase = mix(vec3(0.028, 0.038, 0.072), vec3(0.011, 0.019, 0.045), smoothstep(0.06, 0.56, y));
    const townGlow = vec3(0.042, 0.022, 0.009)
      .mul(exp(max(y.sub(0.14), 0.0).mul(-9.0)))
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
    // Restrained warm reflection pools on snow/wet cobbles so the dark night street stays deep & quiet
    const shopBounce = vec3(0.014, 0.006, 0.0018)
      .mul(smoothstep(-7.5, -15.5, p.z))
      .mul(smoothstep(-26.0, -17.0, p.z))
      .mul(float(0.45).add(sin(p.x.mul(0.55).add(1.0)).mul(0.55)));
    // Subtle damp cobblestone glint beneath the streetlamps
    const puddle = smoothstep(0.66, 0.95, sin(p.x.mul(1.7).add(sin(p.z.mul(0.9)).mul(1.2))).mul(0.5).add(0.5))
      .mul(smoothstep(-5.0, -11.5, p.z))
      .mul(smoothstep(-18.5, -11.5, p.z));
    const cobbleSpec = vec3(0.018, 0.008, 0.002).mul(puddle);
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
  const darkWin = makeStreetMat(vec3(0.010, 0.016, 0.032));

  let x = -34;
  while (x < 16) {
    const w = 4.6 + r() * 3.8;
    const h = 4.2 + r() * 2.8;
    const z = facadeZ - r() * 3.8;
    const wallCol = [
      [0.14, 0.11, 0.11],
      [0.11, 0.12, 0.16],
      [0.15, 0.12, 0.10],
      [0.10, 0.11, 0.15],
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
        const shop = f === 0 && r() < 0.06;
        const on = r() < 0.05;
        const ww = shop ? (w / cols) * 0.74 : (0.66 + r() * 0.28);
        const wh = shop ? 1.55 : (1.02 + r() * 0.34);
        const level = shop ? (0.42 + r() * 0.36) : (0.28 + r() * 0.42);
        const mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(ww, wh),
          on || shop ? winMat(r(), level, r() < 0.65 ? 1 : 0, shop || r() < 0.45) : darkWin,
        );
        mesh.position.set(wx, wy, z + 0.04);
        base.add(mesh);

        // Very rare single warm pendant / candle inside a lit window
        if (shop && r() < 0.22) {
          lights.push({
            p: [wx + (r() - 0.5) * ww * 0.50, wy + (r() - 0.35) * 0.45, z + 0.14],
            c: pickWarm(),
            i: bulbEnergy(0.46),
            r: 0.020 + r() * 0.016,
            tw: r() < 0.25 ? r() : -1,
          });
        }
      }
    }
    x += w + 0.28;
  }

  // Curated warm, cozy lit distant windows (clear architectural storytelling in the dark street!)
  {
    const curatedWindows = [
      { pos: [-11.8, GROUND_Y + 4.35, -17.6], w: 0.95, h: 1.38, warmth: 0.35, level: 0.68 },
      { pos: [-9.8,  GROUND_Y + 1.55, -17.6], w: 1.35, h: 1.45, warmth: 0.24, level: 0.60 },
      { pos: [1.6,   GROUND_Y + 4.10, -17.4], w: 0.90, h: 1.32, warmth: 0.52, level: 0.56 },
    ];
    for (const cw of curatedWindows) {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(cw.w, cw.h),
        winMat(cw.warmth, cw.level, 1, true),
      );
      m.position.set(...cw.pos);
      base.add(m);
    }
  }

  // ---- 4. Vintage Streetlamp Lanterns (voluptuous creamy golden orbs with warm core, never blown out!) ----
  for (const [lx, ly, lz, li] of LAMPS) {
    // Large vintage frosted-glass lantern globe (physRadius 0.22m -> noticeably larger creamy glowing orb)
    lights.push({
      p: [lx, ly + 0.12, lz],
      c: [1.0, 0.42, 0.08],
      i: 2.35 * li,
      r: 0.22,
      tw: -1,
      keep: true,
    });
    // Soft luminous inner mantle (r = 0.08 -> blends seamlessly into a single glowing incandescent orb!)
    lights.push({
      p: [lx, ly + 0.13, lz + 0.04],
      c: [1.0, 0.72, 0.32],
      i: 1.20 * li,
      r: 0.080,
      tw: -1,
      keep: true,
    });
  }

  // ---- 5. Organic Decorated Christmas Trees (calm, jewel-like ornaments with dark pine gaps!) ----
  const addChristmasTree = (tx, tz, th, baseRad, bulbCount, multiColor) => {
    const tm = makeStreetMat(lit(vec3(0.038, 0.078, 0.055), vec3(0, 0.25, 1).normalize()));
    const cone = new THREE.Mesh(new THREE.ConeGeometry(baseRad, th, 14), tm);
    cone.position.set(tx, GROUND_Y + th / 2 + 0.28, tz);
    base.add(cone);

    // Organic branch-cluster distribution with real dark pine bough gaps so individual discs read clearly
    for (let k = 0; k < bulbCount; k++) {
      // Weight slightly more toward lower/mid boughs so the narrow top never clumps into a white blob
      const uRaw = Math.pow(r(), 1.12);
      const u = Math.max(0.04, Math.min(0.92, uRaw));
      const ang = (r() - 0.5) * Math.PI * 1.15 + Math.sin(u * 13.0) * 0.22;
      if (Math.sin(ang * 3.1 + u * 9.5) > 0.68 && r() < 0.72) continue;

      const y = GROUND_Y + 0.56 + u * (th - 0.72) + (r() - 0.5) * 0.24;
      const outerR = baseRad * (1 - u * 0.88) + 0.08;
      const tipFactor = 0.74 + r() * 0.30;
      const rad = outerR * tipFactor;

      const useJewel = multiColor && r() < 0.18;
      const c = useJewel ? pickJewel() : pickWarm();
      const jewelAtten = useJewel ? 0.80 : 1.0;
      const intensity = bulbEnergy(0.58) * jewelAtten * (0.40 + 0.78 * Math.pow(Math.max(0, tipFactor - 0.68) / 0.36, 1.15));

      lights.push({
        p: [tx + Math.sin(ang) * rad, y, tz + Math.cos(ang) * rad],
        c,
        i: intensity,
        r: 0.007 + r() * 0.006,
        tw: r() < 0.55 ? r() : -1,
      });
    }

    // Glowing warm golden topper star (single gentle luminous star, no overlapping clump)
    const topY = GROUND_Y + th + 0.42;
    lights.push({ p: [tx, topY, tz + 0.06], c: [1.0, 0.64, 0.20], i: 1.85, r: 0.042, tw: -1, keep: true });
  };

  // Single hero Christmas tree right-of-center with sparse jewel-like bulbs & generous dark pine gaps
  addChristmasTree(-3.2, -11.4, 5.1, 1.78, 20, true);

  // ---- 6. One Short Graceful String of Warm Incandescent Lights Across the Night Sky ----
  const catenaries = [
    { a: [-0.8, 1.75, -6.0], b: [-7.6, 2.30, -11.4], n: 7, warmRatio: 1.0, sag: 0.96, gain: 0.68 },
  ];

  for (const cat of catenaries) {
    for (let k = 1; k < cat.n; k++) {
      if (r() < 0.16) continue; // natural dark gaps
      const t = (k + (r() - 0.5) * 0.36) / cat.n;
      const sag = Math.sin(t * Math.PI) * cat.sag;
      const isWarm = r() < cat.warmRatio;
      const c = isWarm ? pickWarm() : pickJewel();
      const bx = cat.a[0] + (cat.b[0] - cat.a[0]) * t + (r() - 0.5) * 0.20;
      const by = cat.a[1] + (cat.b[1] - cat.a[1]) * t - sag + (r() - 0.5) * 0.14;
      const bz = cat.a[2] + (cat.b[2] - cat.a[2]) * t + (r() - 0.5) * 0.16;

      lights.push({
        p: [bx, by, bz],
        c,
        i: bulbEnergy(0.64) * cat.gain,
        r: 0.007,
        tw: r() < 0.45 ? r() : -1,
      });
    }
  }

  // ---- 7. Ultra-Sparse Distant Avenue Depth (z = -24m..-44m, a few quiet far specks) ----
  for (let k = 0; k < 7; k++) {
    const z = -24 - Math.pow(r(), 1.15) * 20;
    const xCenter = z * 0.50;
    const xPos = xCenter + (r() - 0.5) * (14 + (-z) * 0.38);
    const yPos = GROUND_Y + 0.55 + Math.pow(r(), 1.25) * 3.2;
    const kind = r();
    let c, intensity, rad;
    if (kind < 0.78) {
      c = pickWarm();
      intensity = 0.18 + Math.pow(r(), 1.6) * 0.46;
      rad = 0.012 + r() * 0.014;
    } else {
      c = [1.0, 0.02, 0.01];
      intensity = 0.20 + Math.pow(r(), 1.5) * 0.48;
      rad = 0.015;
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
      const period = loopT > 0 ? loopT : 30;
      const ph = ((((t + (loopT > 0 ? loopT * 0.25 : 9.0)) % period) + period) % period) / period;
      const bobFreq = loopT > 0
        ? (Math.max(1, Math.round((4.8 * loopT) / (Math.PI * 2))) * Math.PI * 2) / loopT
        : 4.8;
      walker.position.x = -12.5 + ph * 19.0;
      walker.position.y = GROUND_Y + Math.abs(Math.sin(t * bobFreq)) * 0.04;
      walker.visible = ph < 0.84;

      if (dynamicMesh && dynamicMesh.userData.posAttr) {
        const arr = dynamicMesh.userData.posAttr.array;
        const carRate = loopT > 0 ? 1 / loopT : 0.032;
        const carPh1 = (((t * carRate + 0.32) % 1.0) + 1.0) % 1.0;
        const cx1 = -16.5 + carPh1 * 22.0;
        const cz1 = -18.8 - carPh1 * 2.2;
        arr[0] = cx1;        arr[1] = GROUND_Y + 0.70; arr[2] = cz1;
        arr[4] = cx1 + 1.25; arr[5] = GROUND_Y + 0.70; arr[6] = cz1;

        dynamicMesh.userData.posAttr.needsUpdate = true;
      }
    },
  };
}
