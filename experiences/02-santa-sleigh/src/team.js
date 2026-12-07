// The team: 9 reindeer (CC0 Quaternius stag, real Gallop clip), the CC0 sleigh, a
// procedural Santa with his sack, harness traces with little gold bells, reins.
// Look: mostly dark (moon rim light), with warm accents (sleigh lanterns, red & gold sleigh,
// Rudolph's nose).
import * as THREE from 'three/webgpu';
import { uniform, vec3, float, mix, smoothstep, pow, max, dot, normalize, normalView, positionViewDirection, sin, color } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

export const DEER_SCALE = 0.34;     // stag is ~5.4 units tall (antlers included) -> ~1.85 m
export const SLEIGH_SCALE = 1.45;   // sleigh is 1.9 long -> ~2.75 m
export const PAIR_GAP = 2.45;
export const PAIRS = 4;
export const SLEIGH_D = PAIRS * PAIR_GAP + 2.9;
export const PAIR_HALF = 0.62;
export const NOSE = new THREE.Vector3(0, 1.17, 1.19);   // muzzle tip in reindeer root space (rest pose)
export const HOOF_OFFSETS = [
  new THREE.Vector3(-0.14, 0.12, -0.42),
  new THREE.Vector3(0.14, 0.12, -0.42),
];

// moonlight rim: brightens grazing-angle normals (the silhouette edge) in a cool tone
const fresnel = () => pow(float(1).sub(max(dot(normalView, positionViewDirection), 0)), 3.0);
function rimMaterial(src, { dim = 0.42, rim = 0.5, rimColor = new THREE.Color(0.55, 0.65, 0.95) } = {}) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: src.roughness ?? 0.8, metalness: src.metalness ?? 0 });
  if (src.map) m.map = src.map;
  if (src.normalMap) m.normalMap = src.normalMap;
  if (src.metalnessMap) { m.metalnessMap = src.metalnessMap; m.roughnessMap = src.roughnessMap; }
  m.color.copy(src.color ?? new THREE.Color(1, 1, 1)).multiplyScalar(dim);
  m.emissiveNode = vec3(rimColor.r, rimColor.g, rimColor.b).mul(fresnel()).mul(rim);
  return m;
}

export async function loadTeam(scene) {
  const L = new GLTFLoader();
  const base = import.meta.env.BASE_URL;
  const [stag, sleighG] = await Promise.all([L.loadAsync(`${base}models/stag.glb`), L.loadAsync(`${base}models/sleigh.glb`)]);
  const gallop = stag.animations.find((a) => a.name === 'Gallop');

  // shared reindeer materials (cloned per model only for Rudolph's nose)
  const matCache = new Map();
  const deerMat = (m) => {
    if (!matCache.has(m)) matCache.set(m, rimMaterial(m, { dim: m.name === 'Material.003' ? 0.5 : 0.55, rim: 0.55 }));
    return matCache.get(m);
  };

  const deer = [];
  const makeDeer = (phase, rudolph = false) => {
    const root = new THREE.Group();
    const model = SkeletonUtils.clone(stag.scene);
    model.scale.setScalar(DEER_SCALE);
    model.traverse((o) => {
      if (o.isMesh) { o.material = deerMat(o.material); o.frustumCulled = false; }
    });
    root.add(model);
    const mixer = new THREE.AnimationMixer(model);
    const act = mixer.clipAction(gallop); act.play(); act.time = phase * gallop.duration;
    const head = model.getObjectByName('Head');
    const d = {
      root, model, mixer, act, head, phase,
      q: new THREE.Quaternion(),
      prevRight: new THREE.Vector3(1, 0, 0),
      bank: 0, ox: 0, oy: 0, vx: 0, vy: 0,
      init: false,
    };
    if (rudolph) {
      // glowing nose at the muzzle tip (bone space, found by eye) + a small red light
      // place it in root space at the muzzle (rest pose), then re-parent to the head bone
      const nose = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 12), new THREE.MeshBasicNodeMaterial());
      const pulse = uniform(1);
      nose.material.colorNode = vec3(9.0, 0.3, 0.12).mul(pulse);
      root.add(nose);
      nose.position.copy(NOSE);
      root.updateMatrixWorld(true);
      head.attach(nose);
      const light = new THREE.PointLight(0xff2a10, 4, 5, 2);
      nose.add(light);
      d.nose = nose; d.pulse = pulse;
    }
    scene.add(root);
    deer.push(d);
    return d;
  };
  const rudolph = makeDeer(0.3, true);
  const pairs = [];
  for (let k = 1; k <= PAIRS; k++) pairs.push([makeDeer((k * 0.23) % 1), makeDeer((k * 0.23 + 0.41) % 1)]);

  // ---------------------------------------------------------------- sleigh
  const sleigh = {
    root: new THREE.Group(),
    q: new THREE.Quaternion(),
    prevRight: new THREE.Vector3(1, 0, 0),
    bank: 0,
    init: false,
  };
  const sl = sleighG.scene;
  sl.traverse((o) => { if (o.isMesh) { o.material = rimMaterial(o.material, { dim: 0.62, rim: 0.4 }); o.frustumCulled = false; } });
  sl.scale.setScalar(SLEIGH_SCALE);
  sl.position.y = 0.8;                // model's front is +Z like ours; runners sit at y = 0
  const body = new THREE.Group(); body.add(sl);
  sleigh.root.add(body); sleigh.body = body;
  // Measure runner tips in sleigh.body local space so magic trails emit cleanly from both runners
  body.updateMatrixWorld(true);
  const slBox = new THREE.Box3().setFromObject(sl);
  const rx = Math.max(0.45, Math.min(0.85, (slBox.max.x - slBox.min.x) * 0.42));
  const ry = Number.isFinite(slBox.min.y) ? slBox.min.y + 0.08 : 0.08;
  const rz = Number.isFinite(slBox.min.z) ? slBox.min.z * 0.80 : -1.05;
  sleigh.runners = [
    new THREE.Vector3(-rx, ry, rz),
    new THREE.Vector3(rx, ry, rz),
  ];

  // two warm lanterns on the front rail
  const lanternMat = new THREE.MeshBasicNodeMaterial(); lanternMat.colorNode = vec3(1.0, 0.62, 0.25).mul(4.0);
  const cageMat = new THREE.MeshStandardNodeMaterial({ color: 0x1a120a, roughness: 0.6, metalness: 0.6 });
  sleigh.lanterns = [];
  for (const sx of [-1, 1]) {
    const g = new THREE.Group(); g.position.set(sx * 0.7, 1.15, 1.05);
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.2, 10), lanternMat);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.1, 10), cageMat); cap.position.y = 0.15;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.4, 6), cageMat); pole.position.y = -0.3;
    g.add(glass, cap, pole);
    const l = new THREE.PointLight(0xff9a48, 5, 7, 2); g.add(l);
    body.add(g); sleigh.lanterns.push(l);
  }

  // ---------------------------------------------------------------- Santa (procedural, seated)
  const santa = buildSanta();
  santa.group.position.set(0.12, 0.92, -0.05);
  body.add(santa.group);
  const sack = buildSack();
  sack.position.set(-0.3, 1.35, -0.62); sack.scale.setScalar(0.62); sack.rotation.set(-0.25, 0.4, 0.15);
  body.add(sack);
  // Pre-compile all sleigh/Santa/lantern pipelines upfront (avoid mid-flight stall when entering view)
  sleigh.root.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
  scene.add(sleigh.root);

  // ---------------------------------------------------------------- harness
  const harness = new Harness(scene);

  return { deer, rudolph, pairs, sleigh, santa, harness, gallop };
}

function buildSanta() {
  const group = new THREE.Group();
  const red = rimMaterial({ color: new THREE.Color(0.55, 0.05, 0.04), roughness: 0.75 }, { dim: 1, rim: 0.35 });
  const fur = rimMaterial({ color: new THREE.Color(0.75, 0.74, 0.72), roughness: 0.95 }, { dim: 0.85, rim: 0.4 });
  const skin = rimMaterial({ color: new THREE.Color(0.8, 0.5, 0.4), roughness: 0.7 }, { dim: 0.8, rim: 0.3 });
  const black = rimMaterial({ color: new THREE.Color(0.03, 0.025, 0.02), roughness: 0.5 }, { dim: 1, rim: 0.3 });
  const gold = new THREE.MeshStandardNodeMaterial({ color: 0xd8a640, metalness: 1, roughness: 0.3 });
  const mesh = (geo, mat, x, y, z, sx = 1, sy = 1, sz = 1, parent = group) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.scale.set(sx, sy, sz); parent.add(m); return m; };
  const S = (r, w = 20, h = 14) => new THREE.SphereGeometry(r, w, h);
  const torso = new THREE.Group(); group.add(torso);
  mesh(S(0.42), red, 0, 0.35, 0, 1, 1.05, 0.92, torso);                 // belly
  mesh(new THREE.TorusGeometry(0.38, 0.05, 8, 28), black, 0, 0.27, 0, 1.05, 1, 0.95, torso).rotation.x = Math.PI / 2;
  mesh(new THREE.BoxGeometry(0.14, 0.11, 0.04), gold, 0, 0.27, 0.4, 1, 1, 1, torso);
  mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.5, 8), fur, 0, 0.5, 0.36, 1, 1, 1, torso).rotation.x = -0.25;   // coat trim
  const head = new THREE.Group(); head.position.set(0, 0.92, 0.02); torso.add(head);
  mesh(S(0.2), skin, 0, 0, 0, 1, 1.05, 1, head);
  mesh(S(0.21), fur, 0, -0.12, 0.08, 1.05, 1.2, 0.85, head);           // beard
  mesh(S(0.06), skin, 0, 0.0, 0.2, 1, 0.9, 1, head);                     // nose
  mesh(S(0.07), fur, -0.07, -0.05, 0.17, 1.3, 0.7, 0.8, head);          // moustache
  mesh(S(0.07), fur, 0.07, -0.05, 0.17, 1.3, 0.7, 0.8, head);
  const hat = new THREE.Group(); hat.position.set(0, 0.13, -0.01); head.add(hat);
  mesh(new THREE.TorusGeometry(0.19, 0.055, 8, 24), fur, 0, 0, 0, 1, 1, 1, hat).rotation.x = Math.PI / 2;
  const cone = mesh(new THREE.ConeGeometry(0.19, 0.5, 16, 1), red, 0, 0.24, -0.06, 1, 1, 1, hat); cone.rotation.x = -0.55;
  const pom = mesh(S(0.075), fur, 0, 0.42, -0.3, 1, 1, 1, hat);
  // arms reaching forward to the reins
  const arms = [];
  for (const sx of [-1, 1]) {
    const sh = new THREE.Group(); sh.position.set(sx * 0.36, 0.62, 0.05); torso.add(sh);
    const up = mesh(new THREE.CapsuleGeometry(0.1, 0.32, 4, 10), red, 0, 0, 0.2, 1, 1, 1, sh); up.rotation.x = Math.PI / 2 - 0.5;
    mesh(new THREE.TorusGeometry(0.09, 0.035, 6, 14), fur, 0, -0.19, 0.38, 1, 1, 1, sh).rotation.x = 0.9;
    const hand = mesh(S(0.08), black, -sx * 0.04, -0.24, 0.45, 1, 1, 1, sh);
    arms.push({ sh, hand });
  }
  return { group, torso, head, hat, pom, arms, pomA: 0, pomV: 0 };
}

function buildSack() {
  const g = new THREE.Group();
  const cloth = rimMaterial({ color: new THREE.Color(0.32, 0.2, 0.11), roughness: 1 }, { dim: 0.8, rim: 0.4 });
  const geo = new THREE.SphereGeometry(0.62, 24, 16);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 1 + 0.08 * Math.sin(x * 9) * Math.sin(z * 7) + (y > 0.3 ? -0.25 * (y - 0.3) : 0);
    p.setXYZ(i, x * k, y * 1.05, z * k * 0.9);
  }
  geo.computeVertexNormals();
  g.add(new THREE.Mesh(geo, cloth));
  const knot = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.3, 10), cloth); knot.position.y = 0.72; g.add(knot);
  // presents poking out, with gold ribbons
  const gold = new THREE.MeshStandardNodeMaterial({ color: 0xd8a640, metalness: 1, roughness: 0.35 });
  const boxes = [[0.36, 0.5, 0.1, 0.32, 0x7a1010, 0.4], [-0.3, 0.55, -0.05, 0.28, 0x0f4a2a, -0.5], [0.05, 0.62, 0.3, 0.24, 0x1b2a6a, 0.2]];
  for (const [x, y, z, s, c, rot] of boxes) {
    const b = new THREE.Group(); b.position.set(x, y, z); b.rotation.set(rot * 0.5, rot, rot * 0.3);
    b.add(new THREE.Mesh(new THREE.BoxGeometry(s, s, s), rimMaterial({ color: new THREE.Color(c), roughness: 0.5 }, { dim: 0.9, rim: 0.4 })));
    b.add(new THREE.Mesh(new THREE.BoxGeometry(s * 1.02, s * 1.02, s * 0.16), gold));
    b.add(new THREE.Mesh(new THREE.BoxGeometry(s * 0.16, s * 1.02, s * 1.02), gold));
    g.add(b);
  }
  return g;
}

// Traces and reins as chains of thin cylinders (instanced), with gold bells on the traces.
class Harness {
  constructor(scene) {
    this.max = 260;
    const leather = rimMaterial({ color: new THREE.Color(0.12, 0.06, 0.03), roughness: 0.6 }, { dim: 1, rim: 0.5 });
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 5, 1, true); cyl.translate(0, 0.5, 0);
    this.straps = new THREE.InstancedMesh(cyl, leather, this.max);
    this.straps.frustumCulled = false; this.straps.count = 0;
    const bellMat = new THREE.MeshStandardNodeMaterial({ color: 0xe0b050, metalness: 1, roughness: 0.25 });
    bellMat.emissiveNode = vec3(0.6, 0.4, 0.12).mul(0.25);
    this.bells = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 10, 8), bellMat, 64);
    this.bells.frustumCulled = false; this.bells.count = 0;
    scene.add(this.straps, this.bells);
    this.M = new THREE.Matrix4(); this.Q = new THREE.Quaternion(); this.A = new THREE.Vector3(); this.B = new THREE.Vector3(); this.D = new THREE.Vector3(); this.S = new THREE.Vector3(); this.Y = new THREE.Vector3(0, 1, 0);
  }
  begin() { this.n = 0; this.nb = 0; }
  // rope from a to b (Vector3), sagging; radius r
  rope(a, b, r, sag = 0.08, sub = 6) {
    const L = a.distanceTo(b);
    if (L < 1e-4) return;
    this.B.copy(a);
    for (let j = 1; j <= sub; j++) {
      const t = j / sub;
      this.A.copy(a).lerp(b, t);
      this.A.y -= Math.sin(Math.PI * t) * sag * L;
      this.seg(this.B, this.A, r);
      this.B.copy(this.A);
    }
  }
  seg(a, b, r) {
    if (this.n >= this.max) return;
    const d = this.D.subVectors(b, a), len = d.length();
    if (len < 1e-5) return;
    this.Q.setFromUnitVectors(this.Y, d.multiplyScalar(1 / len));
    this.M.compose(a, this.Q, this.S.set(r, len, r));
    this.straps.setMatrixAt(this.n++, this.M);
  }
  bell(p, r = 0.07) {
    if (this.nb >= 64) return;
    this.M.compose(p, this.Q.identity(), this.S.set(r, r, r));
    this.bells.setMatrixAt(this.nb++, this.M);
  }
  end() {
    this.straps.count = this.n; this.straps.instanceMatrix.needsUpdate = true;
    this.bells.count = this.nb; this.bells.instanceMatrix.needsUpdate = true;
  }
}
