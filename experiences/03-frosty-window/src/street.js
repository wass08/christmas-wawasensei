// The winter night street behind the glass, photographed at ~f/1.8 with focus on the window pane.
// Deep midnight contrast, rich warm tungsten pools, an out-of-focus snow-dusted exterior windowsill,
// warm-lit facades across the street, receding string lights, a Christmas tree, and a passer-by.
import * as THREE from 'three/webgpu';
import {
  uniform, vec2, vec3, float, uv, positionWorld, length, smoothstep, mix, exp, max, abs, floor, dot, hash, sin,
} from 'three/tsl';

export const GROUND_Y = -2.0;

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

// Warm streetlamp pools: [x, y, z, intensity]
// Note: camera looks obliquely from (+0.18, +0.08, +0.50) toward (-0.05, +0.01, 0),
// so the camera's sightline heads toward roughly x ≈ -0.46 * (-z) in the distance!
// Keep street features centered along that sightline (x ≈ -3..-10 at z = -14) AND extending right.
const LAMPS = [
  [-5.8, 1.9, -7.2, 1.35],
  [2.4, 2.0, -8.5, 1.15],
  [-12.5, 2.0, -11.5, 0.95],
  [-4.2, 2.1, -21.0, 0.85],
  [-11.0, 2.0, -29.0, 0.65],
];

export function createStreet({ seed = 11, layout = { yR: -0.115, xS: -0.34, rx1: 0.42 } } = {}) {
  const r = rng(seed);
  const base = new THREE.Scene();
  // Bokeh lights: { p:[x,y,z], c:[r,g,b], i:intensity, s:sizeScale, tw:twinklePhase (-1 = steady) }
  const lights = [];
  const uT = uniform(0);
  const lampU = LAMPS.map((l) => uniform(new THREE.Vector4(...l)));

  // Analytic street lighting: deep cool midnight-blue moonlight + warm sodium/tungsten lamp pools
  const lit = (albedo, n, extra = vec3(0)) => {
    let acc = vec3(0.0045, 0.0075, 0.019).mul(albedo); // rich velvet midnight ambient
    for (const L of lampU) {
      const d = L.xyz.sub(positionWorld);
      const dist2 = dot(d, d);
      const ndl = max(dot(n, d.div(dist2.sqrt())), 0.0).mul(0.8).add(0.2);
      acc = acc.add(vec3(1.0, 0.56, 0.24).mul(L.w).mul(ndl).mul(albedo).mul(float(3.2).div(dist2.add(1.4))));
    }
    return acc.add(extra);
  };

  // ---- Deep winter night sky ----
  {
    const m = new THREE.MeshBasicNodeMaterial({ depthWrite: false });
    const y = uv().y;
    const x = uv().x;
    // Deep velvet midnight navy-indigo overhead, warm amber town glow hugging the low horizon
    const skyBase = mix(vec3(0.014, 0.012, 0.024), vec3(0.0012, 0.0032, 0.013), smoothstep(0.08, 0.56, y));
    const horizonGlow = vec3(0.028, 0.014, 0.006).mul(exp(max(y.sub(0.18), 0.0).mul(-11.0))).mul(float(0.75).add(sin(x.mul(9.0)).mul(0.25)));
    m.colorNode = skyBase.add(horizonGlow);
    const sky = new THREE.Mesh(new THREE.PlaneGeometry(260, 110), m);
    sky.position.set(-12, 26, -75);
    base.add(sky);
  }

  // ---- Out-of-focus snow-dusted exterior windowsill (just outside the glass, z = -0.02..-0.19) ----
  // Seen softly blurred through the bottom edge of the pane with genuine depth parallax!
  {
    const sillM = new THREE.MeshBasicNodeMaterial();
    const p = positionWorld;
    const drift = sin(p.x.mul(9.5).add(1.2)).mul(0.012).add(sin(p.x.mul(23.0)).mul(0.004));
    const snowCol = vec3(0.065, 0.095, 0.16).add(vec3(0.045, 0.030, 0.016).mul(smoothstep(-0.14, -0.01, p.z)));
    sillM.colorNode = snowCol.mul(float(0.85).add(drift.mul(10.0)));
    const extSill = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.042, 0.16), sillM);
    extSill.position.set(0.0, layout.yR - 0.038, -0.095);
    base.add(extSill);

    const moundGeo = new THREE.SphereGeometry(0.11, 18, 12);
    const mound1 = new THREE.Mesh(moundGeo, sillM);
    mound1.scale.set(2.2, 0.34, 0.72);
    mound1.position.set(layout.xS + 0.14, layout.yR - 0.006, -0.068);
    base.add(mound1);

    const mound2 = new THREE.Mesh(moundGeo, sillM);
    mound2.scale.set(1.7, 0.25, 0.65);
    mound2.position.set(layout.xS + 0.44, layout.yR - 0.012, -0.075);
    base.add(mound2);
  }

  // ---- Snowy street, cobblestones & snowbanks ----
  {
    const m = new THREE.MeshBasicNodeMaterial();
    const p = positionWorld;
    const tracks = smoothstep(0.4, 0.0, abs(abs(p.x.add(4.0)).sub(1.6)).sub(0.25)).mul(smoothstep(-4, -9, p.z)).mul(0.38);
    const sparkle = hash(floor(p.xz.mul(3.5))).mul(0.12).add(0.88);
    const snow = vec3(0.58, 0.65, 0.78).mul(float(1).sub(tracks)).mul(sparkle);
    m.colorNode = lit(snow, vec3(0, 1, 0));
    const g = new THREE.Mesh(new THREE.PlaneGeometry(140, 80), m);
    g.rotation.x = -Math.PI / 2;
    g.position.set(-10, GROUND_Y, -40);
    base.add(g);

    const bank = new THREE.Mesh(new THREE.BoxGeometry(70, 0.36, 1.0), m);
    bank.position.set(-8, GROUND_Y + 0.14, -12.6);
    base.add(bank);
  }

  // ---- Old European facades across the street (rooflines sit at ~55-65% frame height, opening up the velvet night sky!) ----
  const facadeZ = -18.0;
  const winMat = (warmth, level, curtain) => {
    const m = new THREE.MeshBasicNodeMaterial();
    const q = uv();
    const side = smoothstep(0.20, 0.04, q.x).add(smoothstep(0.80, 0.96, q.x)).mul(curtain);
    // Warm interior lamp glow + subtle window mullion cross silhouette
    const hot = exp(length(q.sub(vec2(0.55, 0.38))).mul(-3.2)).mul(0.95);
    const cross = smoothstep(0.03, 0.01, abs(q.x.sub(0.5))).max(smoothstep(0.03, 0.01, abs(q.y.sub(0.55))));
    const col = mix(vec3(1.0, 0.48, 0.16), vec3(1.0, 0.72, 0.38), warmth);
    m.colorNode = col.mul(level).mul(float(0.52).add(hot)).mul(float(1).sub(side.mul(0.62))).mul(float(1).sub(cross.mul(0.55)));
    return m;
  };
  const darkWin = new THREE.MeshBasicNodeMaterial();
  darkWin.colorNode = vec3(0.005, 0.008, 0.018);

  let x = -34;
  while (x < 20) {
    const w = 4.6 + r() * 3.8;
    const h = 4.0 + r() * 2.4;
    const z = facadeZ - r() * 3.5;
    const wallCol = [[0.14, 0.10, 0.085], [0.11, 0.11, 0.13], [0.16, 0.13, 0.10], [0.10, 0.095, 0.12]][Math.floor(r() * 4)];
    const wm = new THREE.MeshBasicNodeMaterial();
    wm.colorNode = lit(vec3(...wallCol), vec3(0, 0, 1));
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, 3.2), wm);
    body.position.set(x + w / 2, GROUND_Y + h / 2, z - 1.6);
    base.add(body);

    // Subtle moonlit snow-dusted pitched roof silhouette (never bright grey!)
    const roofM = new THREE.MeshBasicNodeMaterial();
    roofM.colorNode = lit(vec3(0.14, 0.17, 0.25), vec3(0, 1, 0.35).normalize());
    const roof = new THREE.Mesh(new THREE.CylinderGeometry(0.01, w * 0.60, 1.3 + r() * 1.1, 4, 1), roofM);
    roof.rotation.y = Math.PI / 4;
    roof.scale.z = 0.5;
    roof.position.set(x + w / 2, GROUND_Y + h + 0.55, z - 1.6);
    base.add(roof);

    // Architectural windows: varied heights, organic lit/unlit rhythm & warm shopfronts
    const floorStep = 2.45 + r() * 0.45;
    const floors = Math.floor((h - 1.0) / floorStep);
    const cols = Math.max(2, Math.floor(w / (1.8 + r() * 0.7)));
    for (let f = 0; f < floors; f++) {
      for (let c = 0; c < cols; c++) {
        const wx = x + (c + 0.5) * (w / cols) + (r() - 0.5) * 0.12;
        const wy = GROUND_Y + 1.65 + f * floorStep;
        const on = r() < 0.36;
        const shop = f === 0 && r() < 0.32;
        const ww = shop ? (w / cols) * 0.85 : (0.72 + r() * 0.35);
        const wh = shop ? 1.85 : (1.1 + r() * 0.45);
        const level = shop ? (1.2 + r() * 0.7) : (0.35 + r() * 0.85);
        const mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(ww, wh),
          on || shop ? winMat(r(), level, r() < 0.68 ? 1 : 0) : darkWin,
        );
        mesh.position.set(wx, wy, z + 0.03);
        base.add(mesh);

        // Occasional warm lamp/candle bokeh inside lit windows
        if ((on || shop) && r() < 0.48) {
          lights.push({
            p: [wx + (r() - 0.5) * 0.28, wy - 0.20 + r() * 0.38, z + 0.08],
            c: [1.0, 0.62 + r() * 0.18, 0.22 + r() * 0.14],
            i: shop ? 1.35 : 0.65 + r() * 0.55,
            s: shop ? 0.90 : 0.56,
            tw: r() < 0.35 ? r() : -1,
          });
        }
      }
    }

    // Warm fairy-light outlines along select building eaves (well spaced so discs stay distinct!)
    if (r() < 0.55) {
      const n = Math.max(4, Math.floor(w / 0.95));
      const warm = r() < 0.72;
      for (let k = 0; k < n; k++) {
        const t = k / Math.max(1, n - 1);
        const c = warm
          ? [1.0, 0.70, 0.34]
          : [[1.0, 0.18, 0.12], [0.16, 0.85, 0.36], [1.0, 0.72, 0.24], [0.28, 0.52, 1.0]][k % 4];
        lights.push({
          p: [x + 0.3 + t * (w - 0.6), GROUND_Y + h - 0.12 - Math.sin(t * Math.PI) * 0.18, z + 0.14],
          c,
          i: 0.75 + r() * 0.35,
          s: 0.46,
          tw: r(),
        });
      }
    }
    x += w + 0.22;
  }

  // ---- Vintage street lamp posts & glowing golden lanterns ----
  const postM = new THREE.MeshBasicNodeMaterial();
  postM.colorNode = vec3(0.004, 0.004, 0.006);
  for (const [lx, ly, lz, li] of LAMPS) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.07, ly - GROUND_Y, 8), postM);
    post.position.set(lx, (ly + GROUND_Y) / 2, lz);
    base.add(post);
    // Warm amber streetlamp globe: single lush creamy bokeh disc with warm HDR glow (no concentric bull's-eye!)
    lights.push({ p: [lx, ly + 0.14, lz], c: [1.0, 0.66, 0.30], i: 2.65 * li, s: 1.24, tw: -1 });
  }

  // ---- Christmas Tree in the snowy town square (positioned thoughtfully in the oblique view!) ----
  {
    // Along camera ray (-0.42, -0.10, -0.90), at z = -10.5 the screen center is near x ≈ -4.6,
    // and the right side of the main pane is near x ≈ -1.0..+1.5.
    // Putting the tree at x = -1.6, z = -10.2 frames its jewel-like bokeh right beside the center!
    const tx = -1.6, tz = -10.2, th = 5.4;
    const tm = new THREE.MeshBasicNodeMaterial();
    tm.colorNode = lit(vec3(0.022, 0.055, 0.032), vec3(0, 0.3, 1).normalize());
    const cone = new THREE.Mesh(new THREE.ConeGeometry(1.75, th, 12), tm);
    cone.position.set(tx, GROUND_Y + th / 2 + 0.35, tz);
    base.add(cone);

    // Rich, saturated jewel-toned ornaments/bulbs (spaced on a golden spiral so they NEVER clump into a white blob!)
    const palette = [
      [1.0, 0.68, 0.24],  // warm gold
      [1.0, 0.14, 0.10],  // ruby red
      [1.0, 0.82, 0.44],  // warm candle white
      [0.14, 0.88, 0.36], // emerald green
      [1.0, 0.56, 0.18],  // amber
      [0.24, 0.52, 1.0],  // sapphire blue
    ];
    const count = 36;
    for (let k = 0; k < count; k++) {
      const u = (k + 0.5) / count;
      const a = k * 2.39996 + 0.4; // golden angle around the facing half
      const facing = Math.cos(a);
      if (facing < -0.15) continue;
      const y = GROUND_Y + 0.75 + u * (th - 0.85);
      const rad = 1.72 * (1 - u * 0.92) + 0.08;
      lights.push({
        p: [tx + Math.sin(a) * rad, y, tz + Math.cos(a) * rad],
        c: palette[k % palette.length],
        i: 0.95 + r() * 0.55,
        s: 0.54 + r() * 0.22,
        tw: r(),
      });
    }
    // Glowing golden tree topper star
    lights.push({ p: [tx, GROUND_Y + th + 0.48, tz], c: [1.0, 0.84, 0.46], i: 2.4, s: 1.05, tw: -1 });
  }

  // ---- Graceful diagonal catenary string lights receding down the street ----
  // Sweeping from near eaves (z = -3.8..-6) across to far facades (z = -14..-22) for rich 3D perspective!
  const catenaries = [
    { a: [-0.8, 2.7, -4.2], b: [-7.5, 3.8, -14.8], n: 9, warm: true, sag: 0.95 },
    { a: [-4.2, 2.9, -5.8], b: [-12.5, 4.1, -15.2], n: 10, warm: false, sag: 1.15 },
    { a: [3.6, 2.8, -5.5], b: [-2.8, 3.7, -15.0], n: 9, warm: true, sag: 1.05 },
    { a: [-6.5, 3.3, -12.0], b: [-14.0, 4.0, -24.0], n: 9, warm: true, sag: 0.9 },
  ];
  for (const cat of catenaries) {
    for (let k = 1; k < cat.n; k++) {
      const t = k / cat.n;
      const sag = Math.sin(t * Math.PI) * cat.sag;
      const c = cat.warm
        ? [1.0, 0.68 + r() * 0.12, 0.30 + r() * 0.12]
        : [[1.0, 0.20, 0.14], [1.0, 0.72, 0.26], [0.18, 0.86, 0.38], [0.28, 0.54, 1.0]][k % 4];
      lights.push({
        p: [
          cat.a[0] + (cat.b[0] - cat.a[0]) * t,
          cat.a[1] + (cat.b[1] - cat.a[1]) * t - sag,
          cat.a[2] + (cat.b[2] - cat.a[2]) * t,
        ],
        c,
        i: 0.82 + r() * 0.35,
        s: 0.56 + r() * 0.18,
        tw: r(),
      });
    }
  }

  // ---- Distant atmospheric street/village lights deep down the avenue (z = -24..-44m) ----
  for (let k = 0; k < 24; k++) {
    const z = -22 - r() * 24;
    const xPos = -10 + (r() - 0.5) * 28;
    const yPos = GROUND_Y + 0.8 + r() * 4.2;
    const warm = r() < 0.8;
    lights.push({
      p: [xPos, yPos, z],
      c: warm ? [1.0, 0.62 + r() * 0.2, 0.26] : [0.55, 0.72, 1.0],
      i: 0.55 + r() * 0.55,
      s: 0.38 + r() * 0.24,
      tw: r() < 0.4 ? r() : -1,
    });
  }

  // ---- Passer-by in a dark winter coat & crimson scarf strolling along the snowy pavement ----
  const walker = new THREE.Group();
  {
    const m = new THREE.MeshBasicNodeMaterial();
    m.colorNode = lit(vec3(0.04, 0.038, 0.045), vec3(0, 0, 1));
    const scarf = new THREE.MeshBasicNodeMaterial();
    scarf.colorNode = lit(vec3(0.55, 0.06, 0.05), vec3(0, 0, 1));
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.25, 0.88, 4, 10), m);
    body.position.y = 0.94;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.145, 12, 8), m);
    head.position.y = 1.60;
    const sc = new THREE.Mesh(new THREE.TorusGeometry(0.145, 0.058, 6, 12), scarf);
    sc.rotation.x = Math.PI / 2;
    sc.position.y = 1.44;
    const legs = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.58, 4, 8), m);
    legs.position.y = 0.40;
    walker.add(body, head, sc, legs);
    walker.position.set(-14, GROUND_Y, -6.2);
    base.add(walker);
  }

  return {
    base, lights, uT,
    update(t) {
      uT.value = t;
      const period = 28;
      const ph = ((t + 7) % period) / period;
      walker.position.x = -14 + ph * 26;
      walker.position.y = GROUND_Y + Math.abs(Math.sin(t * 5.0)) * 0.038;
      walker.visible = ph < 0.82;
    },
  };
}
