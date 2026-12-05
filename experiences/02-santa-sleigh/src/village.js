// Procedural Christmas village silhouettes: layered hills, houses, church, pines,
// warm lit windows (HDR, flicker in TSL) and moonlit snow caps on roofs.
import * as THREE from 'three/webgpu';
import { uniform, attribute, vec3, vec2, float, sin, mix, hash, uv, smoothstep, abs, pow, mx_noise_float, clamp } from 'three/tsl';
import { poly, path, merge } from './shapes.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// window quads with a per-window seed attribute
class WindowBatch {
  constructor() { this.pos = []; this.seed = []; }
  quad(x0, y0, x1, y1, s) {
    this.pos.push(x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y0, 0, x1, y1, 0, x0, y1, 0);
    for (let i = 0; i < 6; i++) this.seed.push(s);
  }
  // 4-pane window with a mullion cross
  win(x, y, w, h, s, panes) {
    if (!panes) { this.quad(x, y, x + w, y + h, s); return; }
    const g = Math.min(w, h) * 0.14, hw = (w - g) / 2, hh = (h - g) / 2;
    this.quad(x, y, x + hw, y + hh, s); this.quad(x + hw + g, y, x + w, y + hh, s);
    this.quad(x, y + hh + g, x + hw, y + h, s); this.quad(x + hw + g, y + hh + g, x + w, y + h, s);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute(this.seed, 1));
    return g;
  }
}

// Twinkling bulbs (string lights on roofs, the big tree): soft additive dots
class LightBatch {
  constructor() { this.pos = []; this.uv = []; this.col = []; this.seed = []; }
  add(x, y, r, c, sd) {
    const P = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
    for (const [u, v] of P) { this.pos.push(x + u * r, y + v * r, 0); this.uv.push(u * 0.5 + 0.5, v * 0.5 + 0.5); this.col.push(...c); this.seed.push(sd); }
  }
  get empty() { return !this.pos.length; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute(this.seed, 1));
    return g;
  }
}
const BULBS = [[1.0, 0.12, 0.08], [0.15, 0.9, 0.3], [1.0, 0.62, 0.15], [0.25, 0.45, 1.0], [1.0, 0.85, 0.6]];
function lightMaterial(uTime, gain) {
  const m = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending });
  const sd = attribute('aSeed', 'float');
  const r = uv().sub(0.5).length().mul(2.0);
  const tw = sin(uTime.mul(sd.mul(2.5).add(0.8)).add(sd.mul(60.0))).mul(0.5).add(0.5);
  const core = smoothstep(0.4, 0.1, r);
  const halo = smoothstep(1.0, 0.0, r).pow(2.5).mul(0.5);
  m.colorNode = attribute('aCol', 'vec3').mul(tw.mul(0.75).add(0.25)).mul(gain);
  m.opacityNode = clamp(core.add(halo), 0, 1);
  return m;
}

// Chimney smoke: one quad per plume, rising and bending downwind (TSL noise)
function smokeGeometry(list) {
  const pos = [], uvs = [], seed = [];
  for (const [x, y, s, r] of list) {
    const w = 0.55 * s, h = 1.7 * s, x0 = x - w * 0.22, y0 = y - 0.02 * s;
    const P = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0], [x0 + w, y0 + h], [x0, y0 + h]];
    const U = [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]];
    P.forEach(([px, py], i) => { pos.push(px, py, 0); uvs.push(...U[i]); seed.push(r); });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
  return g;
}
function smokeMaterial(uTime, li) {
  const m = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true });
  const sd = attribute('aSeed', 'float');
  const q = uv();
  const v = q.y;
  // plume centre leans downwind (+x) as it rises, with a slow sway
  const sway = sin(uTime.mul(0.4).add(sd.mul(20.0))).mul(0.04).mul(v);
  const cx = float(0.22).add(pow(v, 1.6).mul(0.6)).add(sway);
  const width = mix(0.035, 0.24, pow(v, 0.8));
  const n = mx_noise_float(vec3(q.x.mul(3.0), v.mul(3.5).sub(uTime.mul(0.35)), sd.mul(9.0).add(uTime.mul(0.05))))
    .mul(0.5).add(mx_noise_float(vec3(q.x.mul(7.0), v.mul(8.0).sub(uTime.mul(0.7)), sd.mul(5.0))).mul(0.25));
  const dx = abs(q.x.sub(cx)).div(width);
  const body = smoothstep(1.0, 0.2, dx.add(n.mul(0.6)));
  const fade = smoothstep(0.0, 0.06, v).mul(pow(float(1).sub(v), 1.4));
  m.colorNode = mix(vec3(0.62, 0.58, 0.55), vec3(0.42, 0.47, 0.58), smoothstep(0.0, 0.5, v)).mul(li === 0 ? 0.75 : 0.6);
  m.opacityNode = clamp(body.mul(fade).mul(li === 0 ? 0.32 : 0.42), 0, 1);
  return m;
}

export function buildVillage({ halfW, halfH, uTime, order }) {
  const group = new THREE.Group();
  const bottom = -halfH;
  const layers = [
    // far: small, foggy, many dim windows
    { seed: 11, base: bottom + halfH * 0.42, s: 0.6, color: 0x2b3446, snow: 0x46536a, win: 1.6, density: 1.25, trees: 0.35, hill: 0.12, church: 0.3 },
    // mid: the village proper
    { seed: 23, base: bottom + halfH * 0.22, s: 1.05, color: 0x121a28, snow: 0x334058, win: 3.2, density: 1.05, trees: 0.45, hill: 0.16, church: -0.42 },
    // near: big dark pines and a couple of cottages framing the bottom edge
    { seed: 37, base: bottom + halfH * 0.02, s: 1.6, color: 0x05070d, snow: 0x1d2536, win: 3.8, density: 0.55, trees: 0.7, hill: 0.2, church: null },
  ];
  const out = [];
  layers.forEach((L, li) => {
    const r = rng(L.seed);
    const sil = [], snow = [], wins = new WindowBatch(), smoke = [], bulbs = new LightBatch();
    const s = L.s;
    // rolling hill profile
    const hillY = (x) => L.base + L.hill * s * (Math.sin(x * 0.37 + L.seed) * 0.8 + Math.sin(x * 0.83 + L.seed * 2.1) * 0.4);
    const x0 = -halfW - 1.5, x1 = halfW + 1.5, N = 80;
    const hill = [];
    for (let i = 0; i <= N; i++) { const x = x0 + ((x1 - x0) * i) / N; hill.push([x, hillY(x)]); }
    sil.push(poly([[x0, bottom - 1], ...hill, [x1, bottom - 1]]));
    // snow line on the hill crest
    const crest = [];
    for (let i = 0; i <= N; i++) { const [x, y] = hill[i]; crest.push([x, y + 0.012 * s]); }
    for (let i = N; i >= 0; i--) { const [x, y] = hill[i]; crest.push([x, y - 0.03 * s]); }
    snow.push(poly(crest));

    const house = (cx, w, h, roofH, gy) => {
      const xl = cx - w / 2, xr = cx + w / 2, eave = gy + h, ov = 0.06 * w;
      sil.push(poly([[xl, gy - 0.2 * s], [xr, gy - 0.2 * s], [xr, eave], [xr + ov, eave], [cx, eave + roofH], [xl - ov, eave], [xl, eave]]));
      // chimney
      if (r() < 0.7) {
        const chx = cx + (r() < 0.5 ? -1 : 1) * w * (0.18 + r() * 0.12), cw = 0.07 * s + w * 0.05;
        const top = eave + roofH * (1 - Math.abs(chx - cx) / (w / 2 + ov)) + 0.12 * s;
        sil.push(poly([[chx - cw / 2, eave], [chx + cw / 2, eave], [chx + cw / 2, top], [chx - cw / 2, top]]));
        if (li < 2 && r() < 0.55) smoke.push([chx, top, s, r()]);
        snow.push(poly([[chx - cw / 2 - 0.006, top], [chx + cw / 2 + 0.006, top], [chx + cw / 2, top + 0.018 * s], [chx - cw / 2, top + 0.018 * s]]));
      }
      // snow on both roof slopes
      const t = 0.035 * s;
      snow.push(poly([[xl - ov, eave], [cx, eave + roofH], [cx, eave + roofH + t], [xl - ov - 0.01, eave + t * 0.6]]));
      snow.push(poly([[xr + ov, eave], [xr + ov + 0.01, eave + t * 0.6], [cx, eave + roofH + t], [cx, eave + roofH]]));
      // string lights along the eave
      if (li > 0 && r() < 0.4) {
        const n = Math.max(4, Math.round((w + 2 * ov) / (0.09 * s))), c0 = Math.floor(r() * 5);
        for (let k = 0; k <= n; k++) {
          const u = k / n, bx = xl - ov + (w + 2 * ov) * u;
          const by = eave - 0.012 * s - 0.02 * s * Math.abs(Math.sin(u * Math.PI * 3));
          bulbs.add(bx, by, 0.045 * s, BULBS[(c0 + k) % 5], r());
        }
      }
      // windows: one or two floors
      const floors = h > 0.5 * s ? 2 : 1, cols = Math.max(1, Math.round(w / (0.24 * s)));
      const ww = Math.min(0.1 * s, (w / cols) * 0.45), wh = ww * 1.3;
      for (let f = 0; f < floors; f++) {
        for (let c = 0; c < cols; c++) {
          if (r() < 0.32) continue;                          // some rooms are dark
          const wx = xl + (w * (c + 0.5)) / cols - ww / 2;
          const wy = gy + h * (floors === 1 ? 0.35 : f === 0 ? 0.18 : 0.6);
          wins.win(wx, wy, ww, wh, r(), li > 0);
        }
      }
      // attic round window
      if (roofH > 0.18 * s && r() < 0.4) { const a = 0.04 * s; wins.win(cx - a / 2, eave + roofH * 0.3, a, a, r(), false); }
      // door light
      if (li > 0 && r() < 0.35) { const dw = ww * 0.9; wins.quad(cx - dw / 2, gy, cx + dw / 2, gy + wh * 1.4, r()); }
    };

    const church = (cx, gy) => {
      const w = 0.62 * s, h = 0.6 * s, tw = 0.24 * s, th = 1.25 * s;
      house(cx + 0.25 * s, w, h, 0.32 * s, gy);
      const tx = cx - 0.12 * s;
      sil.push(poly([[tx - tw / 2, gy - 0.2 * s], [tx + tw / 2, gy - 0.2 * s], [tx + tw / 2, gy + th], [tx, gy + th + 0.7 * s], [tx - tw / 2, gy + th]]));
      sil.push(poly([[tx - 0.008 * s, gy + th + 0.65 * s], [tx + 0.008 * s, gy + th + 0.65 * s], [tx + 0.008 * s, gy + th + 0.86 * s], [tx - 0.008 * s, gy + th + 0.86 * s]]));
      sil.push(poly([[tx - 0.05 * s, gy + th + 0.79 * s], [tx + 0.05 * s, gy + th + 0.79 * s], [tx + 0.05 * s, gy + th + 0.805 * s], [tx - 0.05 * s, gy + th + 0.805 * s]]));
      snow.push(poly([[tx - tw / 2, gy + th], [tx, gy + th + 0.7 * s], [tx, gy + th + 0.73 * s], [tx - tw / 2 - 0.01, gy + th + 0.02 * s]]));
      // belfry + tall arched windows, brightly lit
      wins.win(tx - 0.045 * s, gy + th * 0.72, 0.09 * s, 0.16 * s, 0.9, false);
      wins.win(tx - 0.035 * s, gy + th * 0.3, 0.07 * s, 0.2 * s, 0.4, false);
    };

    const pine = (cx, gy, hgt) => {
      const tiers = 4, w = hgt * 0.42;
      sil.push(poly([[cx - 0.025 * s, gy - 0.1 * s], [cx + 0.025 * s, gy - 0.1 * s], [cx + 0.025 * s, gy + hgt * 0.15], [cx - 0.025 * s, gy + hgt * 0.15]]));
      for (let k = 0; k < tiers; k++) {
        const y0 = gy + hgt * (0.1 + k * 0.2), y1 = gy + hgt * (0.45 + k * 0.18), ww = w * (1 - k * 0.2);
        sil.push(path([['M', cx - ww / 2, y0], ['Q', cx - ww * 0.15, y0 + 0.03 * s, cx, y0 + 0.01 * s], ['Q', cx + ww * 0.15, y0 + 0.03 * s, cx + ww / 2, y0], ['L', cx, Math.min(y1, gy + hgt)]]));
        snow.push(path([['M', cx - ww * 0.32, y0 + (y1 - y0) * 0.28], ['L', cx, Math.min(y1, gy + hgt)], ['L', cx + ww * 0.12, y0 + (y1 - y0) * 0.55], ['Q', cx - ww * 0.05, y0 + (y1 - y0) * 0.5, cx - ww * 0.32, y0 + (y1 - y0) * 0.28]]));
      }
    };

    const bigTree = (cx, gy) => {
      const hgt = 2.1 * s;
      pine(cx, gy, hgt);
      // spiral garland of bulbs
      const N = 46;
      for (let k = 0; k < N; k++) {
        const u = k / N, y = gy + hgt * (0.14 + u * 0.8), half = hgt * 0.42 * 0.5 * (1 - u * 0.92);
        const a = u * Math.PI * 2 * 4.2;
        if (Math.cos(a) < -0.35) continue;                      // bulbs behind the tree are hidden
        bulbs.add(cx + Math.sin(a) * half * 0.92, y - Math.cos(a) * 0.02 * s, 0.06 * s, BULBS[k % 5], r());
      }
      // star
      const st = [], R1 = 0.09 * s, R2 = 0.038 * s, sy = gy + hgt + 0.04 * s;
      for (let k = 0; k < 10; k++) { const a = Math.PI / 2 + (k * Math.PI) / 5, rr = k % 2 ? R2 : R1; st.push([cx + Math.cos(a) * rr, sy + Math.sin(a) * rr]); }
      wins.pos.push(...st.flatMap((p, k) => { const q = st[(k + 1) % 10]; return [cx, sy, 0, p[0], p[1], 0, q[0], q[1], 0]; }));
      for (let k = 0; k < 30; k++) wins.seed.push(0.97);
      bulbs.add(cx, sy, 0.22 * s, [1.0, 0.75, 0.3], 0.5);
    };
    const treeX = li === 1 ? halfW * 0.12 : null;
    let treeDone = treeX == null;

    // populate
    let x = x0 + r() * 0.5;
    const churchX = L.church == null ? null : L.church * halfW;
    let churchDone = churchX == null;
    while (x < x1) {
      if (!churchDone && x > churchX - 0.4 * s) { church(churchX, hillY(churchX)); churchDone = true; x = churchX + 0.75 * s; continue; }
      if (!treeDone && x > treeX - 0.5 * s) { bigTree(treeX, hillY(treeX) - 0.02 * s); treeDone = true; x = treeX + 0.55 * s; continue; }
      const roll = r();
      if (roll < L.trees) {
        const h = (0.45 + r() * 0.55) * s * (li === 2 ? 1.4 : 1);
        pine(x, hillY(x) - 0.02 * s, h);
        x += h * 0.32 + r() * 0.15 * s;
      } else {
        const w = (0.42 + r() * 0.4) * s, h = (0.3 + r() * 0.32) * s, roofH = (0.18 + r() * 0.2) * s;
        const cx = x + w / 2;
        house(cx, w, h, roofH, Math.min(hillY(cx - w / 2), hillY(cx + w / 2)));
        x += w + (0.05 + r() * 0.35) * s / L.density;
      }
      // near layer: leave the centre open so the sky stays clear
      if (li === 2 && x > -halfW * 0.45 && x < halfW * 0.5) x = halfW * 0.5 + r() * 0.4;
    }

    const baseOrder = order + li * 10;
    const silMat = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true });
    silMat.colorNode = uniform(new THREE.Color(L.color));
    const snowMat = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true });
    snowMat.colorNode = uniform(new THREE.Color(L.snow));
    const winMat = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true });
    const seed = attribute('aSeed', 'float');
    // warm candle/hearth light: slow flicker, a few cooler TV-ish windows
    const flick = sin(uTime.mul(seed.mul(3.0).add(1.3)).add(seed.mul(40.0))).mul(0.08)
      .add(sin(uTime.mul(seed.mul(11.0).add(6.0)).add(seed.mul(13.0))).mul(0.05)).add(0.9);
    const warm = mix(vec3(1.0, 0.52, 0.18), vec3(1.0, 0.74, 0.42), hash(seed.mul(91.0)));
    winMat.colorNode = warm.mul(flick).mul(float(L.win));

    const add = (geo, mat, ro) => { const m = new THREE.Mesh(geo, mat); m.renderOrder = baseOrder + ro; m.frustumCulled = false; group.add(m); return m; };
    if (smoke.length) add(smokeGeometry(smoke), smokeMaterial(uTime, li), -1);
    add(merge(sil), silMat, 0);
    add(merge(snow), snowMat, 1);
    add(wins.geometry(), winMat, 2);
    if (!bulbs.empty) add(bulbs.geometry(), lightMaterial(uTime, li === 1 ? 3.0 : 3.6), 3);
    out.push({ order: baseOrder, top: L.base });
  });
  return { group, layers: out };
}
