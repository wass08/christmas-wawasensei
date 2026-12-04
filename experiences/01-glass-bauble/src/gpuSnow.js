import * as THREE from 'three/webgpu';
import {
  Fn, If, Return,
  uniform, instancedArray, instanceIndex, texture,
  vec2, vec3, vec4, float, uint,
  sin, cos, abs, max, min, clamp, mix, smoothstep, select, fract, pow, dot, length, normalize,
  mx_noise_vec3, hash,
  positionLocal, normalLocal, positionView,
  rotate, transformNormalToView, varying, sqrt, floor
} from 'three/tsl';
import { LOOP, PULL, PULL_RELEASE } from './loop.js';

// ---------------------------------------------------------------------------
// Tuning constants (exported for inspection / tests)
// ---------------------------------------------------------------------------
export const GPU_SNOW_CONFIG = {
  heightTexSize: 128,
  heightBias: 0.0012,          // 1.2 mm safety margin above analytical snowHeight
  glitterRestOffset: 0.0022,   // settled glitter sits just above snow to avoid z-fighting
  fallAccel: 0.105,            // calm gravity accel (m/s^2); terminal ~5.7 cm/s for powder
  shakeResponse: 0.115,        // inertial pseudo-force multiplier (-accLocal * resp * shakeResponse)
  dragRate: 1.85,              // exponential velocity drag rate (1/s)
  shakeDecayTau: 2.8,          // shake energy decay time constant (s), matches SnowSim
  shakeThreshold: 1.5,         // accel threshold (m/s^2) to build shake energy
  shakeGain: 0.9,              // shake accumulation gain
  shakeMax: 4.0,               // cap on shake energy
  kickThreshold: 4.0,          // accel threshold (m/s^2) to launch settled snow
  fadeInDuration: 0.35,        // smooth scale fade-in duration on launch/respawn (s)
  fadeOutDuration: 0.42,       // smooth scale fade-out duration on settle (s)
  glitterSettledVis: 0.85,     // settled glitter remains gently visible on the snow
  ambientFraction: 0.08,       // ~1,600 ambient calm particles at count = 20,000
  calmShakeMax: 0.35,          // below this shake, ambient pool gently cycles
  settleShakeMax: 1.15,        // below this shake & low speed, landing flakes settle
  settleSpeedMax: 0.14         // max speed to settle on ground contact
};

// Population mix (fractions sum to 1.0)
//   powder         62% - fine snow dust (majority)
//   crystal        14% - delicate 6-armed dendrite crystals (0.004..0.0115)
//   glitter-gold   10% - champagne gold hex sequins
//   glitter-silver  8% - pearl silver hex sequins
//   glitter-ruby    6% - muted ruby hex sequins (no neon red)
const KIND_SPECS = [
  {
    name: 'powder',
    fraction: 0.62,
    fall: 1.0,
    resp: 1.0,
    size: [0.0020, 0.0052],
    spin: 1.2,
    flatY: 0.72,
    glitter: false
  },
  {
    name: 'crystal',
    fraction: 0.14,
    fall: 0.62,
    resp: 0.85,
    size: [0.0040, 0.0115],
    spin: 0.55,
    flatY: 1.0,
    glitter: false
  },
  {
    name: 'glitter-gold',
    fraction: 0.10,
    fall: 1.85,
    resp: 1.25,
    size: [0.0032, 0.0062],
    spin: 3.0,
    flatY: 1.0,
    glitter: true,
    color: [0.96, 0.82, 0.56],     // champagne gold
    flashGain: 1.05,
    ambientGlow: 0.11
  },
  {
    name: 'glitter-silver',
    fraction: 0.08,
    fall: 1.85,
    resp: 1.25,
    size: [0.0030, 0.0056],
    spin: 3.0,
    flatY: 1.0,
    glitter: true,
    color: [0.90, 0.92, 0.96],     // pearl silver
    flashGain: 0.95,
    ambientGlow: 0.10
  },
  {
    name: 'glitter-ruby',
    fraction: 0.06,
    fall: 1.85,
    resp: 1.25,
    size: [0.0030, 0.0056],
    spin: 3.0,
    flatY: 1.0,
    glitter: true,
    color: [0.62, 0.14, 0.20],     // muted ruby (capped emissive, no neon bloom)
    flashGain: 0.62,
    ambientGlow: 0.065
  }
];

// ---------------------------------------------------------------------------
// Seeded PRNG (mulberry32)
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed | 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Bake snowHeight(x, z) + analytical ground normal into a 128x128 HalfFloat RGBA DataTexture
// ---------------------------------------------------------------------------
function bakeSnowHeightTexture(snowHeight, radius, size = GPU_SNOW_CONFIG.heightTexSize) {
  const extent = radius * 1.05;
  const data = new Uint16Array(size * size * 4);
  const eps = (2 * extent) / size;
  const toHalf = THREE.DataUtils.toHalfFloat;

  for (let iz = 0; iz < size; iz++) {
    const z = ((iz + 0.5) / size - 0.5) * 2 * extent;
    for (let ix = 0; ix < size; ix++) {
      const x = ((ix + 0.5) / size - 0.5) * 2 * extent;
      const h = snowHeight(x, z) + GPU_SNOW_CONFIG.heightBias;
      const hx1 = snowHeight(x + eps, z);
      const hx0 = snowHeight(x - eps, z);
      const hz1 = snowHeight(x, z + eps);
      const hz0 = snowHeight(x, z - eps);
      const dhdx = (hx1 - hx0) / (2 * eps);
      const dhdz = (hz1 - hz0) / (2 * eps);
      let nx = -dhdx, ny = 1.0, nz = -dhdz;
      const invL = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invL; ny *= invL; nz *= invL;

      const o = (iz * size + ix) * 4;
      data[o] = toHalf(h);
      data[o + 1] = toHalf(nx);
      data[o + 2] = toHalf(ny);
      data[o + 3] = toHalf(nz);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return { texture: tex, extent, size };
}

// ---------------------------------------------------------------------------
// Delicate 6-armed crystal flake geometry (lightweight tapered diamond blades)
// Lies in XZ plane (unit radius), thin & lacy (~144 tris vs old ~450-tri boxes)
// ---------------------------------------------------------------------------
function createDelicateCrystalGeometry() {
  const positions = [];
  const normals = [];

  // Push a thin tapered diamond prism blade in XY plane starting at (ox, oy) along angle `ang`
  const addBlade = (ox, oy, ang, len, halfW, halfZ) => {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const toXY = (u, v) => [ox + u * ca - v * sa, oy + u * sa + v * ca];

    const p0 = toXY(0, 0);                 // root
    const pL = toXY(len * 0.42, halfW);    // left shoulder
    const pR = toXY(len * 0.42, -halfW);   // right shoulder
    const pT = toXY(len, 0);               // sharp crystal tip

    const vTop = [pL[0], pL[1], 0];
    const vMidTop = [(pL[0] + pR[0]) * 0.5, (pL[1] + pR[1]) * 0.5, halfZ];
    const vMidBot = [(pL[0] + pR[0]) * 0.5, (pL[1] + pR[1]) * 0.5, -halfZ];

    const tri = (a, b, c) => {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    };

    const A = [p0[0], p0[1], 0];
    const L = vTop;
    const R = [pR[0], pR[1], 0];
    const T = [pT[0], pT[1], 0];

    // 4 top facets + 4 bottom facets = 8 crisp crystalline facets per blade
    tri(A, R, vMidTop);
    tri(R, T, vMidTop);
    tri(T, L, vMidTop);
    tri(L, A, vMidTop);

    tri(A, vMidBot, R);
    tri(R, vMidBot, T);
    tri(T, vMidBot, L);
    tri(L, vMidBot, A);
  };

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    // Main slender arm
    addBlade(0, 0, a, 1.0, 0.052, 0.014);
    // Two delicate side barbs near mid-arm
    const bx = Math.cos(a) * 0.44, by = Math.sin(a) * 0.44;
    addBlade(bx, by, a + Math.PI / 3, 0.34, 0.036, 0.010);
    addBlade(bx, by, a - Math.PI / 3, 0.34, 0.036, 0.010);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.rotateX(-Math.PI / 2); // lie in XZ plane
  return geo;
}

// ---------------------------------------------------------------------------
// Helper to read Vector3 or [x, y, z] cleanly without allocations
// ---------------------------------------------------------------------------
function readVec3(src, out, dx, dy, dz) {
  if (!src) { out.set(dx, dy, dz); return out; }
  if (typeof src.x === 'number') { out.set(src.x, src.y, src.z); return out; }
  out.set(src[0] ?? dx, src[1] ?? dy, src[2] ?? dz);
  return out;
}

// ---------------------------------------------------------------------------
// Main factory: createGpuSnow
// ---------------------------------------------------------------------------
export function createGpuSnow({
  renderer,
  snowHeight = () => -0.45,
  envMap = null,
  radius = 0.9,
  count = 20000,
  seed = 3
} = {}) {
  const N = Math.max(100, Math.floor(count));
  const R = radius;
  const rng = mulberry32(seed);
  const cfg = GPU_SNOW_CONFIG;

  // Compute exact per-kind ranges summing to N
  const kinds = [];
  let offset = 0;
  for (let k = 0; k < KIND_SPECS.length; k++) {
    const spec = KIND_SPECS[k];
    const kCount = Math.max(1, Math.round(N * spec.fraction));
    kinds.push({ ...spec, start: offset, count: kCount });
    offset += kCount;
  }
  // Adjust powder (index 0) so total equals N exactly
  const diff = N - offset;
  kinds[0].count = Math.max(1, kinds[0].count + diff);
  offset = 0;
  for (const k of kinds) { k.start = offset; offset += k.count; }

  // &pull: resting pose of every particle (the analytic flurry flies out of it and back)
  const restPosBuf = PULL !== null ? instancedArray(N, 'vec4') : null;
  const restRotBuf = PULL !== null ? instancedArray(N, 'vec4') : null;

  // Bake snow height + ground normal into 128x128 HalfFloat RGBA DataTexture
  const baked = bakeSnowHeightTexture(snowHeight, R, cfg.heightTexSize);

  // Allocate 4 GPU storage buffers (vec4 each = 64 bytes/particle)
  //   posLifeBuf: (x, y, z, vis)
  //   velStateBuf: (vx, vy, vz, state)   state: 0 = airborne, 1 = settled
  //   rotBuf: (rx, ry, rz, size)
  //   propBuf: (fall, resp, phase, flag)
  //            flag < 0           -> glitter (spin = -flag)
  //            flag > 50          -> ambient snow (spin = flag - 100)
  //            0 < flag <= 50     -> regular snow (spin = flag)
  const posLifeBuf = instancedArray(N, 'vec4');
  const velStateBuf = instancedArray(N, 'vec4');
  const rotBuf = instancedArray(N, 'vec4');
  const propBuf = instancedArray(N, 'vec4');

  const posArr = posLifeBuf.value.array;
  const velArr = velStateBuf.value.array;
  const rotArr = rotBuf.value.array;
  const propArr = propBuf.value.array;

  // Ambient calm snowfall target (~1.6k at 20k): split ~70% powder, ~30% crystal
  const ambientTarget = Math.min(Math.round(N * cfg.ambientFraction), kinds[0].count + kinds[1].count);
  const ambientCrystal = Math.min(Math.round(ambientTarget * 0.30), kinds[1].count);
  const ambientPowder = Math.min(ambientTarget - ambientCrystal, kinds[0].count);
  const actualAmbientTarget = ambientPowder + ambientCrystal;

  const spawnInAir = (i) => {
    let x, y, z;
    let tries = 0;
    do {
      x = (rng() * 2 - 1) * R;
      z = (rng() * 2 - 1) * R;
      y = -0.35 + rng() * (R + 0.30);
      tries++;
    } while (
      tries < 40 &&
      (x * x + y * y + z * z > R * R * 0.94 || y < snowHeight(x, z) + 0.025)
    );
    const o = i * 4;
    posArr[o] = x;
    posArr[o + 1] = y;
    posArr[o + 2] = z;
    posArr[o + 3] = 1.0; // visible immediately at startup
    velArr[o] = (rng() - 0.5) * 0.015;
    velArr[o + 1] = -0.035 - rng() * 0.02;
    velArr[o + 2] = (rng() - 0.5) * 0.015;
    velArr[o + 3] = 0.0; // airborne
  };

  const settleOnGround = (i, isGlitter) => {
    let x, z, y;
    let tries = 0;
    do {
      x = (rng() * 2 - 1) * R * 0.94;
      z = (rng() * 2 - 1) * R * 0.94;
      y = snowHeight(x, z) + cfg.heightBias + (isGlitter ? cfg.glitterRestOffset : 0);
      tries++;
    } while (tries < 40 && x * x + y * y + z * z > R * R * 0.97);
    const o = i * 4;
    posArr[o] = x;
    posArr[o + 1] = y;
    posArr[o + 2] = z;
    posArr[o + 3] = isGlitter ? cfg.glitterSettledVis : 0.0;
    velArr[o] = 0;
    velArr[o + 1] = 0;
    velArr[o + 2] = 0;
    velArr[o + 3] = 1.0; // settled
  };

  // Populate initial deterministic particle states on CPU
  for (const kind of kinds) {
    const isPowder = kind.name === 'powder';
    const isCrystal = kind.name === 'crystal';
    const ambCount = isPowder ? ambientPowder : (isCrystal ? ambientCrystal : 0);

    for (let j = 0; j < kind.count; j++) {
      const i = kind.start + j;
      const o = i * 4;
      const isAmbient = j < ambCount;

      const fall = kind.fall * (0.82 + rng() * 0.36);
      const resp = kind.resp * (0.85 + rng() * 0.30);
      const phase = rng() * Math.PI * 2;
      const spin = kind.spin * (0.8 + rng() * 0.4);
      const size = kind.size[0] + (kind.size[1] - kind.size[0]) * rng() * rng();

      propArr[o] = fall;
      propArr[o + 1] = resp;
      propArr[o + 2] = phase;
      propArr[o + 3] = kind.glitter ? -spin : (isAmbient ? 100.0 + spin : spin);

      // Initial rotation
      if (isAmbient) {
        spawnInAir(i);
        rotArr[o] = rng() * Math.PI * 2;
        rotArr[o + 1] = rng() * Math.PI * 2;
        rotArr[o + 2] = rng() * Math.PI * 2;
      } else {
        settleOnGround(i, kind.glitter);
        // Settled glitter rests nearly flat with subtle random tilt to catch light
        rotArr[o] = (rng() - 0.5) * 0.24;
        rotArr[o + 1] = rng() * Math.PI * 2;
        rotArr[o + 2] = (rng() - 0.5) * 0.24;
      }
      rotArr[o + 3] = size;
    }
  }

  if (restPosBuf) { restPosBuf.value.array.set(posArr); restRotBuf.value.array.set(rotArr); }

  // -------------------------------------------------------------------------
  // Simulation Uniforms
  // -------------------------------------------------------------------------
  const uDt = uniform(0.0);
  const uTime = uniform(0.0);
  const uFrameStep = uniform(1, 'uint');
  const uDown = uniform(new THREE.Vector3(0, -1, 0));
  const uInertial = uniform(new THREE.Vector3(0, 0, 0));
  const uShake = uniform(0.0);
  const uKick = uniform(0.0);
  const uDrag = uniform(1.0);
  const uRadius = uniform(R);
  const uLoopPhase = uniform(0.0);   // ?loop: position in the loop, 0..1
  const uLoopT = uniform(0.0);       // ?loop: seconds into the loop
  const uExtentInv = uniform(1.0 / (2.0 * baked.extent));
  const uUvMin = uniform(0.5 / baked.size);
  const uUvMax = uniform(1.0 - 0.5 / baked.size);

  // Helper: sample baked height + ground normal inside compute shader (LOD 0)
  const sampleGround = (px, pz) => {
    const uv = clamp(
      vec2(px, pz).mul(uExtentInv).add(0.5),
      vec2(uUvMin),
      vec2(uUvMax)
    );
    return texture(baked.texture, uv).level(0);
  };

  // -------------------------------------------------------------------------
  // WebGPU TSL Compute Kernel
  // -------------------------------------------------------------------------
  const computeStep = Fn(() => {
    const idx = instanceIndex;
    If(idx.greaterThanEqual(uint(N)), () => { Return(); });

    const posVisElem = posLifeBuf.element(idx);
    const velStateElem = velStateBuf.element(idx);
    const rotSizeElem = rotBuf.element(idx);
    const prop = propBuf.element(idx);

    const pos = posVisElem.xyz.toVar();
    const vis = posVisElem.w.toVar();
    const vel = velStateElem.xyz.toVar();
    const state = velStateElem.w.toVar();
    const rot = rotSizeElem.xyz.toVar();
    const size = rotSizeElem.w;

    const fall = prop.x;
    const resp = prop.y;
    const phase = prop.z;
    const rawFlag = prop.w;
    const isGlitter = rawFlag.lessThan(0.0);
    const isAmbient = rawFlag.greaterThan(50.0);
    const spinRate = select(isGlitter, rawFlag.negate(), select(isAmbient, rawFlag.sub(100.0), rawFlag));

    // Per-particle, per-frame uncorrelated PCG hash RNGs
    const baseSeed = idx.mul(uint(4)).add(uFrameStep.mul(uint(747796405))).add(uint(seed * 977 + 17));
    const r0 = hash(baseSeed);
    const r1 = hash(baseSeed.add(uint(1)));
    const r2 = hash(baseSeed.add(uint(2)));
    const r3 = hash(baseSeed.add(uint(3)));

    const groundNow = sampleGround(pos.x, pos.z);
    const ghNow = groundNow.x;
    const gnNow = normalize(groundNow.yzw);

    const simulate = () => {
    // -----------------------------------------------------------------------
    // Branch 1: Settled particle
    // -----------------------------------------------------------------------
    If(state.greaterThan(0.5), () => {
      // Launch probability driven by hard acceleration kick + strong vortex shake lift
      const shakeLift = max(float(0.0), uShake.sub(1.15));
      const launchProb = min(float(1.0), uKick.mul(uDt).mul(0.95).add(shakeLift.mul(uDt).mul(0.65)));

      If(launchProb.greaterThan(0.0).and(r0.lessThan(launchProb)), () => {
        state.assign(0.0);
        const up = float(0.40).add(r1.mul(0.95)).add(min(uKick.mul(0.045), float(1.35))).add(shakeLift.mul(0.18));
        const vx = r2.sub(0.5).mul(0.95).add(uInertial.x.mul(0.038));
        const vz = r3.sub(0.5).mul(0.95).add(uInertial.z.mul(0.038));
        vel.assign(vec3(vx, up, vz));
        pos.y.assign(max(pos.y, ghNow).add(0.012));
      }).Else(() => {
        // Stay settled: smooth fade-out for snow, gentle rest visibility for glitter
        If(isGlitter, () => {
          vis.assign(mix(vis, float(cfg.glitterSettledVis), LOOP ? float(1.0) : min(float(1.0), uDt.mul(4.0))));
          // Relax tilt smoothly toward lying flat on the local snow slope (with slight micro-angle)
          const microTiltX = sin(phase.mul(7.1)).mul(0.14);
          const microTiltZ = cos(phase.mul(5.3)).mul(0.14);
          const relax = LOOP ? float(1.0) : min(float(1.0), uDt.mul(5.5));
          rot.x.assign(mix(rot.x, gnNow.z.negate().add(microTiltX), relax));
          rot.z.assign(mix(rot.z, gnNow.x.add(microTiltZ), relax));
        }).Else(() => {
          vis.assign(max(float(0.0), vis.sub(uDt.div(float(cfg.fadeOutDuration)))));

          // Ambient calm snowfall pool: respawn gently at top dome once faded out
          If(isAmbient.and(uShake.lessThan(float(cfg.calmShakeMax))).and(vis.lessThan(0.005)), () => {
            const respawnProb = min(float(1.0), uDt.mul(0.65));
            If(r0.lessThan(respawnProb), () => {
              const ang = r1.mul(Math.PI * 2.0);
              const radXZ = pow(r2, float(0.5)).mul(uRadius).mul(0.76);
              const sy = mix(uRadius.mul(0.50), uRadius.mul(0.84), r3);
              const sx = cos(ang).mul(radXZ);
              const sz = sin(ang).mul(radXZ);
              const sp = vec3(sx, sy, sz).toVar();
              const spLen = length(sp);
              const maxR = uRadius.mul(0.94);
              If(spLen.greaterThan(maxR), () => {
                sp.assign(sp.mul(maxR.div(spLen)));
              });
              const gSpawn = sampleGround(sp.x, sp.z).x;
              sp.y.assign(max(sp.y, gSpawn.add(0.04)));
              pos.assign(sp);
              vel.assign(vec3(0.0, -0.035, 0.0));
              state.assign(0.0);
              vis.assign(0.0); // fades in smoothly over fadeInDuration
            });
          });
        });
      });
    }).Else(() => {
      // ---------------------------------------------------------------------
      // Branch 2: Airborne particle
      // ---------------------------------------------------------------------
      // Smooth scale fade-in on launch or respawn
      vis.assign(min(float(1.0), vis.add(uDt.div(float(cfg.fadeInDuration)))));

      // 3D divergence-free curl turbulence (coherent eddies + gentle individual flutter)
      const pOff = vec3(sin(phase).mul(0.08), cos(phase.mul(1.7)).mul(0.06), sin(phase.mul(2.3)).mul(0.08));
      const np = pos.mul(2.15).add(vec3(uTime.mul(0.20), uTime.mul(-0.16), uTime.mul(0.14))).add(pOff);
      const eps = float(0.065);
      const n0 = mx_noise_vec3(np);
      const nx = mx_noise_vec3(np.add(vec3(eps, 0.0, 0.0)));
      const ny = mx_noise_vec3(np.add(vec3(0.0, eps, 0.0)));
      const nz = mx_noise_vec3(np.add(vec3(0.0, 0.0, eps)));
      const curl = vec3(
        ny.z.sub(n0.z).sub(nz.y.sub(n0.y)),
        nz.x.sub(n0.x).sub(nx.z.sub(n0.z)),
        nx.y.sub(n0.y).sub(ny.x.sub(n0.x))
      ).div(eps);

      const swirlGain = float(0.032).add(uShake.mul(0.165));
      const curlForce = vec3(
        curl.x.mul(swirlGain),
        curl.y.mul(swirlGain).mul(0.68),
        curl.z.mul(swirlGain)
      );

      // Delicate leaf-like flutter while drifting slowly
      const flutter = vec3(
        sin(uTime.mul(1.35).add(phase)).mul(0.018),
        float(0.0),
        cos(uTime.mul(1.15).add(phase.mul(1.7))).mul(0.018)
      );

      // Rotating snow-globe vortex driven by decaying shake energy
      const vortStrength = uShake.mul(0.32);
      const rXZ = length(pos.xz);
      // Mild inward centering near glass + gentle central updraft during strong swirl
      const wallPull = smoothstep(uRadius.mul(0.70), uRadius.mul(0.95), rXZ).mul(uShake).mul(0.22);
      const radialIn = select(rXZ.greaterThan(0.001), pos.xz.div(rXZ).mul(wallPull.negate()), vec2(0.0));
      const centerUp = smoothstep(uRadius.mul(0.55), float(0.0), rXZ).mul(uShake).mul(0.10);
      const vortexForce = vec3(
        pos.z.negate().mul(vortStrength).add(radialIn.x),
        centerUp,
        pos.x.mul(vortStrength).add(radialIn.y)
      );

      // Gravity along local down + inertial pseudo-force (-accLocal)
      const gravAcc = uDown.mul(fall.mul(float(cfg.fallAccel)));
      const inertAcc = uInertial.mul(resp.mul(float(cfg.shakeResponse)));

      const totalAcc = gravAcc.add(inertAcc).add(curlForce).add(flutter).add(vortexForce);
      vel.assign(vel.add(totalAcc.mul(uDt)).mul(uDrag));

      // Soft speed cap for numerical robustness under extreme impulses
      const spd = length(vel);
      If(spd.greaterThan(2.6), () => {
        vel.assign(vel.mul(float(2.6).div(spd)));
      });

      pos.assign(pos.add(vel.mul(uDt)));

      // Inner glass sphere collision
      const rLen = length(pos);
      If(rLen.greaterThan(uRadius), () => {
        const nWall = pos.div(rLen);
        pos.assign(nWall.mul(uRadius));
        const vn = dot(vel, nWall);
        If(vn.greaterThan(0.0), () => {
          vel.assign(vel.sub(nWall.mul(vn.mul(1.45))));
        });
      });

      // Ground collision (sampled at new XZ)
      const gNew = sampleGround(pos.x, pos.z);
      const gh = gNew.x;
      const gn = normalize(gNew.yzw);
      If(pos.y.lessThan(gh), () => {
        pos.y.assign(select(isGlitter, gh.add(float(cfg.glitterRestOffset)), gh));
        const curSpd = length(vel);
        If(curSpd.lessThan(float(cfg.settleSpeedMax)).and(uShake.lessThan(float(cfg.settleShakeMax))), () => {
          state.assign(1.0);
          vel.assign(vec3(0.0));
        }).Else(() => {
          const vnG = dot(vel, gn);
          If(vnG.lessThan(0.0), () => {
            vel.assign(vel.sub(gn.mul(vnG.mul(1.35))));
          });
          vel.assign(vec3(vel.x.mul(0.72), max(vel.y, float(0.025)), vel.z.mul(0.72)));
        });
      });

      // Safeguard: ground push-up near curved rim cannot escape sphere
      const rAfter = length(pos);
      If(rAfter.greaterThan(uRadius), () => {
        pos.assign(pos.mul(uRadius.div(rAfter)));
      });

      // Tumble rotation driven by speed
      const speedNow = length(vel);
      const tumbleRate = spinRate.mul(float(0.45).add(speedNow.mul(5.8)));
      rot.x.assign(rot.x.add(tumbleRate.mul(uDt).mul(float(0.62).add(fract(phase.mul(3.17)).mul(0.68)))));
      rot.y.assign(rot.y.add(tumbleRate.mul(uDt).mul(0.32).add(uDt.mul(0.2).mul(spinRate))));
      rot.z.assign(rot.z.add(tumbleRate.mul(uDt).mul(float(0.55).add(fract(phase.mul(5.31)).mul(0.55)))));
    });
    };

    // ?loop: the calm ambient snowfall is an exact function of the loop phase. Each flake
    // falls a fixed span once per loop, fading in at the top of its path and out at the
    // bottom, so it wraps invisibly and the whole fall repeats exactly every period.
    // Settled snow/glitter stays put (it only moves if the ornament is shaken).
    const loopAmbient = () => {
      const TAU = Math.PI * 2;
      const hs = (k) => hash(idx.mul(uint(8)).add(uint(seed * 131 + 7 + k)));
      const ph = uLoopPhase;
      const u = fract(hs(0).add(ph));
      const ang = hs(1).mul(TAU);
      const radXZ = sqrt(hs(2)).mul(uRadius).mul(0.78);
      const speed = float(0.045).add(hs(3).mul(0.035));            // m/s, close to the calm fall
      const kf = floor(hs(4).mul(2.0)).add(1.0);                    // 1-2 flutter cycles per loop
      const fx = cos(ang).mul(radXZ).add(sin(ph.mul(TAU).add(phase)).mul(0.022));
      const fz = sin(ang).mul(radXZ).add(cos(ph.mul(TAU * 1.0).mul(kf).add(phase.mul(1.7))).mul(0.022));
      const g0 = sampleGround(fx, fz).x;
      const top = max(mix(uRadius.mul(0.42), uRadius.mul(0.86), hs(5)), g0.add(0.06));
      const span = min(speed.mul(float(LOOP)), top.sub(g0).sub(0.006));
      const y = top.sub(u.mul(span));
      // keep inside the glass: pull xz in where the dome narrows
      const rMax = sqrt(max(float(0.0), uRadius.mul(0.94).mul(uRadius.mul(0.94)).sub(y.mul(y))));
      const rXZ = length(vec2(fx, fz)).max(1e-5);
      const k = min(float(1.0), rMax.div(rXZ));
      pos.assign(vec3(fx.mul(k), y, fz.mul(k)));
      vis.assign(smoothstep(0.0, 0.08, u).mul(smoothstep(1.0, 0.9, u)));
      vel.assign(vec3(0.0, speed.negate(), 0.0));
      state.assign(0.0);
      const spins = (k2) => floor(hs(k2).mul(3.0)).add(1.0).mul(TAU).mul(ph);   // whole turns per loop
      rot.assign(vec3(hs(6).mul(TAU).add(spins(7)), hs(8).mul(TAU).add(spins(9)), hs(10).mul(TAU).add(spins(11))));
    };

    // &pull: every settled flake is launched by the scripted release and flies a closed path:
    // a quick burst up, a decaying swirl of whole turns, flutter that vanishes at both ends,
    // then a soft landing exactly on its own resting spot before the period ends.
    const loopFlurry = () => {
      const TAU = Math.PI * 2;
      const hs = (k) => hash(idx.mul(uint(8)).add(uint(seed * 173 + 101 + k)));
      const rest = restPosBuf.element(idx);
      const restRot = restRotBuf.element(idx);
      const restVis = select(isGlitter, float(cfg.glitterSettledVis), float(0.0));
      const flightMax = float(Math.max(1.5, LOOP - 0.55 - 0.35 - 0.5));
      const D = clamp(float(6.0).add(hs(0).mul(9.0)).div(pow(fall, float(0.7))), float(2.0), flightMax);
      const delay = hs(1).mul(0.18);
      const dtR = uLoopT.sub(float(PULL_RELEASE)).sub(delay);
      const tau = dtR.sub(floor(dtR.div(float(LOOP))).mul(float(LOOP)));   // wrap into [0, LOOP)
      const s = tau.div(D);
      If(s.lessThan(1.0), () => {
        const rise = float(1.0).sub(tau.div(0.24).negate().exp());
        const env = rise.mul(float(1.0).sub(s));
        const peak = mix(uRadius.mul(0.25), uRadius.mul(select(isGlitter, float(0.78), float(0.97))), sqrt(hs(2)));
        const y = rest.y.add(max(float(0.0), peak.sub(rest.y)).mul(env));
        const turns = floor(hs(3).mul(2.0)).add(1.0).mul(select(hs(4).lessThan(0.5), float(-1.0), float(1.0)));
        const g = float(1.0).sub(pow(float(1.0).sub(s), float(3.0)));
        const phi = turns.mul(TAU).mul(g);
        const bell = sin(s.mul(Math.PI));
        const radial = float(1.0).add(bell.mul(hs(9).sub(0.5).mul(0.5)));   // some drift in, some out
        const cx = rest.x.mul(cos(phi)).sub(rest.z.mul(sin(phi))).mul(radial);
        const cz = rest.x.mul(sin(phi)).add(rest.z.mul(cos(phi))).mul(radial);
        const kf = floor(hs(5).mul(3.0)).add(1.0);
        // scatter: each flake also wanders off its swirl ring (zero at launch and landing)
        const sAng = hs(10).mul(TAU), sAmt = bell.mul(hs(11).mul(0.3));
        const fx = cx.add(cos(sAng).mul(sAmt)).add(bell.mul(0.06).mul(sin(s.mul(TAU).mul(kf).add(phase))));
        const fz = cz.add(sin(sAng).mul(sAmt)).add(bell.mul(0.06).mul(cos(s.mul(TAU).mul(kf).add(phase.mul(1.7)))));
        const rMax = sqrt(max(float(0.0), uRadius.mul(0.94).mul(uRadius.mul(0.94)).sub(y.mul(y))));
        const k = min(float(1.0), rMax.div(length(vec2(fx, fz)).max(1e-5)));
        pos.assign(vec3(fx.mul(k), y, fz.mul(k)));
        const fade = smoothstep(0.0, 0.3, tau).mul(float(1.0).sub(smoothstep(D.sub(0.45), D, tau)));
        vis.assign(mix(restVis, float(1.0), fade));
        const spins = (k2) => floor(hs(k2).mul(3.0)).add(1.0).mul(TAU).mul(s);
        rot.assign(restRot.xyz.add(vec3(spins(6), spins(7), spins(8))));
        state.assign(0.0);
      }).Else(() => {
        pos.assign(rest.xyz);
        vis.assign(restVis);
        rot.assign(restRot.xyz);
        state.assign(1.0);
      });
    };

    if (LOOP && PULL !== null) If(isAmbient, loopAmbient).Else(loopFlurry);
    else if (LOOP) If(isAmbient, loopAmbient).Else(simulate);
    else simulate();

    posVisElem.assign(vec4(pos, vis));
    velStateElem.assign(vec4(vel, state));
    rotSizeElem.assign(vec4(rot, size));
  })().compute(N);

  // -------------------------------------------------------------------------
  // Rendering: 5 InstancedMeshes (one per kind), zero CPU uploads on WebGPU
  // -------------------------------------------------------------------------
  const hasCompute = () => Boolean(renderer?.backend?.isWebGPUBackend);
  const useGpuPath = hasCompute();

  const group = new THREE.Group();
  group.name = 'gpu-snow';

  const powderGeo = new THREE.OctahedronGeometry(1, 0);
  const crystalGeo = createDelicateCrystalGeometry();
  const hexGeo = new THREE.CylinderGeometry(1, 1, 0.08, 6);

  const geometries = [powderGeo, crystalGeo, hexGeo];
  const materials = [];
  const meshes = [];

  // Shared helper to wire GPU storage-buffer vertex transform + rotated view normal
  function attachGpuParticleNodes(mat, startOffset, flatY) {
    const idx = instanceIndex.add(uint(startOffset));
    const posVis = posLifeBuf.element(idx);
    const rotSize = rotBuf.element(idx);

    const p = posVis.xyz;
    const rawVis = clamp(posVis.w, 0.0, 1.0);
    // Smoothstep ease on vis for velvety pop-free fade in/out
    const smoothVis = rawVis.mul(rawVis).mul(float(3.0).sub(rawVis.mul(2.0)));
    const euler = rotSize.xyz;
    const sz = rotSize.w.mul(smoothVis);

    const localScaled = positionLocal.mul(vec3(sz, sz.mul(flatY), sz));
    mat.positionNode = rotate(localScaled, euler).add(p);

    const vRotNormalView = varying(
      transformNormalToView(rotate(normalLocal, euler)),
      'vGpuSnowNormalView'
    );
    const vSmoothVis = varying(smoothVis, 'vGpuSnowVis');

    mat.normalNode = normalize(vRotNormalView);
    const viewFacing = dot(normalize(vRotNormalView), normalize(positionView.negate())).abs();
    return { viewFacing, vSmoothVis };
  }

  // Fallback helper for WebGL2 (no compute): populate static InstancedMesh matrices once
  const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion();
  const _s = new THREE.Vector3(), _e = new THREE.Euler();

  for (const kind of kinds) {
    let geo, mat;

    if (kind.name === 'powder') {
      geo = powderGeo;
      mat = new THREE.MeshPhysicalNodeMaterial({
        color: 0xf4f8ff,
        roughness: 0.42,
        metalness: 0.04,
        clearcoat: 0.35,
        clearcoatRoughness: 0.2
      });
      if (useGpuPath) {
        const { vSmoothVis } = attachGpuParticleNodes(mat, kind.start, kind.flatY);
        mat.emissiveNode = vec3(0.065, 0.068, 0.08).mul(vSmoothVis);
      } else {
        mat.emissiveNode = vec3(0.065, 0.068, 0.08);
      }
    } else if (kind.name === 'crystal') {
      geo = crystalGeo;
      mat = new THREE.MeshPhysicalNodeMaterial({
        color: 0xe8f2ff,
        roughness: 0.28,
        metalness: 0.0,
        clearcoat: 0.75,
        clearcoatRoughness: 0.08,
        sheen: 0.75,
        sheenColor: new THREE.Color(0.65, 0.80, 1.0),
        side: THREE.DoubleSide
      });
      if (useGpuPath) {
        const { viewFacing, vSmoothVis } = attachGpuParticleNodes(mat, kind.start, kind.flatY);
        // Soft icy sheen + gentle crystalline glint, scaled by smoothVis
        const glint = viewFacing.pow(20.0).mul(0.55);
        mat.emissiveNode = vec3(0.085, 0.10, 0.125).add(vec3(0.42, 0.56, 0.78).mul(glint)).mul(vSmoothVis);
      } else {
        const vf = dot(normalize(transformNormalToView(normalLocal)), normalize(positionView.negate())).abs();
        mat.emissiveNode = vec3(0.085, 0.10, 0.125).add(vec3(0.42, 0.56, 0.78).mul(vf.pow(20.0).mul(0.55)));
      }
    } else {
      // Metallic glitter sequins (champagne gold, pearl silver, muted ruby)
      geo = hexGeo;
      const c = new THREE.Color(...kind.color);
      mat = new THREE.MeshPhysicalNodeMaterial({
        color: c,
        metalness: 0.86,
        roughness: 0.22,
        envMap,
        envMapIntensity: 0.95
      });
      if (useGpuPath) {
        const { viewFacing, vSmoothVis } = attachGpuParticleNodes(mat, kind.start, kind.flatY);
        // Crisp camera-facing pinpoint glint capped so it never blooms into neon orbs
        const flash = min(viewFacing.pow(44.0).mul(kind.flashGain), float(kind.flashGain));
        mat.emissiveNode = vec3(c.r, c.g, c.b).mul(flash.add(kind.ambientGlow)).mul(vSmoothVis);
      } else {
        const vf = dot(normalize(transformNormalToView(normalLocal)), normalize(positionView.negate())).abs();
        const flash = min(vf.pow(44.0).mul(kind.flashGain), float(kind.flashGain));
        mat.emissiveNode = vec3(c.r, c.g, c.b).mul(flash.add(kind.ambientGlow));
      }
    }

    materials.push(mat);

    const mesh = new THREE.InstancedMesh(geo, mat, kind.count);
    mesh.frustumCulled = false;
    mesh.name = 'gpu-particles-' + kind.name;

    if (!useGpuPath) {
      // Graceful WebGL2 fallback: place initial particles statically via instanceMatrix
      for (let j = 0; j < kind.count; j++) {
        const o = (kind.start + j) * 4;
        const vis0 = posArr[o + 3];
        const sz0 = rotArr[o + 3] * vis0;
        _p.set(posArr[o], posArr[o + 1], posArr[o + 2]);
        _e.set(rotArr[o], rotArr[o + 1], rotArr[o + 2]);
        _q.setFromEuler(_e);
        _s.set(sz0, sz0 * kind.flatY, sz0);
        _m.compose(_p, _q, _s);
        mesh.setMatrixAt(j, _m);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }

    group.add(mesh);
    meshes.push(mesh);
  }

  // -------------------------------------------------------------------------
  // CPU-side state (shake energy + approximate airborne estimator)
  // -------------------------------------------------------------------------
  let shake = 0;
  let airborneEst = actualAmbientTarget;
  let timeAcc = 0;
  let frameStep = 1;
  let disposed = false;

  const _gVec = new THREE.Vector3();
  const _aVec = new THREE.Vector3();

  async function init() {
    if (disposed || !hasCompute()) return;
    uDt.value = 0;
    uDrag.value = 1;
    uKick.value = 0;
    uShake.value = 0;
    uLoopPhase.value = 0;
    await renderer.computeAsync(computeStep);
  }

  function update(dt, gLocal, accLocal, loopPhase = 0) {
    if (disposed) return;
    const h = Math.min(Math.max(dt || 0, 0), 1 / 20);
    if (h <= 0) return;

    timeAcc += h;
    frameStep = (frameStep + 1) >>> 0;
    if (frameStep === 0) frameStep = 1;

    // Local down unit vector
    readVec3(gLocal, _gVec, 0, -9.8, 0);
    const gm = _gVec.length();
    if (gm > 1e-6) _gVec.divideScalar(gm);
    else _gVec.set(0, -1, 0);

    // Local ornament acceleration -> shake energy & inertial pseudo-force (-accLocal)
    readVec3(accLocal, _aVec, 0, 0, 0);
    const dev = _aVec.length();

    shake = Math.min(
      cfg.shakeMax,
      shake * Math.exp(-h / cfg.shakeDecayTau) + Math.max(0, dev - cfg.shakeThreshold) * h * cfg.shakeGain
    );
    const kick = Math.max(0, dev - cfg.kickThreshold);

    // Update CPU-side approximate airborne estimate (mirrors GPU launch/settle rates)
    const shakeLift = Math.max(0, shake - 1.15);
    const launchProb = Math.min(1, kick * h * 0.95 + shakeLift * h * 0.65);
    if (launchProb > 0) {
      airborneEst += (N - airborneEst) * launchProb;
    }
    if (shake < cfg.settleShakeMax) {
      // Empirically matched resettling time constant (~5.2 s after shake < 1.15 -> full settle in ~12-20 s)
      const target = shake < cfg.calmShakeMax ? actualAmbientTarget : actualAmbientTarget * 0.6;
      const tau = airborneEst > target ? 5.2 : 2.5;
      airborneEst = target + (airborneEst - target) * Math.exp(-h / tau);
    }
    airborneEst = Math.max(0, Math.min(N, airborneEst));

    // Dispatch compute kernel on WebGPU (skip gracefully on WebGL2)
    if (!hasCompute()) return;

    uDt.value = h;
    uTime.value = timeAcc;
    uLoopPhase.value = loopPhase;
    uLoopT.value = loopPhase * LOOP;
    uFrameStep.value = frameStep;
    uDown.value.copy(_gVec);
    uInertial.value.copy(_aVec).negate();
    uShake.value = shake;
    uKick.value = kick;
    uDrag.value = Math.exp(-h * cfg.dragRate);

    renderer.compute(computeStep);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const m of meshes) {
      group.remove(m);
      m.dispose?.();
    }
    for (const g of geometries) g.dispose();
    for (const mat of materials) mat.dispose();
    baked.texture.dispose();
    computeStep.dispose?.();
  }

  return {
    group,
    init,
    update,
    get shake() { return shake; },
    get airborne() { return Math.round(airborneEst); },
    dispose,
    // Non-breaking internals exposed for verification / testing
    count: N,
    ambientTarget: actualAmbientTarget,
    isWebGPU: useGpuPath,
    buffers: { posLife: posLifeBuf, velState: velStateBuf, rot: rotBuf, prop: propBuf },
    kinds: kinds.map((k) => ({ name: k.name, start: k.start, count: k.count }))
  };
}
