// Snowy Alpine firs/spruces: multi-tiered drooping jagged boughs, dark spruce needles
// with snow resting on the upper branch tiers, per-instance variation (height, lean, tint,
// snow load), and a gentle GPU wind sway.
import * as THREE from 'three/webgpu';
import {
  vec3, float, mix, smoothstep, clamp, sin, cos,
  positionLocal, positionGeometry, positionWorld, normalWorld, cameraPosition,
  normalize, dot, max, pow, floor, hash, step, attribute, mx_noise_float,
} from 'three/tsl';
import { buildFirGeometry } from './geometry.js';
import { rad as lrad } from '../loopNodes.js';

export function createPineMaterial({ uTime, moonDir, enableSway = true, isHero = false }) {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.91, metalness: 0.0 });
  const vCol = attribute('color', 'vec3'); // r = snowWeight, g = isBark, b = tipFactor

  if (enableSway) {
    const aPine = attribute('aPine', 'vec3'); // x = tint, y = snowLoad, z = phase
    const h = clamp(positionLocal.y.div(2.05), 0.0, 1.0);
    const bend = h.mul(h);
    const ph = aPine.z.mul(40.0);
    const sx = sin(uTime.mul(lrad(0.85)).add(ph)).mul(0.055).add(sin(uTime.mul(lrad(1.9)).add(ph.mul(1.7))).mul(0.015)).mul(bend);
    const sz = cos(uTime.mul(lrad(0.65)).add(ph.mul(0.8))).mul(0.038).mul(bend);
    mat.positionNode = positionLocal.add(vec3(sx, float(0.0), sz));
  }

  const isBark = vCol.g;
  const baseSnowW = vCol.r;
  const tipFactor = vCol.b;

  // Needle variation: deep winter spruce-blue-green, slightly richer/deeper in interior
  const nFine = mx_noise_float(positionWorld.mul(1.6)).mul(0.5).add(0.5);
  const nClump = mx_noise_float(positionGeometry.mul(6.5)).mul(0.5).add(0.5);

  let needleCol;
  let snowLoad;
  if (!isHero) {
    const aPine = attribute('aPine', 'vec3');
    const cSpruceA = vec3(0.016, 0.044, 0.038); // deep dark boreal spruce
    const cSpruceB = vec3(0.024, 0.054, 0.032); // deep pine green
    const cSpruceC = vec3(0.014, 0.036, 0.048); // cold blue-spruce
    needleCol = mix(mix(cSpruceA, cSpruceB, smoothstep(0.0, 0.5, aPine.x)), cSpruceC, smoothstep(0.5, 1.0, aPine.x));
    needleCol = needleCol.mul(tipFactor.mul(0.45).add(0.68)).mul(nFine.mul(0.25).add(0.88));
    snowLoad = aPine.y;
  } else {
    // Hero Christmas tree: slightly richer, lusher emerald-spruce so warm bulbs sing against it
    needleCol = mix(vec3(0.014, 0.042, 0.028), vec3(0.028, 0.072, 0.044), tipFactor.mul(0.7).add(nFine.mul(0.3)));
    snowLoad = float(0.45); // lighter frost/snow dusting on the plaza tree so the ornaments shine!
  }

  const barkCol = vec3(0.055, 0.038, 0.028).mul(nFine.mul(0.3).add(0.85));
  // Generous pillowed snow resting across the upper bough arches, leaving drooping tips & undersides dark spruce!
  const up = smoothstep(0.14, 0.58, normalWorld.y.add(nClump.mul(0.26).sub(0.06)));
  const snowMask = clamp(baseSnowW.mul(up).mul(snowLoad.mul(0.65).add(0.75)), 0.0, 1.0);
  const snowSharp = smoothstep(0.22, 0.62, snowMask).mul(float(1).sub(isBark));

  const snowCol = mix(vec3(0.42, 0.49, 0.63), vec3(0.66, 0.72, 0.85), nClump.mul(0.42).add(up.mul(0.58)));
  const col = mix(mix(needleCol, snowCol, snowSharp), barkCol, isBark);

  mat.colorNode = col;
  mat.roughnessNode = mix(float(0.92), float(0.82), snowSharp);

  // Tiny whisper of moonlight glint on snowy bough tips
  const gl = hash(floor(positionWorld.mul(7.0)).dot(vec3(1, 57, 113)));
  const halfVec = normalize(normalize(cameraPosition.sub(positionWorld)).add(moonDir));
  const glint = step(0.996, gl).mul(pow(max(dot(halfVec, normalWorld), 0.0), 6.0));
  mat.emissiveNode = vec3(0.6, 0.72, 0.92).mul(glint).mul(snowSharp).mul(0.9);

  return mat;
}

export function buildPines({ scene, uTime, moonDir, r, groundY, free }) {
  const pines = [];
  for (let k = 0; k < 2800 && pines.length < 650; k++) {
    const x = (r() * 2 - 1) * 142;
    const z = 22 - r() * 202;
    const inVillage = Math.abs(x) < 60 && z < -2 && z > -98;
    if (inVillage && r() < 0.86) continue;
    if (!free(x, z, 1.5)) continue;
    if (Math.abs(x) < 16 && z > 3) continue; // keep foreground open
    // Keep a clean sightline corridor directly in front of the plaza Christmas tree & church
    if (x > -14 && x < 16 && z > -28 && z < 8) continue;
    const s = 3.1 + r() * 4.8 + (inVillage ? 0 : r() * 3.4);
    const aspect = 0.82 + r() * 0.3;
    const leanX = (r() - 0.5) * 0.08;
    const leanZ = (r() - 0.5) * 0.08;
    const yaw = r() * Math.PI * 2;
    const tint = r();
    const snowLoad = 0.55 + r() * 0.45;
    const phase = r();
    pines.push({ x, y: groundY(x, z) - 0.35, z, s, aspect, leanX, leanZ, yaw, tint, snowLoad, phase });
  }

  const pineGeo = buildFirGeometry({
    tiers: 6,
    baseRadius: 0.74,
    height: 2.08,
    trunkHeight: 0.36,
    lobesBase: 7,
    droopStrength: 0.13,
    jagged: 0.2,
    seed: 29,
  });

  const N = pines.length;
  const aPine = new Float32Array(N * 3);
  pines.forEach((p, i) => {
    aPine[i * 3] = p.tint;
    aPine[i * 3 + 1] = p.snowLoad;
    aPine[i * 3 + 2] = p.phase;
  });
  pineGeo.setAttribute('aPine', new THREE.InstancedBufferAttribute(aPine, 3));

  const pineMat = createPineMaterial({ uTime, moonDir, enableSway: true, isHero: false });
  const pineMesh = new THREE.InstancedMesh(pineGeo, pineMat, N);

  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), P = new THREE.Vector3(), Sc = new THREE.Vector3();
  pines.forEach((p, i) => {
    E.set(p.leanX, p.yaw, p.leanZ, 'YXZ');
    Q.setFromEuler(E);
    M.compose(P.set(p.x, p.y, p.z), Q, Sc.set(p.s * p.aspect, p.s, p.s * p.aspect));
    pineMesh.setMatrixAt(i, M);
  });

  scene.add(pineMesh);
  return { pineMesh, count: N };
}
