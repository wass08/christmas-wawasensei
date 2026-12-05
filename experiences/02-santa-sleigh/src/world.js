// World: sky dome + moon, height fog with moon in-scattering, terrain, the village
// (instanced houses with procedural lit windows, snowy roofs, chimneys), pines, church,
// the big Christmas tree, chimney smoke, cloud banks and falling snow.
import * as THREE from 'three/webgpu';
import {
  uniform, vec2, vec3, vec4, float, mix, smoothstep, length, exp, normalize, dot, max, pow, clamp, abs, floor, fract,
  sin, cos, hash, positionWorld, positionGeometry, normalGeometry, normalWorld, cameraPosition, attribute, instanceIndex,
  mx_noise_float, uv, fog, step, select, instancedBufferAttribute,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const MOON_DIR = new THREE.Vector3(0.5, 0.2, -1).normalize();

// ---------------------------------------------------------------------------
// small deterministic helpers
// ---------------------------------------------------------------------------
export function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function vnoise(x, z) {
  const h = (i, j) => { const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return s - Math.floor(s); };
  const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  return (h(xi, zi) * (1 - u) + h(xi + 1, zi) * u) * (1 - v) + (h(xi, zi + 1) * (1 - u) + h(xi + 1, zi + 1) * u) * v;
}
const fbm2 = (x, z) => vnoise(x, z) * 0.5 + vnoise(x * 2.1, z * 2.1) * 0.25 + vnoise(x * 4.3, z * 4.3) * 0.125;

// Ground height: a flat-ish valley for the village, hills rising behind and to the sides.
export function groundY(x, z) {
  const back = THREE.MathUtils.smoothstep(-z, 95, 190) * 26;
  const side = THREE.MathUtils.smoothstep(Math.abs(x), 55, 120) * 16;
  return (fbm2(x * 0.03, z * 0.03) - 0.45) * 2.2 + back * (0.6 + fbm2(x * 0.02 + 7, 3.1) * 0.8) + side;
}

const fbm3 = (p) => mx_noise_float(p).mul(0.5)
  .add(mx_noise_float(p.mul(2.03).add(vec3(17.1, 3.3, 1.7))).mul(0.25))
  .add(mx_noise_float(p.mul(4.11).add(vec3(-5.2, 9.1, 4.4))).mul(0.125));

export function createWorld({ scene, uTime }) {
  const moonDir = uniform(MOON_DIR.clone());

  // --------------------------------------------------------------- fog + sky colour model
  // One colour function shared by the fog and the sky dome, so geometry melts into the sky.
  const skyColor = (dir) => {
    const up = dir.y;
    const mu = max(dot(dir, moonDir), 0.0);
    const horizon = vec3(0.06, 0.072, 0.11);
    const zenith = vec3(0.012, 0.022, 0.05);
    let c = mix(horizon, zenith, smoothstep(-0.02, 0.55, up));
    c = c.add(vec3(0.75, 0.38, 0.16).mul(exp(abs(up).mul(-9.0))).mul(0.16));         // warm village glow on the horizon
    c = c.add(vec3(0.55, 0.6, 0.72).mul(pow(mu, 10.0).mul(0.3).add(pow(mu, 64.0).mul(0.6))));   // moon halo / in-scatter
    return c;
  };
  const viewDir = normalize(positionWorld.sub(cameraPosition));
  {
    const dist = length(positionWorld.sub(cameraPosition));
    const h = positionWorld.y;
    const n = fbm3(positionWorld.mul(vec3(0.025, 0.06, 0.025)).add(vec3(uTime.mul(0.15), 0, uTime.mul(0.05)))).mul(0.6).add(1.0);
    const dens = float(0.0072).mul(exp(max(h, 0.0).mul(-0.06))).mul(n);
    const factor = clamp(float(1).sub(exp(dens.mul(dist).negate())), 0, 1);
    scene.fogNode = fog(skyColor(viewDir).add(vec3(0.9, 0.45, 0.18).mul(exp(max(h, 0).mul(-0.25))).mul(0.06)), factor);
  }

  // --------------------------------------------------------------- sky dome
  {
    const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
    const dir = normalize(positionWorld.sub(cameraPosition));
    let c = skyColor(dir);
    // stars
    const sd = dir.mul(220.0), cell = floor(sd), f = fract(sd).sub(0.5);
    const h = hash(cell.x.add(cell.y.mul(157.0)).add(cell.z.mul(113.0)));
    const star = smoothstep(0.3, 0.0, length(f)).mul(step(0.993, h)).mul(smoothstep(0.08, 0.5, dir.y));
    c = c.add(vec3(0.8, 0.85, 1.0).mul(star).mul(sin(uTime.mul(h.mul(4.0).add(1.0)).add(h.mul(80.0))).mul(0.35).add(0.75)).mul(1.4));
    // moon disc with maria
    const mu = dot(dir, moonDir), R = 0.042;
    const ang = (() => { const d = dir.sub(moonDir.mul(mu)); return length(d); })();
    const disc = smoothstep(R, R * 0.93, ang).mul(step(0.0, mu));
    const tang = normalize(vec3(moonDir.z.negate(), 0, moonDir.x)), bit = normalize(tang.cross(moonDir).negate());
    const mp = vec2(dot(dir, tang), dot(dir, bit)).div(R);
    const maria = fbm3(vec3(mp.mul(1.7), 2.0)).mul(0.5).add(0.5);
    const limb = float(1).sub(pow(clamp(ang.div(R), 0, 1), 4.0).mul(0.25));
    const moon = mix(vec3(1.0, 0.97, 0.88), vec3(0.7, 0.7, 0.68), smoothstep(0.42, 0.7, maria)).mul(limb).mul(2.2);
    c = mix(c, moon, disc);
    // high cloud bands drifting across, veiling the moon a little
    const cp = dir.xz.div(max(dir.y, 0.04)).mul(0.35);
    const cl = smoothstep(0.0, 0.6, fbm3(vec3(cp.x.add(uTime.mul(0.006)), cp.y, uTime.mul(0.004)))).mul(smoothstep(0.0, 0.12, dir.y));
    const cloudCol = skyColor(dir).mul(1.3).add(vec3(0.6, 0.62, 0.7).mul(pow(max(mu, 0), 18.0)).mul(0.8));
    c = mix(c, cloudCol, cl.mul(0.85));
    mat.colorNode = c;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(900, 48, 24), mat);
    dome.frustumCulled = false; dome.renderOrder = -10;
    scene.add(dome);
  }

  // --------------------------------------------------------------- lights
  const moonLight = new THREE.DirectionalLight(0xb9c8ff, 1.6);
  moonLight.position.copy(MOON_DIR).multiplyScalar(120);
  scene.add(moonLight, moonLight.target);
  scene.add(new THREE.HemisphereLight(0x22324f, 0x3a2414, 0.55));

  // --------------------------------------------------------------- terrain
  {
    const g = new THREE.PlaneGeometry(520, 420, 260, 210);
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0, -110);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, groundY(p.getX(i), p.getZ(i)));
    g.computeVertexNormals();
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0 });
    // snow: cool base, a whisper of glitter that twinkles with the view
    const gl = hash(floor(positionWorld.mul(9.0)).dot(vec3(1, 57, 113)));
    const glint = step(0.996, gl).mul(pow(max(dot(normalize(cameraPosition.sub(positionWorld)).add(vec3(MOON_DIR)).normalize(), normalWorld), 0), 6.0));
    m.colorNode = vec3(0.5, 0.56, 0.68);
    m.emissiveNode = vec3(0.7, 0.8, 1.0).mul(glint).mul(1.5);
    const terrain = new THREE.Mesh(g, m);
    scene.add(terrain);
  }

  // --------------------------------------------------------------- village
  const village = buildVillage({ scene, uTime });

  // --------------------------------------------------------------- cloud banks (sorted sprites)
  const clouds = [];
  {
    const r = rng(77);
    for (let i = 0; i < 46; i++) {
      const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false });
      const seed = r() * 100;
      const q = uv().sub(0.5).mul(2.0);
      const n = fbm3(vec3(q.mul(1.4), float(seed).add(uTime.mul(0.03))));
      const blob = smoothstep(1.0, 0.15, length(q.mul(vec2(1.0, 1.7))).add(n.mul(0.55)));
      const lit = smoothstep(-0.4, 0.8, q.x.mul(0.6).add(q.y.mul(0.8)).add(n));      // moon side brighter
      m.colorNode = mix(vec3(0.12, 0.14, 0.2), vec3(0.42, 0.45, 0.55), lit);
      m.opacityNode = blob.mul(0.42);
      const s = new THREE.Sprite(m);
      const low = i < 12;
      const x = (r() * 2 - 1) * 75, z = low ? -15 - r() * 80 : 10 - r() * 130;
      const y = low ? groundY(x, z) + 2 + r() * 3 : 12 + r() * 20;
      const size = low ? 22 + r() * 18 : 16 + r() * 22;
      s.position.set(x, y, z);
      s.scale.set(size, size * (low ? 0.35 : 0.55), 1);
      s.userData = { vx: 0.25 + r() * 0.5, x0: x };
      scene.add(s); clouds.push(s);
    }
  }

  // --------------------------------------------------------------- snow
  {
    const N = 2600;
    const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false });
    const i = float(instanceIndex);
    const h1 = hash(i.mul(1.13)), h2 = hash(i.mul(2.71).add(4.0)), h3 = hash(i.mul(3.97).add(9.0)), h4 = hash(i.mul(5.3).add(2.0));
    const box = vec3(90, 34, 70), base = vec3(-45, 0, -50);
    const fall = mix(0.8, 1.6, h4);
    const px = fract(h1.add(uTime.mul(0.004).mul(h4))).mul(box.x).add(base.x).add(sin(uTime.mul(0.7).add(h3.mul(40))).mul(0.4));
    const py = fract(h2.sub(uTime.mul(fall).div(box.y))).mul(box.y).add(base.y);
    const pz = h3.mul(box.z).add(base.z).add(cos(uTime.mul(0.5).add(h1.mul(30))).mul(0.4));
    m.positionNode = vec3(px, py, pz);
    m.scaleNode = mix(0.05, 0.11, h4);
    const rr = length(uv().sub(0.5));
    m.colorNode = vec3(0.85, 0.88, 0.96);
    m.opacityNode = smoothstep(0.5, 0.0, rr).mul(0.8);
    const snow = new THREE.Sprite(m);
    snow.count = N; snow.frustumCulled = false;
    scene.add(snow);
  }

  return {
    village,
    update(t, dt) {
      for (const c of clouds) { c.position.x += c.userData.vx * dt; if (c.position.x > 85) c.position.x -= 170; }
    },
  };
}

// ===========================================================================
// Village
// ===========================================================================
function gableGeometry() {
  // unit gable roof: x in [-0.5, 0.5], z in [-0.5, 0.5], eave y = 0, ridge y = 1 at x = 0
  const v = [
    -0.5, 0, -0.5, 0, 1, -0.5, 0.5, 0, -0.5,   // back gable
    -0.5, 0, 0.5, 0.5, 0, 0.5, 0, 1, 0.5,      // front gable
    -0.5, 0, -0.5, -0.5, 0, 0.5, 0, 1, 0.5, -0.5, 0, -0.5, 0, 1, 0.5, 0, 1, -0.5,  // left slope
    0.5, 0, -0.5, 0, 1, -0.5, 0, 1, 0.5, 0.5, 0, -0.5, 0, 1, 0.5, 0.5, 0, 0.5,    // right slope
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function pineGeometry() {
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.08, 0.12, 0.6, 6); trunk.translate(0, 0.3, 0); parts.push(trunk);
  const tiers = [[0.62, 0.95, 0.35], [0.5, 0.8, 0.75], [0.36, 0.7, 1.12], [0.22, 0.55, 1.45]];
  for (const [r, h, y] of tiers) { const c = new THREE.ConeGeometry(r, h, 8, 1); c.translate(0, y + h / 2 - 0.15, 0); parts.push(c); }
  return mergeGeometries(parts.map((p) => p.toNonIndexed()));
}

function buildVillage({ scene, uTime }) {
  const r = rng(2026);
  const houses = [];
  const occupied = [];
  const free = (x, z, rad) => occupied.every(([ox, oz, or]) => Math.hypot(x - ox, z - oz) > rad + or);
  // keep a plaza clear for the tree, and the church spot
  const PLAZA = [5, -30], CHURCH = [-15, -50];
  occupied.push([PLAZA[0], PLAZA[1], 7], [CHURCH[0], CHURCH[1], 9]);
  // streets: a few winding lines through the valley
  const streets = [
    (u) => [u * 70 - 35, -22 + Math.sin(u * 5) * 4],
    (u) => [u * 80 - 40, -42 + Math.sin(u * 4 + 1) * 5],
    (u) => [u * 90 - 45, -66 + Math.sin(u * 3 + 2) * 6],
    (u) => [u * 60 - 30, -88 + Math.sin(u * 6) * 4],
    (u) => [Math.sin(u * 3) * 6 + 2, -8 - u * 85],
    (u) => [u * 40 + 12, -8 + Math.sin(u * 4) * 3],
    (u) => [-u * 40 - 12, -6 + Math.sin(u * 5) * 3],
  ];
  for (const st of streets) {
    for (let k = 0; k < 160; k++) {
      const u = r();
      const [sx, sz] = st(u);
      const side = r() < 0.5 ? -1 : 1;
      const w = 4 + r() * 3.5, d = 4.5 + r() * 3.5, h = 3 + r() * 3.2;
      const off = 4 + Math.max(w, d) * 0.5 + r() * 2;
      const x = sx + side * off * 0.3, z = sz + side * off;
      const rad = Math.max(w, d) * 0.62;
      if (Math.abs(x) > 62 || !free(x, z, rad)) continue;
      occupied.push([x, z, rad]);
      const yaw = (r() < 0.5 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.25;
      houses.push({ x, z, w, d, h, yaw, roof: 1.6 + r() * 2.2, y: groundY(x, z) - 0.3, chimney: r() < 0.75, hue: r() });
      if (houses.length > 190) break;
    }
  }

  const n = houses.length;
  const walls = new THREE.BoxGeometry(1, 1, 1); walls.translate(0, 0.5, 0);
  const aSize = new Float32Array(n * 3), aSeed = new Float32Array(n);
  houses.forEach((hh, i) => { aSize.set([hh.w, hh.h, hh.d], i * 3); aSeed[i] = r(); });
  walls.setAttribute('aSize', new THREE.InstancedBufferAttribute(aSize, 3));
  walls.setAttribute('aHouse', new THREE.InstancedBufferAttribute(aSeed, 1));

  // walls: dark timber/plaster tones, procedural windows (warm, some dark, gentle flicker)
  const wallMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.92 });
  {
    const S = attribute('aSize', 'vec3'), hs = attribute('aHouse', 'float');
    const p = positionGeometry, nrm = normalGeometry;
    const onX = abs(nrm.x).greaterThan(0.5);
    const u = select(onX, p.z.mul(S.z), p.x.mul(S.x));
    const faceLen = select(onX, S.z, S.x);
    const my = p.y.mul(S.y);
    const spacing = float(1.75);
    const cells = max(floor(faceLen.div(spacing)), 1.0);
    const margin = faceLen.sub(cells.mul(spacing)).mul(0.5);
    const uu = u.add(faceLen.mul(0.5)).sub(margin).div(spacing);
    const fu = fract(uu), cu = floor(uu);
    const fl = my.sub(0.8).div(2.5), fy = fract(fl), cf = floor(fl);
    const inCol = step(0.0, uu).mul(step(uu, cells));
    const inRow = step(0.0, fl).mul(step(my, S.y.sub(0.6)));
    const side = abs(nrm.y).lessThan(0.5);
    const win = smoothstep(0.24, 0.21, abs(fu.sub(0.5))).mul(smoothstep(0.0, 0.03, fy)).mul(smoothstep(0.5, 0.47, fy));
    const frame = smoothstep(0.3, 0.27, abs(fu.sub(0.5))).mul(smoothstep(-0.05, 0.0, fy)).mul(smoothstep(0.56, 0.52, fy));
    const mull = smoothstep(0.012, 0.0, abs(fu.sub(0.5))).max(smoothstep(0.012, 0.0, abs(fy.sub(0.25))));
    const face = select(onX, nrm.x.sign(), nrm.z.sign().mul(2.0));
    const cellSeed = hash(hs.mul(911.0).add(cu.mul(17.0)).add(cf.mul(59.0)).add(face.mul(7.0)));
    const lit = step(0.3, cellSeed);
    const mask = win.mul(inCol).mul(inRow).mul(select(side, 1.0, 0.0));
    const fmask = frame.mul(inCol).mul(inRow).mul(select(side, 1.0, 0.0));
    const flick = sin(uTime.mul(cellSeed.mul(3.0).add(1.5)).add(cellSeed.mul(50.0))).mul(0.06).add(sin(uTime.mul(9.0).add(cellSeed.mul(20.0))).mul(0.03)).add(0.92);
    const warm = mix(vec3(1.0, 0.45, 0.14), vec3(1.0, 0.7, 0.38), hash(cellSeed.mul(77.0)));
    const glow = warm.mul(lit).mul(flick).mul(float(1).sub(mull.mul(0.9))).mul(5.5);
    const tone = mix(mix(vec3(0.16, 0.08, 0.06), vec3(0.09, 0.1, 0.12), smoothstep(0.3, 0.6, hs)), vec3(0.22, 0.19, 0.16), smoothstep(0.75, 0.95, hs));
    // half-timbering hint: dark beams every ~1.2 m on some houses
    const beams = step(0.55, hs).mul(smoothstep(0.03, 0.0, abs(fract(my.div(1.25)).sub(0.5)).sub(0.47)));
    wallMat.colorNode = mix(mix(tone, tone.mul(0.35), beams), vec3(0.03, 0.02, 0.02), fmask).mul(float(1).sub(mask));
    wallMat.emissiveNode = glow.mul(mask);
  }
  const wallMesh = new THREE.InstancedMesh(walls, wallMat, n);

  // roofs: snow on the slopes, dark timber on the gable ends
  const roofGeo = gableGeometry();
  const roofMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.85, side: THREE.DoubleSide });
  {
    const slope = smoothstep(0.2, 0.45, abs(normalGeometry.y).add(abs(normalGeometry.x).mul(0.3)));
    const drift = mx_noise_float(positionWorld.mul(0.9)).mul(0.5).add(0.5);
    roofMat.colorNode = mix(vec3(0.08, 0.05, 0.04), mix(vec3(0.55, 0.6, 0.72), vec3(0.42, 0.47, 0.58), drift.mul(0.5)), slope);
  }
  const roofMesh = new THREE.InstancedMesh(roofGeo, roofMat, n);

  const chimGeo = new THREE.BoxGeometry(1, 1, 1); chimGeo.translate(0, 0.5, 0);
  const chimMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.95 });
  chimMat.colorNode = mix(vec3(0.09, 0.05, 0.04), vec3(0.55, 0.6, 0.72), smoothstep(0.9, 0.98, positionGeometry.y).mul(step(0.5, normalGeometry.y)));
  const chimneys = houses.filter((h) => h.chimney);
  const chimMesh = new THREE.InstancedMesh(chimGeo, chimMat, chimneys.length);

  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), Sc = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
  const smokeSpots = [];
  houses.forEach((hh, i) => {
    Q.setFromAxisAngle(Y, hh.yaw);
    M.compose(P.set(hh.x, hh.y, hh.z), Q, Sc.set(hh.w, hh.h, hh.d)); wallMesh.setMatrixAt(i, M);
    M.compose(P.set(hh.x, hh.y + hh.h, hh.z), Q, Sc.set(hh.w * 1.16, hh.roof, hh.d * 1.1)); roofMesh.setMatrixAt(i, M);
  });
  chimneys.forEach((hh, i) => {
    const off = new THREE.Vector3(hh.w * 0.22 * (hh.hue < 0.5 ? -1 : 1), 0, hh.d * (hh.hue - 0.5) * 0.5).applyAxisAngle(Y, hh.yaw);
    const ch = hh.roof * (1 - 0.44) + 1.1;
    Q.setFromAxisAngle(Y, hh.yaw);
    M.compose(P.set(hh.x + off.x, hh.y + hh.h, hh.z + off.z), Q, Sc.set(0.6, ch, 0.6)); chimMesh.setMatrixAt(i, M);
    if (i % 2 === 0) smokeSpots.push([hh.x + off.x, hh.y + hh.h + ch, hh.z + off.z]);
  });
  scene.add(wallMesh, roofMesh, chimMesh);

  // ---- pines: around the village and up the hills
  const pines = [];
  for (let k = 0; k < 2600 && pines.length < 650; k++) {
    const x = (r() * 2 - 1) * 140, z = 22 - r() * 200;
    const inVillage = Math.abs(x) < 58 && z < -2 && z > -98;
    if (inVillage && r() < 0.85) continue;
    if (!free(x, z, 1.2)) continue;
    if (Math.abs(x) < 16 && z > 4) continue;                 // keep the foreground open
    const s = 3 + r() * 5 + (inVillage ? 0 : r() * 3);
    pines.push([x, groundY(x, z) - 0.3, z, s, r() * Math.PI]);
  }
  const pineMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
  {
    const up = smoothstep(0.35, 0.75, normalGeometry.y.add(mx_noise_float(positionGeometry.mul(9.0)).mul(0.35)));
    pineMat.colorNode = mix(vec3(0.02, 0.05, 0.04), vec3(0.5, 0.56, 0.68), up.mul(step(0.5, positionGeometry.y)));
  }
  const pineMesh = new THREE.InstancedMesh(pineGeometry(), pineMat, pines.length);
  pines.forEach(([x, y, z, s, a], i) => { Q.setFromAxisAngle(Y, a); M.compose(P.set(x, y, z), Q, Sc.set(s * 0.9, s, s * 0.9)); pineMesh.setMatrixAt(i, M); });
  scene.add(pineMesh);

  // ---- church with a lit steeple
  {
    const [cx, cz] = CHURCH, gy = groundY(cx, cz) - 0.3;
    const g = new THREE.Group(); g.position.set(cx, gy, cz); g.rotation.y = 0.25;
    const stone = new THREE.MeshStandardNodeMaterial({ roughness: 0.95 }); stone.colorNode = vec3(0.12, 0.12, 0.14);
    const nave = new THREE.Mesh(new THREE.BoxGeometry(7, 6, 13), stone); nave.position.set(0, 3, 0); g.add(nave);
    const nroof = new THREE.Mesh(gableGeometry(), roofMat); nroof.scale.set(7.8, 3.6, 13.6); nroof.position.y = 6; g.add(nroof);
    const tower = new THREE.Mesh(new THREE.BoxGeometry(3.6, 13, 3.6), stone); tower.position.set(0, 6.5, 7.2); g.add(tower);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(2.7, 8, 4), roofMat); spire.position.set(0, 17, 7.2); spire.rotation.y = Math.PI / 4; g.add(spire);
    const glass = new THREE.MeshBasicNodeMaterial();
    glass.colorNode = mix(vec3(1.0, 0.55, 0.2), vec3(1.0, 0.25, 0.12), step(0.5, fract(positionGeometry.y.mul(3.0)))).mul(4.0);
    const winGeo = new THREE.PlaneGeometry(0.9, 2.4);
    for (let k = 0; k < 4; k++) for (const sx of [-1, 1]) {
      const w = new THREE.Mesh(winGeo, glass); w.position.set(sx * 3.52, 3.4, -4 + k * 2.6); w.rotation.y = sx * Math.PI / 2; g.add(w);
    }
    const belfry = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 2.0), glass); belfry.position.set(0, 10.5, 9.02); g.add(belfry);
    const belfry2 = belfry.clone(); belfry2.position.set(1.82, 10.5, 7.2); belfry2.rotation.y = Math.PI / 2; g.add(belfry2);
    const belfry3 = belfry2.clone(); belfry3.position.x = -1.82; belfry3.rotation.y = -Math.PI / 2; g.add(belfry3);
    scene.add(g);
    const l = new THREE.PointLight(0xff9a4a, 60, 26, 2); l.position.set(cx, gy + 4, cz + 2); scene.add(l);
  }

  // ---- the big Christmas tree on the plaza, with twinkling bulbs and a star
  const bigTree = new THREE.Group();
  {
    const [tx, tz] = PLAZA, gy = groundY(tx, tz) - 0.3, H = 9;   // pine geometry is ~2 units tall -> 18 m
    bigTree.position.set(tx, gy, tz);
    const t = new THREE.Mesh(pineGeometry(), pineMat); t.scale.set(H * 0.55, H, H * 0.55); bigTree.add(t);
    const N = 220, bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.2, 8, 6), new THREE.MeshBasicNodeMaterial(), N);
    const cols = new Float32Array(N * 3), seeds = new Float32Array(N);
    const pal = [[1, 0.1, 0.06], [0.1, 1, 0.3], [1, 0.6, 0.1], [0.2, 0.4, 1], [1, 0.85, 0.55]];
    for (let k = 0; k < N; k++) {
      const u = k / N, gyU = 0.3 + u * 1.62, y = H * gyU;
      // follow the tier profile: each cone tier is widest at its base
      const tier = [[0.2, 1.15, 0.62], [0.6, 1.4, 0.5], [0.97, 1.67, 0.36], [1.3, 1.85, 0.22]].filter(([a, b]) => gyU >= a && gyU <= b).map(([a, b, rr]) => rr * (1 - (gyU - a) / (b - a + 0.15))).reduce((m, v) => Math.max(m, v), 0.05);
      const rad = tier * H * 0.55 * (1.04 + r() * 0.05) + 0.12;
      const a = u * Math.PI * 2 * 11 + r() * 0.3;
      M.compose(P.set(Math.cos(a) * rad, y, Math.sin(a) * rad), Q.identity(), Sc.set(1, 1, 1)); bulbs.setMatrixAt(k, M);
      cols.set(pal[k % 5], k * 3); seeds[k] = r();
    }
    bulbs.geometry.setAttribute('aCol', new THREE.InstancedBufferAttribute(cols, 3));
    bulbs.geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    const sd = attribute('aSeed', 'float');
    bulbs.material.colorNode = attribute('aCol', 'vec3').mul(sin(uTime.mul(sd.mul(2.0).add(0.7)).add(sd.mul(60.0))).mul(0.5).add(0.6)).mul(7.0);
    bigTree.add(bulbs);
    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), new THREE.MeshBasicNodeMaterial());
    star.material.colorNode = vec3(1.0, 0.8, 0.4).mul(10.0); star.position.y = H * 2.02 + 0.3; star.scale.set(1, 1.4, 0.4);
    bigTree.add(star);
    const l = new THREE.PointLight(0xffb060, 90, 28, 2); l.position.set(0, 5, 0); bigTree.add(l);
    scene.add(bigTree);
  }

  // ---- warm light pools around the busiest streets (no shadows; windows + bloom do the rest)
  const lr = rng(5);
  for (let k = 0; k < 8; k++) {
    const hh = houses[Math.floor(lr() * houses.length)];
    const l = new THREE.PointLight(0xff8a3a, 40, 22, 2);
    l.position.set(hh.x + 2, hh.y + 2.5, hh.z + 3);
    scene.add(l);
  }

  // ---- chimney smoke: one instanced sprite batch, each puff rises, grows, drifts downwind, fades
  {
    const spots = smokeSpots.slice(0, 44), PER = 6, N = spots.length * PER;
    const base = new Float32Array(N * 4);
    spots.forEach((sp, i) => { for (let k = 0; k < PER; k++) base.set([...sp, k / PER + lr() * 0.04], (i * PER + k) * 4); });
    const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false });
    const b = instancedBufferAttribute(new THREE.InstancedBufferAttribute(base, 4));
    const u = fract(uTime.mul(0.11).add(b.w));
    m.positionNode = b.xyz.add(vec3(u.mul(u).mul(6.0).add(sin(uTime.mul(0.5).add(b.w.mul(9.0))).mul(0.3).mul(u)), u.mul(8.0), u.mul(-1.5)));
    m.scaleNode = u.mul(4.5).add(0.7);
    const q = uv().sub(0.5).mul(2.0);
    const n = fbm3(vec3(q.mul(1.5), b.w.mul(10.0).add(uTime.mul(0.2))));
    m.colorNode = vec3(0.3, 0.31, 0.36);
    m.opacityNode = smoothstep(1.0, 0.1, length(q).add(n.mul(0.5))).mul(0.2).mul(smoothstep(0.0, 0.08, u)).mul(pow(float(1).sub(u), 1.5));
    const smoke = new THREE.Sprite(m); smoke.count = N; smoke.frustumCulled = false;
    scene.add(smoke);
  }

  return {
    houses, bigTree,
    update() {},
  };
}
