// GPU-driven sleigh magic trail (2 draw calls total, zero per-frame allocations):
//   1. Instanced stardust sprites (TSL ring buffer): warm gold/ivory sparkles from both
//      sleigh runners, tiny bright flecks kicked from reindeer hooves, and a faint ruby
//      sparkle trace from Rudolph's nose.
//   2. Dual gossamer runner ribbons (single pre-allocated BufferGeometry + TSL shader)
//      fading softly over ~1.75 s.
//
// Emission is strictly distance-driven (via DistanceEmitter), scaling naturally with speed
// without gaps or bursts on frame hitches, and resets cleanly whenever a pass changes.
import * as THREE from 'three/webgpu';
import {
  vec2, vec3, float, mix, smoothstep, length, exp, pow, max, abs, sin, cos, clamp,
  step, uv, attribute, instancedBufferAttribute,
} from 'three/tsl';
import { HOOF_OFFSETS } from '../team.js';
import { DistanceEmitter, RibbonHistory } from './trailMath.js';
import { rad as lrad } from '../loopNodes.js';

const MAX_PARTICLES = 1400;
const RIBBON_CAP = 84;
const RIBBON_LIFE = 1.75;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createSleighTrail({ scene, uTime, uAge = uTime, team }) {
  // uTime drives twinkle/shimmer (loop-snapped rates); uAge is the clock particle ages use
  let rand = mulberry32(20261225);

  // -------------------------------------------------------------------------
  // 1. GPU Stardust Sprites (1 instanced draw call, single ring buffer)
  // -------------------------------------------------------------------------
  const startArr = new Float32Array(MAX_PARTICLES * 4);
  const velArr = new Float32Array(MAX_PARTICLES * 4);
  const paramArr = new Float32Array(MAX_PARTICLES * 4);
  // Mark every slot dead at startup
  for (let i = 0; i < MAX_PARTICLES; i++) {
    startArr[i * 4 + 3] = -1000;
    velArr[i * 4 + 3] = 1;
  }

  const startAttr = new THREE.InstancedBufferAttribute(startArr, 4);
  const velAttr = new THREE.InstancedBufferAttribute(velArr, 4);
  const paramAttr = new THREE.InstancedBufferAttribute(paramArr, 4);
  startAttr.setUsage(THREE.DynamicDrawUsage);
  velAttr.setUsage(THREE.DynamicDrawUsage);
  paramAttr.setUsage(THREE.DynamicDrawUsage);

  const spriteMat = new THREE.SpriteNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });

  {
    const aStart = instancedBufferAttribute(startAttr);
    const aVel = instancedBufferAttribute(velAttr);
    const aParam = instancedBufferAttribute(paramAttr);

    const rawAge = uAge.sub(aStart.w);
    const age = max(rawAge, float(0.0));
    const life = max(aVel.w, float(0.05));
    const u = clamp(age.div(life), float(0.0), float(1.0));
    const alive = step(float(0.0), rawAge).mul(step(u, float(0.999)));

    const size = aParam.x;
    const seed = aParam.y;
    const kind = aParam.z;
    const hue = aParam.w;

    // Velocity inheritance with smooth air drag + gentle downward drift + micro-flutter
    const drag = float(1.75);
    const dragFactor = float(1.0).sub(exp(age.mul(drag.negate()))).div(drag);
    const grav = mix(float(0.46), float(0.24), step(float(1.5), kind));
    const driftY = age.mul(age).mul(grav.negate());
    const swirlX = sin(age.mul(3.1).add(seed.mul(37.1))).mul(0.16).mul(age);
    const swirlZ = cos(age.mul(2.5).add(seed.mul(23.7))).mul(0.16).mul(age);

    spriteMat.positionNode = aStart.xyz
      .add(aVel.xyz.mul(dragFactor))
      .add(vec3(swirlX, driftY, swirlZ));

    // Organic sparkle twinkle (crisp shimmer peaks kiss the bloom threshold)
    const freq = mix(float(7.5), float(16.0), seed);
    const wave = sin(uTime.mul(lrad(freq)).add(seed.mul(62.83))).mul(0.5).add(0.5);
    const peak = pow(wave, float(2.4));
    const twinkle = mix(float(0.35), float(1.35), peak);

    const fadeIn = smoothstep(float(0.0), float(0.06), u);
    const fadeOut = pow(float(1.0).sub(u), float(1.8));
    const env = fadeIn.mul(fadeOut).mul(alive);

    spriteMat.scaleNode = size
      .mul(mix(float(0.68), float(1.18), peak))
      .mul(float(1.0).sub(u.mul(0.48)))
      .mul(alive);

    // Delicate 4-point star glint + pinpoint core + subtle halo (fine fairy dust, never smoky)
    const q = uv().sub(0.5).mul(2.0);
    const r = length(q);
    const core = exp(r.mul(r).mul(-18.0));
    const crossH = exp(abs(q.x).mul(-13.0)).mul(exp(abs(q.y).mul(-3.2)));
    const crossV = exp(abs(q.y).mul(-13.0)).mul(exp(abs(q.x).mul(-3.2)));
    const halo = pow(smoothstep(float(1.0), float(0.0), r), float(2.8)).mul(0.26);
    const shape = clamp(core.add(crossH.add(crossV).mul(0.42)).add(halo), float(0.0), float(1.6))
      .mul(smoothstep(float(1.0), float(0.72), r));

    // Colour by particle kind:
    //   0: warm champagne-gold sleigh runner stardust
    //   1: delicate ivory / pale-gold reindeer hoof sparkles
    //   2: faint ruby-warm Rudolph nose sparkle trace
    const runnerCol = mix(vec3(1.0, 0.76, 0.30), vec3(1.0, 0.94, 0.78), hue);
    const hoofCol = mix(vec3(1.0, 0.88, 0.62), vec3(0.95, 0.96, 1.0), hue);
    const noseCol = mix(vec3(1.0, 0.22, 0.12), vec3(1.0, 0.50, 0.30), hue);
    const baseCol = mix(
      mix(runnerCol, hoofCol, smoothstep(float(0.3), float(0.7), kind)),
      noseCol,
      smoothstep(float(1.3), float(1.7), kind),
    );

    const hdrBoost = mix(float(1.25), float(3.0), peak);
    spriteMat.colorNode = baseCol.mul(hdrBoost);
    spriteMat.opacityNode = shape.mul(env).mul(twinkle).mul(0.72);
  }

  const sprites = new THREE.Sprite(spriteMat);
  sprites.count = MAX_PARTICLES;
  sprites.frustumCulled = false;
  sprites.renderOrder = 4;
  scene.add(sprites);

  let writeIdx = 0;
  let particlesDirty = false;
  function spawnParticle(x, y, z, birth, vx, vy, vz, life, size, kind) {
    const i4 = writeIdx * 4;
    startArr[i4] = x;
    startArr[i4 + 1] = y;
    startArr[i4 + 2] = z;
    startArr[i4 + 3] = birth;
    velArr[i4] = vx;
    velArr[i4 + 1] = vy;
    velArr[i4 + 2] = vz;
    velArr[i4 + 3] = life;
    paramArr[i4] = size;
    paramArr[i4 + 1] = rand();
    paramArr[i4 + 2] = kind;
    paramArr[i4 + 3] = rand();
    writeIdx = (writeIdx + 1) % MAX_PARTICLES;
    particlesDirty = true;
  }

  // -------------------------------------------------------------------------
  // 2. Dual Gossamer Runner Ribbons (1 draw call for both runners combined)
  // -------------------------------------------------------------------------
  const vertsPerRibbon = RIBBON_CAP * 2;
  const totalVerts = vertsPerRibbon * 2;
  const ribbonPos = new Float32Array(totalVerts * 3);
  const ribbonMeta = new Float32Array(totalVerts * 4);
  for (let i = 0; i < totalVerts; i++) ribbonMeta[i * 4] = -1000;

  const indices = new Uint16Array(2 * (RIBBON_CAP - 1) * 6);
  let idxPtr = 0;
  for (let r = 0; r < 2; r++) {
    const base = r * vertsPerRibbon;
    for (let s = 0; s < RIBBON_CAP - 1; s++) {
      const a = base + s * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices[idxPtr++] = a; indices[idxPtr++] = b; indices[idxPtr++] = c;
      indices[idxPtr++] = b; indices[idxPtr++] = d; indices[idxPtr++] = c;
    }
  }

  const ribbonGeo = new THREE.BufferGeometry();
  const rPosAttr = new THREE.BufferAttribute(ribbonPos, 3);
  const rMetaAttr = new THREE.BufferAttribute(ribbonMeta, 4);
  rPosAttr.setUsage(THREE.DynamicDrawUsage);
  rMetaAttr.setUsage(THREE.DynamicDrawUsage);
  ribbonGeo.setAttribute('position', rPosAttr);
  ribbonGeo.setAttribute('aMeta', rMetaAttr);
  ribbonGeo.setIndex(new THREE.BufferAttribute(indices, 1));

  const ribbonMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  {
    const aMeta = attribute('aMeta', 'vec4');
    const rawAge = uAge.sub(aMeta.x);
    const age = max(rawAge, float(0.0));
    const u = clamp(age.div(float(RIBBON_LIFE)), float(0.0), float(1.0));
    const alive = step(float(0.0), rawAge).mul(step(u, float(0.999)));

    const fadeHead = smoothstep(float(0.0), float(0.045), u);
    const fadeTail = pow(float(1.0).sub(u), float(2.2));
    const cross = exp(aMeta.y.mul(aMeta.y).mul(-5.8));
    const shimmer = sin(aMeta.z.mul(16.0).sub(uTime.mul(lrad(4.5))).add(aMeta.w.mul(3.14))).mul(0.22).add(0.78);

    const col = mix(vec3(1.0, 0.90, 0.65), vec3(1.0, 0.68, 0.28), u).mul(1.3);
    ribbonMat.colorNode = col;
    ribbonMat.opacityNode = alive.mul(fadeHead).mul(fadeTail).mul(cross).mul(shimmer).mul(0.23);
  }

  const ribbonMesh = new THREE.Mesh(ribbonGeo, ribbonMat);
  ribbonMesh.frustumCulled = false;
  ribbonMesh.renderOrder = 3;
  scene.add(ribbonMesh);

  const ribbons = [
    new RibbonHistory(RIBBON_CAP, 0.24, 14),
    new RibbonHistory(RIBBON_CAP, 0.24, 14),
  ];

  // -------------------------------------------------------------------------
  // Distance-based emitters (runners + reindeer hooves + Rudolph's nose)
  // -------------------------------------------------------------------------
  const runnerEmitters = [
    new DistanceEmitter(0.16, 48, 14),
    new DistanceEmitter(0.16, 48, 14),
  ];
  const hoofEmitters = team.deer.map(() => new DistanceEmitter(0.65, 20, 14));
  const noseEmitter = new DistanceEmitter(0.34, 24, 14);

  // Scratch vectors (zero per-frame allocations)
  const _wPos = new THREE.Vector3();
  const _camPos = new THREE.Vector3();
  const _tan = new THREE.Vector3();
  const _toCam = new THREE.Vector3();
  const _side = new THREE.Vector3();
  const _upFallback = new THREE.Vector3(0, 1, 0);

  // reset(seed): with a seed, also restart the RNG and ring buffer so a replay is bit-identical
  function reset(seed) {
    if (seed !== undefined) { rand = mulberry32(seed); writeIdx = 0; }
    for (let i = 0; i < MAX_PARTICLES; i++) {
      startArr[i * 4 + 3] = -1000;
    }
    startAttr.needsUpdate = true;
    for (let i = 0; i < totalVerts; i++) {
      ribbonMeta[i * 4] = -1000;
      ribbonPos[i * 3] = 0; ribbonPos[i * 3 + 1] = -999; ribbonPos[i * 3 + 2] = 0;
    }
    rPosAttr.needsUpdate = true;
    rMetaAttr.needsUpdate = true;
    ribbons[0].reset();
    ribbons[1].reset();
    runnerEmitters[0].reset();
    runnerEmitters[1].reset();
    for (const e of hoofEmitters) e.reset();
    noseEmitter.reset();
    particlesDirty = false;
  }

  function updateRibbonGeometry(rIdx, hist, cameraPos, t) {
    const baseVert = rIdx * vertsPerRibbon;
    const count = hist.count;
    const data = hist.data;

    if (count < 2) {
      for (let s = 0; s < RIBBON_CAP; s++) {
        const v0 = baseVert + s * 2;
        ribbonMeta[v0 * 4] = -1000;
        ribbonMeta[(v0 + 1) * 4] = -1000;
      }
      return;
    }

    for (let s = 0; s < RIBBON_CAP; s++) {
      const v0 = baseVert + s * 2;
      const v1 = v0 + 1;
      if (s >= count) {
        // Collapse trailing unused vertices to the newest point with dead birthTime
        const lastOff = hist.getOffset(count - 1);
        const lx = data[lastOff], ly = data[lastOff + 1], lz = data[lastOff + 2];
        ribbonPos[v0 * 3] = lx; ribbonPos[v0 * 3 + 1] = ly; ribbonPos[v0 * 3 + 2] = lz;
        ribbonPos[v1 * 3] = lx; ribbonPos[v1 * 3 + 1] = ly; ribbonPos[v1 * 3 + 2] = lz;
        ribbonMeta[v0 * 4] = -1000;
        ribbonMeta[v1 * 4] = -1000;
        continue;
      }

      const off = hist.getOffset(s);
      const px = data[off], py = data[off + 1], pz = data[off + 2];
      const birth = data[off + 3];

      // Tangent along ribbon
      const prevOff = hist.getOffset(Math.max(0, s - 1));
      const nextOff = hist.getOffset(Math.min(count - 1, s + 1));
      _tan.set(data[nextOff] - data[prevOff], data[nextOff + 1] - data[prevOff + 1], data[nextOff + 2] - data[prevOff + 2]);
      if (_tan.lengthSq() < 1e-8) _tan.set(1, 0, 0);
      else _tan.normalize();

      // Billboard ribbon normal toward camera so the delicate sheen reads from any angle
      _toCam.set(cameraPos.x - px, cameraPos.y - py, cameraPos.z - pz);
      if (_toCam.lengthSq() < 1e-6) _toCam.set(0, 0, 1);
      else _toCam.normalize();
      _side.crossVectors(_tan, _toCam);
      if (_side.lengthSq() < 1e-6) _side.crossVectors(_tan, _upFallback);
      _side.normalize();

      const age = Math.max(0, t - birth);
      const uAge = Math.min(1, age / RIBBON_LIFE);
      // Taper gently from crisp ~0.075 m at the runner tip to ~0.025 m as it dissolves
      const halfW = (0.078 * (1 - 0.65 * uAge)) * (1 - 0.25 * Math.max(0, 1 - s * 0.5));
      // Slight gentle downward sag with age so ribbon stays aligned with drifting stardust
      const sagY = -0.14 * age * age;

      const sx = _side.x * halfW, sy = _side.y * halfW, sz = _side.z * halfW;
      ribbonPos[v0 * 3] = px - sx; ribbonPos[v0 * 3 + 1] = py + sagY - sy; ribbonPos[v0 * 3 + 2] = pz - sz;
      ribbonPos[v1 * 3] = px + sx; ribbonPos[v1 * 3 + 1] = py + sagY + sy; ribbonPos[v1 * 3 + 2] = pz + sz;

      const alongU = s / Math.max(1, count - 1);
      ribbonMeta[v0 * 4] = birth; ribbonMeta[v0 * 4 + 1] = -1; ribbonMeta[v0 * 4 + 2] = alongU; ribbonMeta[v0 * 4 + 3] = rIdx;
      ribbonMeta[v1 * 4] = birth; ribbonMeta[v1 * 4 + 1] = 1; ribbonMeta[v1 * 4 + 2] = alongU; ribbonMeta[v1 * 4 + 3] = rIdx;
    }
  }

  function update(t, dt, camera, { emit = true } = {}) {
    if (!emit) return;
    _camPos.copy(camera.position);

    // 1. Both sleigh runners: golden stardust sparkles + gossamer runner ribbons
    const runners = team.sleigh.runners;
    for (let r = 0; r < 2; r++) {
      _wPos.copy(runners[r]).applyMatrix4(team.sleigh.body.matrixWorld);
      ribbons[r].push(_wPos.x, _wPos.y, _wPos.z, t, 0, 1, 0);
      runnerEmitters[r].step(_wPos.x, _wPos.y, _wPos.z, t, (ex, ey, ez, et, vx, vy, vz) => {
        // Inherit ~22% velocity + delicate outward mist scatter
        const jx = (rand() - 0.5) * 0.14;
        const jy = (rand() - 0.5) * 0.10;
        const jz = (rand() - 0.5) * 0.14;
        const svx = vx * 0.22 + (rand() - 0.5) * 1.15;
        const svy = vy * 0.16 + (rand() - 0.55) * 0.72;
        const svz = vz * 0.22 + (rand() - 0.5) * 1.15;
        const life = 1.55 + rand() * 1.05;
        const size = 0.095 + rand() * 0.145;
        spawnParticle(ex + jx, ey + jy, ez + jz, et, svx, svy, svz, life, size, 0);
      });
    }

    // 2. Reindeer hoof sparkles: fine champagne flecks kicked behind galloping hooves
    for (let i = 0; i < team.deer.length; i++) {
      const d = team.deer[i];
      const hoofLocal = HOOF_OFFSETS[i & 1];
      _wPos.copy(hoofLocal).applyMatrix4(d.root.matrixWorld);
      hoofEmitters[i].step(_wPos.x, _wPos.y, _wPos.z, t, (ex, ey, ez, et, vx, vy, vz) => {
        const svx = vx * 0.16 + (rand() - 0.5) * 0.55;
        const svy = vy * 0.14 - 0.15 + (rand() - 0.5) * 0.35;
        const svz = vz * 0.16 + (rand() - 0.5) * 0.55;
        const life = 0.75 + rand() * 0.65;
        const size = 0.055 + rand() * 0.075;
        spawnParticle(ex, ey, ez, et, svx, svy, svz, life, size, 1);
      });
    }

    // 3. Rudolph's nose: faint ruby-red sparkle trace
    if (team.rudolph.nose) {
      team.rudolph.nose.getWorldPosition(_wPos);
      noseEmitter.step(_wPos.x, _wPos.y, _wPos.z, t, (ex, ey, ez, et, vx, vy, vz) => {
        const svx = vx * 0.18 + (rand() - 0.5) * 0.35;
        const svy = vy * 0.15 + (rand() - 0.5) * 0.25;
        const svz = vz * 0.18 + (rand() - 0.5) * 0.35;
        const life = 0.65 + rand() * 0.55;
        const size = 0.055 + rand() * 0.065;
        spawnParticle(ex, ey, ez, et, svx, svy, svz, life, size, 2);
      });
    }

    if (particlesDirty) {
      startAttr.needsUpdate = true;
      velAttr.needsUpdate = true;
      paramAttr.needsUpdate = true;
      particlesDirty = false;
    }

    updateRibbonGeometry(0, ribbons[0], _camPos, t);
    updateRibbonGeometry(1, ribbons[1], _camPos, t);
    rPosAttr.needsUpdate = true;
    rMetaAttr.needsUpdate = true;
  }

  return {
    sprites,
    ribbonMesh,
    update,
    reset,
    drawCalls: 2,
  };
}
