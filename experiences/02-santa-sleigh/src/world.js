// World: sky dome + moon, height fog with moon in-scattering, terrain with trodden
// snowy streets and soft warm light spill, alpine village (4 distinct house archetypes,
// 3D windows/doors/roofs/string lights), snowy drooping pines, Gothic church, lush big
// Christmas tree plaza with lanterns, chimney smoke, cloud banks, and falling snow.
import * as THREE from 'three/webgpu';
import {
  uniform, vec2, vec3, float, mix, smoothstep, length, exp, normalize, dot, max, pow, clamp, abs, floor, fract,
  sin, cos, hash, positionWorld, normalWorld, cameraPosition,
  mx_noise_float, uv, fog, step, texture, instancedBufferAttribute, instanceIndex,
} from 'three/tsl';
import { buildHouses } from './world/houses.js';
import { buildPines } from './world/pines.js';
import { buildPlaza } from './world/plaza.js';
import { buildChurch } from './world/church.js';
import { buildGarlandsAndDecor } from './world/garlands.js';
import { createGroundMap, MAP_BOUNDS } from './world/groundMap.js';
import { rad as lrad, cyc as lcyc, drift as ldrift, LOOP_T } from './loopNodes.js';

export const MOON_DIR = new THREE.Vector3(0.5, 0.2, -1).normalize();

// ---------------------------------------------------------------------------
// small deterministic helpers
// ---------------------------------------------------------------------------
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function vnoise(x, z) {
  const h = (i, j) => {
    const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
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
    const n = fbm3(positionWorld.mul(vec3(0.025, 0.06, 0.025)).add(ldrift(uTime, [0.15, 0, 0.05]))).mul(0.6).add(1.0);
    const dens = float(0.0072).mul(exp(max(h, 0.0).mul(-0.06))).mul(n);
    const factor = clamp(float(1).sub(exp(dens.mul(dist).negate())), 0, 1);
    const baseWarmFog = vec3(0.9, 0.45, 0.18).mul(exp(max(h, 0).mul(-0.25))).mul(0.06);
    // Faint warm golden Christmas-market glow localized over the plaza [5, -30] in the night mist
    const plazaD = length(positionWorld.xz.sub(vec2(5.0, -30.0)));
    const plazaGlow = exp(plazaD.mul(plazaD).mul(-0.0022)).mul(exp(max(h, 0.0).mul(-0.085)));
    const plazaWarmFog = vec3(1.0, 0.56, 0.20).mul(plazaGlow).mul(0.24);
    scene.fogNode = fog(skyColor(viewDir).add(baseWarmFog).add(plazaWarmFog), factor);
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
    c = c.add(vec3(0.8, 0.85, 1.0).mul(star).mul(sin(uTime.mul(lrad(h.mul(4.0).add(1.0))).add(h.mul(80.0))).mul(0.35).add(0.75)).mul(1.4));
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
    const cl = smoothstep(0.0, 0.6, fbm3(vec3(cp.x, cp.y, 0).add(ldrift(uTime, [0.006, 0, 0.004])))).mul(smoothstep(0.0, 0.12, dir.y));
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

  // --------------------------------------------------------------- village (build first so light spills bake into terrain)
  const village = buildVillage({ scene, uTime, moonDir });

  // --------------------------------------------------------------- terrain
  {
    const g = new THREE.PlaneGeometry(520, 420, 260, 210);
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0, -110);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, groundY(p.getX(i), p.getZ(i)));
    g.computeVertexNormals();

    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0 });
    // World-space lookup into the baked village snow lightmap & trodden-path mask
    const gUv = vec2(
      positionWorld.x.sub(MAP_BOUNDS.minX).div(MAP_BOUNDS.maxX - MAP_BOUNDS.minX),
      positionWorld.z.sub(MAP_BOUNDS.minZ).div(MAP_BOUNDS.maxZ - MAP_BOUNDS.minZ),
    );
    const inBounds = step(0.0, gUv.x).mul(step(gUv.x, 1.0)).mul(step(0.0, gUv.y)).mul(step(gUv.y, 1.0));
    const gSample = texture(village.groundTex, clamp(gUv, vec2(0.0), vec2(1.0)));
    const warmSpill = gSample.rgb.mul(inBounds);
    const trodden = gSample.a.mul(inBounds);

    // Snow surface: subtle drift ripples + trodden bluish compacted paths + warm snow glow
    const drift = mx_noise_float(positionWorld.mul(0.18)).mul(0.5).add(0.5);
    const micro = mx_noise_float(positionWorld.mul(1.6)).mul(0.5).add(0.5);
    const virginSnow = mix(vec3(0.46, 0.52, 0.65), vec3(0.55, 0.61, 0.73), drift.mul(0.65).add(micro.mul(0.35)));
    // Faint trodden streets/paths read as slightly cooler, compressed snow with footstep texture
    const pathSnow = vec3(0.30, 0.36, 0.49).mul(micro.mul(0.2).add(0.9));
    const snowBase = mix(virginSnow, pathSnow, trodden.mul(0.68));

    // Moonlight snow crystal sparkle
    const gl = hash(floor(positionWorld.mul(9.0)).dot(vec3(1, 57, 113)));
    const glint = step(0.996, gl).mul(pow(max(dot(normalize(cameraPosition.sub(positionWorld)).add(vec3(MOON_DIR)).normalize(), normalWorld), 0), 6.0));

    m.colorNode = snowBase;
    m.roughnessNode = mix(float(0.9), float(0.76), trodden.mul(0.6));
    // Soft warm light spilling onto snow below windows, doorways, lanterns, church & Christmas tree!
    // Kept well under bloom threshold (0.85) so it paints a cozy golden carpet without blooming!
    m.emissiveNode = warmSpill.mul(0.42).add(vec3(0.7, 0.8, 1.0).mul(glint).mul(1.4));

    const terrain = new THREE.Mesh(g, m);
    scene.add(terrain);
  }

  // --------------------------------------------------------------- cloud banks (sorted sprites)
  const clouds = [];
  {
    const r = rng(77);
    for (let i = 0; i < 46; i++) {
      const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false });
      const seed = r() * 100;
      const q = uv().sub(0.5).mul(2.0);
      const n = fbm3(vec3(q.mul(1.4), float(seed)).add(ldrift(uTime, [0, 0, 0.03])));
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
    const sway = sin(uTime.mul(lrad(0.7)).add(h3.mul(40))).mul(0.4);
    const pz = h3.mul(box.z).add(base.z).add(cos(uTime.mul(lrad(0.5)).add(h1.mul(30))).mul(0.4));
    let px, py, ends = float(1);
    if (!LOOP_T) {
      px = fract(h1.add(uTime.mul(0.004).mul(h4))).mul(box.x).add(base.x).add(sway);
      py = fract(h2.sub(uTime.mul(fall).div(box.y))).mul(box.y).add(base.y);
    } else {
      // Loop: each flake keeps its own fall speed and falls its own span (fall * T, inside the
      // 34 m box) exactly once per loop, fading in at the top and out at the bottom; the slow
      // sideways drift becomes one gentle swing per loop.
      const W = (Math.PI * 2) / LOOP_T;
      const h5 = hash(i.mul(7.7).add(5.0));
      const span = fall.mul(LOOP_T);
      const u = fract(h2.add(uTime.div(LOOP_T)));
      px = fract(h1.add(sin(uTime.mul(W).add(h3.mul(6.2832))).mul(h4.mul(0.004 / W)))).mul(box.x).add(base.x).add(sway);
      py = float(1).sub(u).mul(span).add(base.y).add(h5.mul(max(box.y.sub(span), 0.0)));
      ends = smoothstep(0.0, 0.06, u).mul(smoothstep(1.0, 0.94, u));
    }
    m.positionNode = vec3(px, py, pz);
    m.scaleNode = mix(0.05, 0.11, h4);
    const rr = length(uv().sub(0.5));
    m.colorNode = vec3(0.85, 0.88, 0.96);
    m.opacityNode = smoothstep(0.5, 0.0, rr).mul(0.8).mul(ends);
    const snow = new THREE.Sprite(m);
    snow.count = N; snow.frustumCulled = false;
    scene.add(snow);
  }

  return {
    village,
    update(t, dt) {
      if (LOOP_T) {
        // constant drift can't loop: one slow swing per loop at the same speed instead
        const W = (Math.PI * 2) / LOOP_T;
        for (const c of clouds) c.position.x = c.userData.x0 + (c.userData.vx / W) * Math.sin(W * t);
      } else {
        for (const c of clouds) { c.position.x += c.userData.vx * dt; if (c.position.x > 85) c.position.x -= 170; }
      }
      village.update(t, dt);
    },
  };
}

// ===========================================================================
// Village orchestration
// ===========================================================================
function buildVillage({ scene, uTime, moonDir }) {
  const r = rng(2026);
  const occupied = [];
  const free = (x, z, rad) => occupied.every(([ox, oz, or]) => Math.hypot(x - ox, z - oz) > rad + or);

  // Keep the plaza (Christmas tree) and church positions fixed so the framing stays identical
  const PLAZA = [5, -30];
  const CHURCH = [-15, -50];
  occupied.push([PLAZA[0], PLAZA[1], 8.6], [CHURCH[0], CHURCH[1], 11.2]);

  // Winding village streets through the valley
  const streets = [
    (u) => [u * 70 - 35, -22 + Math.sin(u * 5) * 4],
    (u) => [u * 80 - 40, -42 + Math.sin(u * 4 + 1) * 5],
    (u) => [u * 90 - 45, -66 + Math.sin(u * 3 + 2) * 6],
    (u) => [u * 60 - 30, -88 + Math.sin(u * 6) * 4],
    (u) => [Math.sin(u * 3) * 6 + 2, -8 - u * 85],
    (u) => [u * 40 + 12, -8 + Math.sin(u * 4) * 3],
    (u) => [-u * 40 - 12, -6 + Math.sin(u * 5) * 3],
  ];

  // 1. Houses (4 distinct alpine archetypes, ~35-45% lit windows w/ variety + eave string lights)
  const { houses, smokeSpots, lightSpills: houseSpills, eaveAnchors } = buildHouses({
    scene, uTime, moonDir, r, groundY, streets, occupied, free, plazaPos: PLAZA,
  });

  // 2. Snowy Alpine Pines (650 instanced drooping firs with gentle sway)
  buildPines({ scene, uTime, moonDir, r, groundY, free });

  // 3. Village Church landmark
  const { lightSpills: churchSpills } = buildChurch({
    scene, uTime, churchPos: CHURCH, groundY,
  });

  // 4. Big Christmas Tree & Cozy Plaza (4 cycling light programs + pulsing star w/ soft rays)
  const { bigTree, lightSpills: plazaSpills, update: updatePlaza } = buildPlaza({
    scene, uTime, moonDir, r, groundY, plazaPos: PLAZA,
  });

  // 4b. Festive catenary street garlands, main-street lanterns & lit small front-garden trees
  const { lightSpills: garlandSpills } = buildGarlandsAndDecor({
    scene, uTime, moonDir, r, groundY, streets, houses, eaveAnchors,
    plazaPos: PLAZA, churchPos: CHURCH, occupied, free,
  });

  // 4c. Subtle soft warm atmospheric haze floating low over the plaza in the night mist
  {
    const m = new THREE.SpriteNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const q = uv().sub(0.5).mul(2.0);
    const rad = length(q.mul(vec2(1.0, 1.35)));
    const soft = pow(smoothstep(1.0, 0.0, rad), 2.2);
    const breath = sin(uTime.mul(lrad(0.85))).mul(0.08).add(0.95);
    m.colorNode = vec3(1.0, 0.56, 0.20).mul(breath);
    m.opacityNode = soft.mul(0.11);
    const plazaHaze = new THREE.Sprite(m);
    plazaHaze.position.set(PLAZA[0], groundY(PLAZA[0], PLAZA[1]) + 6.5, PLAZA[1]);
    plazaHaze.scale.set(28, 17, 1);
    scene.add(plazaHaze);
  }

  // 5. Bake warm snow light spill & trodden streets texture for terrain
  const groundTex = createGroundMap({
    streets,
    plazaPos: PLAZA,
    churchPos: CHURCH,
    lightSpills: [...houseSpills, ...churchSpills, ...plazaSpills, ...garlandSpills],
  });

  // 6. A few subtle warm real point lights along key village clusters (total world lights = 7; total scene = 10 <= 12)
  const lr = rng(5);
  const keyClusters = [
    [-22, -24], [24, -22], [-28, -42], [28, -44], [0, -64],
  ];
  for (const [lx, lz] of keyClusters) {
    const l = new THREE.PointLight(0xff8e3c, 36, 22, 2);
    l.position.set(lx, groundY(lx, lz) + 3.0, lz);
    scene.add(l);
  }

  // 7. Chimney smoke: one instanced sprite batch, each puff rises, grows, drifts downwind, fades
  {
    const spots = smokeSpots.slice(0, 44), PER = 6, N = spots.length * PER;
    if (N > 0) {
      const base = new Float32Array(N * 4);
      spots.forEach((sp, i) => {
        for (let k = 0; k < PER; k++) base.set([...sp, k / PER + lr() * 0.04], (i * PER + k) * 4);
      });
      const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false });
      const b = instancedBufferAttribute(new THREE.InstancedBufferAttribute(base, 4));
      const u = fract(uTime.mul(lcyc(0.11)).add(b.w));
      m.positionNode = b.xyz.add(vec3(u.mul(u).mul(6.0).add(sin(uTime.mul(lrad(0.5)).add(b.w.mul(9.0))).mul(0.3).mul(u)), u.mul(8.0), u.mul(-1.5)));
      m.scaleNode = u.mul(4.5).add(0.7);
      const q = uv().sub(0.5).mul(2.0);
      const n = fbm3(vec3(q.mul(1.5), b.w.mul(10.0)).add(ldrift(uTime, [0, 0, 0.2])));
      m.colorNode = vec3(0.3, 0.31, 0.36);
      m.opacityNode = smoothstep(1.0, 0.1, length(q).add(n.mul(0.5))).mul(0.2).mul(smoothstep(0.0, 0.08, u)).mul(pow(float(1).sub(u), 1.5));
      const smoke = new THREE.Sprite(m);
      smoke.count = N;
      smoke.frustumCulled = false;
      scene.add(smoke);
    }
  }

  return {
    houses,
    bigTree,
    groundTex,
    update(t, dt) {
      updatePlaza(t, dt);
    },
  };
}
