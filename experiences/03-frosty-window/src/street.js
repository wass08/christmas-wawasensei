// The night street behind the glass. Everything here is seen far out of focus (the camera is
// focused on the pane ~0.6 m away), so the modelling is simple and the look comes from light:
//  - a "base" scene (sky, snowy street, facades with warm windows, tree and lamp silhouettes,
//    a passer-by) rendered small and disc-blurred, and
//  - point lights (string lights, tree bulbs, lamp heads, falling snow) drawn as bokeh sprites.
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, vec2, vec3, vec4, float, uv, positionWorld, positionLocal, length, smoothstep, mix, exp, max, clamp, sin, cos, fract, floor, dot, abs, pow, hash, time,
} from 'three/tsl';

export const GROUND_Y = -1.45;

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), 1 | t); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// warm lamp pools on the snow (analytic, cheap): xyz = position, w = intensity
const LAMPS = [
  [-5.2, 2.3, -6.5, 1.0],
  [6.8, 2.3, -7.5, 0.9],
  [-13, 2.3, -9.0, 0.7],
  [1.2, 2.3, -24, 0.5],
];

export function createStreet({ seed = 7 } = {}) {
  const r = rng(seed);
  const base = new THREE.Scene();
  const lights = [];       // { p:[x,y,z], c:[r,g,b], i, tw } -> bokeh sprites
  const uT = uniform(0);
  const lampU = LAMPS.map((l) => uniform(new THREE.Vector4(...l)));

  // lighting helper for the base scene: moonlight + warm lamp pools + window spill (analytic)
  const lit = (albedo, n, extra = vec3(0)) => {
    let acc = vec3(0.008, 0.011, 0.022).mul(albedo);   // cool moonlit ambient
    for (const L of lampU) {
      const d = L.xyz.sub(positionWorld);
      const dist2 = dot(d, d);
      const ndl = max(dot(n, d.div(dist2.sqrt())), 0.0).mul(0.75).add(0.25);
      acc = acc.add(vec3(1.0, 0.62, 0.3).mul(L.w).mul(ndl).mul(albedo).mul(float(2.5).div(dist2.add(1.0))));
    }
    return acc.add(extra);
  };

  // ---- sky ----
  {
    const m = new THREE.MeshBasicNodeMaterial({ depthWrite: false });
    const y = uv().y;
    m.colorNode = mix(vec3(0.02, 0.016, 0.018), vec3(0.003, 0.006, 0.016), smoothstep(0.0, 0.6, y)).add(vec3(0.03, 0.018, 0.008).mul(exp(y.mul(-9.0))));
    const sky = new THREE.Mesh(new THREE.PlaneGeometry(220, 90), m);
    sky.position.set(0, 25, -70);
    base.add(sky);
  }

  // ---- snowy street + sidewalks ----
  {
    const m = new THREE.MeshBasicNodeMaterial();
    const p = positionWorld;
    const tracks = smoothstep(0.35, 0.0, abs(abs(p.x.sub(0.6)).sub(1.3)).sub(0.2)).mul(smoothstep(-4, -7, p.z)).mul(0.35);
    const snow = vec3(0.78, 0.82, 0.9).mul(float(1).sub(tracks)).mul(float(0.9).add(hash(floor(p.xz.mul(3))).mul(0.1)));
    m.colorNode = lit(snow, vec3(0, 1, 0));
    const g = new THREE.Mesh(new THREE.PlaneGeometry(120, 70), m);
    g.rotation.x = -Math.PI / 2; g.position.set(0, GROUND_Y, -36);
    base.add(g);
    // snow bank along the far kerb
    const bank = new THREE.Mesh(new THREE.BoxGeometry(60, 0.35, 0.9), m);
    bank.position.set(0, GROUND_Y + 0.12, -12.4);
    base.add(bank);
  }

  // ---- facades across the street ----
  const facadeZ = -14.5;
  const winMat = (warmth, level, curtain) => {
    const m = new THREE.MeshBasicNodeMaterial();
    const q = uv();
    // curtains: a soft vertical gradient + darker side panels; a lamp hotspot inside
    const side = smoothstep(0.18, 0.05, q.x).add(smoothstep(0.82, 0.95, q.x)).mul(curtain);
    const hot = exp(length(q.sub(vec2(0.62, 0.4))).mul(-3.5)).mul(0.8);
    const col = mix(vec3(1.0, 0.55, 0.22), vec3(1.0, 0.72, 0.45), warmth);
    m.colorNode = col.mul(level).mul(float(0.55).add(hot)).mul(float(1).sub(side.mul(0.6)));
    return m;
  };
  const darkWin = new THREE.MeshBasicNodeMaterial();
  darkWin.colorNode = vec3(0.01, 0.014, 0.025);
  let x = -26;
  while (x < 26) {
    const w = 5 + r() * 4, h = 6 + r() * 5, z = facadeZ - r() * 2.5;
    const wallCol = [[0.32, 0.22, 0.17], [0.28, 0.27, 0.25], [0.35, 0.3, 0.24], [0.22, 0.2, 0.22]][Math.floor(r() * 4)];
    const wm = new THREE.MeshBasicNodeMaterial();
    wm.colorNode = lit(vec3(...wallCol), vec3(0, 0, 1));
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, 3), wm);
    body.position.set(x + w / 2, GROUND_Y + h / 2, z - 1.5);
    base.add(body);
    // snowy roof edge + pitched roof
    const roofM = new THREE.MeshBasicNodeMaterial();
    roofM.colorNode = lit(vec3(0.7, 0.74, 0.82), vec3(0, 1, 0.3).normalize());
    const roof = new THREE.Mesh(new THREE.CylinderGeometry(0.01, w * 0.62, 1.8 + r() * 1.5, 4, 1), roofM);
    roof.rotation.y = Math.PI / 4; roof.scale.z = 0.5;
    roof.position.set(x + w / 2, GROUND_Y + h + 0.8, z - 1.5);
    base.add(roof);
    // windows: 2-3 floors
    const floors = Math.floor((h - 1) / 2.6);
    const cols = Math.max(2, Math.floor(w / 1.7));
    for (let f = 0; f < floors; f++) for (let c = 0; c < cols; c++) {
      const wx = x + (c + 0.5) * (w / cols), wy = GROUND_Y + 1.7 + f * 2.6;
      const on = r() < 0.45;
      const ww = 0.85, wh = 1.3;
      const shop = f === 0 && r() < 0.25;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(shop ? w / cols * 0.85 : ww, shop ? 1.7 : wh), on || shop ? winMat(r(), shop ? 1.6 : 0.5 + r() * 0.9, r() < 0.6 ? 1 : 0) : darkWin);
      mesh.position.set(wx, wy, z + 0.02);
      base.add(mesh);
    }
    // eave string lights along some facades
    if (r() < 0.55) {
      const n = Math.floor(w / 0.55);
      const warm = r() < 0.6;
      for (let k = 0; k < n; k++) {
        const t = k / (n - 1);
        const c = warm ? [1.0, 0.72, 0.4] : [[1, 0.2, 0.15], [0.2, 0.9, 0.35], [1, 0.75, 0.3], [0.3, 0.45, 1]][k % 4];
        lights.push({ p: [x + 0.2 + t * (w - 0.4), GROUND_Y + h - 0.15 - Math.sin(t * Math.PI) * 0.12, z + 0.1], c, i: 0.9 + r() * 0.4, tw: r() });
      }
    }
    x += w + 0.15;
  }

  // ---- lamp posts ----
  const postM = new THREE.MeshBasicNodeMaterial();
  postM.colorNode = vec3(0.006, 0.006, 0.008);
  for (const [lx, ly, lz] of LAMPS) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, ly - GROUND_Y, 8), postM);
    post.position.set(lx, (ly + GROUND_Y) / 2, lz);
    base.add(post);
    lights.push({ p: [lx, ly + 0.1, lz], c: [1.0, 0.68, 0.36], i: 3.2, tw: -1 });
  }

  // ---- Christmas tree in the little square ----
  {
    const tx = 3.6, tz = -10.5, th = 5.2;
    const tm = new THREE.MeshBasicNodeMaterial();
    tm.colorNode = lit(vec3(0.03, 0.07, 0.04), vec3(0, 0.3, 1).normalize());
    const cone = new THREE.Mesh(new THREE.ConeGeometry(1.7, th, 12), tm);
    cone.position.set(tx, GROUND_Y + th / 2 + 0.3, tz);
    base.add(cone);
    const palette = [[1, 0.18, 0.12], [1, 0.72, 0.3], [0.25, 0.9, 0.4], [0.35, 0.5, 1], [1, 0.85, 0.6]];
    for (let k = 0; k < 46; k++) {
      const u = r(), a = r() * Math.PI * 2;
      const y = GROUND_Y + 0.6 + u * (th - 0.6);
      const rad = 1.7 * (1 - u) * 0.95 + 0.05;
      if (Math.cos(a) < -0.2) continue;   // only the side facing us
      lights.push({ p: [tx + Math.sin(a) * rad, y, tz + Math.cos(a) * rad], c: palette[Math.floor(r() * palette.length)], i: 1.1 + r() * 0.6, tw: r() });
    }
    lights.push({ p: [tx, GROUND_Y + th + 0.45, tz], c: [1.0, 0.85, 0.5], i: 3.0, tw: -1 });
  }

  // ---- string lights across the street (catenaries from our facade to the far side) ----
  for (let s = 0; s < 4; s++) {
    const a = [-6 + s * 4.2 + r(), 2.9 + r() * 0.3, -2.5];
    const b = [-9 + s * 5.5 + r() * 2, GROUND_Y + 5.2 + r() * 0.8, facadeZ + 0.2];
    const n = 15;
    const warm = s % 2 === 0;
    for (let k = 1; k < n; k++) {
      const t = k / n;
      const sag = Math.sin(t * Math.PI) * 1.1;
      const c = warm ? [1.0, 0.74, 0.42] : [[1, 0.22, 0.16], [1, 0.75, 0.32], [0.25, 0.85, 0.4], [0.35, 0.5, 1]][k % 4];
      lights.push({ p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag, a[2] + (b[2] - a[2]) * t], c, i: 1.0 + r() * 0.35, tw: r() });
    }
  }

  // ---- a passer-by (dark, very out of focus) ----
  const walker = new THREE.Group();
  {
    const m = new THREE.MeshBasicNodeMaterial();
    m.colorNode = lit(vec3(0.05, 0.045, 0.05), vec3(0, 0, 1));
    const scarf = new THREE.MeshBasicNodeMaterial();
    scarf.colorNode = lit(vec3(0.5, 0.05, 0.04), vec3(0, 0, 1));
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.26, 0.9, 4, 10), m);
    body.position.y = 0.95;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8), m);
    head.position.y = 1.62;
    const sc = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.06, 6, 12), scarf);
    sc.rotation.x = Math.PI / 2; sc.position.y = 1.45;
    const legs = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.6, 4, 8), m);
    legs.position.y = 0.4;
    walker.add(body, head, sc, legs);
    walker.position.set(-12, GROUND_Y, -5.5);
    base.add(walker);
  }

  return {
    base, lights, uT,
    update(t) {
      uT.value = t;
      // the walker crosses every 26 s (left -> right), bobbing slightly
      const period = 26, ph = ((t + 6) % period) / period;
      walker.position.x = -11 + ph * 30;
      walker.position.y = GROUND_Y + Math.abs(Math.sin(t * 5.2)) * 0.04;
      walker.visible = ph < 0.8;
    },
  };
}
