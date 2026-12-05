import * as THREE from 'three/webgpu';
import {
  pass, uniform, screenUV, vec2, vec3, vec4, float, smoothstep, length, hash, floor, dot, uv, exp,
  renderOutput, screenCoordinate,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { Reindeer, Sleigh } from './rigs.js';
import { buildVillage } from './village.js';
import { createAtmosphere } from './atmosphere.js';
import { Trail, Chaser, PASSES, passSpline, exitSpline } from './flight.js';

const Q = new URLSearchParams(location.search);
const SPEED = Math.min(3, Math.max(0.25, parseFloat(Q.get('speed') ?? '1') || 1));
const ONLY = Q.has('only') ? (parseInt(Q.get('only'), 10) % PASSES.length) : null;
let passIdx = ONLY ?? (parseInt(Q.get('pass') ?? '0', 10) || 0) % PASSES.length;
let lock = ['auto', 'follow'].includes(Q.get('mode')) ? Q.get('mode') : null;

// ---------------------------------------------------------------------------
// Renderer / camera (orthographic: this is a 2.5D silhouette tableau)
// ---------------------------------------------------------------------------
const app = document.getElementById('app');
const renderer = new THREE.WebGPURenderer({ antialias: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
renderer.domElement.dataset.testid = 'scene-canvas';
app.appendChild(renderer.domElement);
await renderer.init();
app.dataset.backend = renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
camera.position.z = 10;

const ORDER = { sky: 0, village: 10, mistFar: 15, mistMid: 24, teamFar: 25, team: 26, fogFront: 28, glow: 29, snow: 40 };
// village layers: far 10-12, mid 20-22, near 30-32

const uTime = uniform(0);
const uHalf = uniform(new THREE.Vector2(8, 5));
const uMoon = uniform(new THREE.Vector3(3, 2, 0.95));
const uAspect = uniform(1);
let halfW = 8, halfH = 5;

function frame() {
  const aspect = window.innerWidth / window.innerHeight;
  halfH = Math.max(5, 4.6 / aspect);
  halfW = halfH * aspect;
  Object.assign(camera, { left: -halfW, right: halfW, top: halfH, bottom: -halfH });
  camera.updateProjectionMatrix();
  uHalf.value.set(halfW, halfH);
  uAspect.value = aspect;
  uMoon.value.set(halfW * (aspect < 1 ? 0.3 : 0.42), halfH * 0.42, aspect < 1 ? 0.8 : 0.95);
}
frame();

// ---------------------------------------------------------------------------
// Scene content
// ---------------------------------------------------------------------------
const atmo = createAtmosphere({ uTime, uHalf, uMoon, order: ORDER });
atmo.group.forEach((m) => scene.add(m));
atmo.resize(halfW, halfH);

let village = buildVillage({ halfW, halfH, uTime, order: ORDER.village });
scene.add(village.group);

const silMat = (hex) => {
  const m = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide });
  m.colorNode = uniform(new THREE.Color(hex));
  return m;
};
const NEAR = silMat(0x04060b), FAR = silMat(0x0e1320);

// Team layout (arc distance behind the leader, world units)
const RS = 0.7;          // reindeer scale
const SS = 1.48;          // sleigh scale
const GAP = 1.22;         // between pairs
const PAIRS = 4;
const team = [];
const rudolph = new Reindeer(NEAR, { phase: 0.4, order: ORDER.team });
rudolph.root.scale.setScalar(RS);
team.push({ rig: rudolph, d: 0, half: 0.3, kind: 'deer' });
for (let k = 1; k <= PAIRS; k++) {
  const far = new Reindeer(FAR, { phase: k * 0.17 + 0.06, order: ORDER.teamFar });
  far.root.scale.setScalar(RS * 0.94);
  team.push({ rig: far, d: k * GAP - 0.1, half: 0.3, kind: 'deer', far: true });
  const near = new Reindeer(NEAR, { phase: k * 0.17, order: ORDER.team });
  near.root.scale.setScalar(RS);
  team.push({ rig: near, d: k * GAP, half: 0.3, kind: 'deer', pair: k });
}
const sleigh = new Sleigh(NEAR, ORDER.team);
sleigh.root.scale.setScalar(SS);
const SLEIGH_D = PAIRS * GAP + 1.5;
team.push({ rig: sleigh, d: SLEIGH_D, half: 0.55, kind: 'sleigh' });
team.forEach((e) => scene.add(e.rig.root));
const TAIL = SLEIGH_D + 0.8;

// Rudolph's nose: HDR core + soft halo that shows through cloud
const noseCore = new THREE.Mesh(new THREE.CircleGeometry(0.034, 16), (() => {
  const m = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true });
  m.colorNode = vec3(6.0, 0.35, 0.18); return m;
})());
noseCore.renderOrder = ORDER.glow; noseCore.frustumCulled = false;
const uNosePulse = uniform(1);
const noseHalo = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), (() => {
  const m = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending });
  const r = length(uv().sub(0.5)).mul(2.0);
  m.colorNode = vec3(1.0, 0.12, 0.05).mul(uNosePulse);
  m.opacityNode = exp(r.mul(r).mul(-9.0)).mul(0.55).add(exp(r.mul(-5.0)).mul(0.25)).mul(smoothstep(1.0, 0.7, r));
  return m;
})());
noseHalo.scale.setScalar(1.1); noseHalo.renderOrder = ORDER.glow; noseHalo.frustumCulled = false;
scene.add(noseCore, noseHalo);

// Harness: traces through every collar back to the sleigh, plus Santa's reins
class Strip {
  constructor(max, mat, order) {
    this.max = max;
    this.pos = new Float32Array(max * 2 * 3);
    const idx = [];
    for (let i = 0; i < max - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    this.geo = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.pos, 3); this.attr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', this.attr);
    this.geo.setIndex(idx);
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.renderOrder = order; this.mesh.frustumCulled = false;
  }
  // knots: [[x, y], ...]; each span sags like a light rope
  set(knots, width, sag = 0.05, sub = 8) {
    const P = [];
    for (let i = 0; i < knots.length - 1; i++) {
      const [ax, ay] = knots[i], [bx, by] = knots[i + 1], L = Math.hypot(bx - ax, by - ay);
      for (let j = i ? 1 : 0; j <= sub; j++) {
        const t = j / sub; P.push([ax + (bx - ax) * t, ay + (by - ay) * t - Math.sin(Math.PI * t) * sag * L]);
      }
    }
    const n = Math.min(P.length, this.max);
    for (let i = 0; i < this.max; i++) {
      const k = Math.min(i, n - 1);
      const a = P[Math.max(0, k - 1)], b = P[Math.min(n - 1, k + 1)];
      let tx = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      const [x, y] = P[k];
      this.pos.set([x - ty * width, y + tx * width, 0, x + ty * width, y - tx * width, 0], i * 6);
    }
    this.attr.needsUpdate = true;
  }
}
const traceNear = new Strip(PAIRS * 8 + 12, NEAR, ORDER.team);
const traceFar = new Strip(PAIRS * 8 + 12, FAR, ORDER.teamFar);
const reins = new Strip(20, NEAR, ORDER.team);
scene.add(traceNear.mesh, traceFar.mesh, reins.mesh);

// ---------------------------------------------------------------------------
// Flight state
// ---------------------------------------------------------------------------
const trail = new Trail(TAIL + 2);
const chaser = new Chaser();
const state = {
  mode: lock === 'follow' ? 'follow' : 'auto',
  run: null,        // { spline, s, onDone }
  gap: 0,           // seconds of empty sky before the next pass
  pointer: { x: 0, y: halfH * 0.2, has: false, last: -1e9, inside: true },
  lead: { x: 0, y: 0 },
};

function startPass(i) {
  const sp = passSpline(PASSES[i], halfW, halfH, TAIL);
  const p = sp.at(0);
  trail.reset(p.x, p.y, sp.dirIn[0], sp.dirIn[1]);
  state.run = { spline: sp, s: 0, kind: 'pass' };
  app.dataset.pass = PASSES[i].name;
}
function nextPass() {
  passIdx = ONLY ?? (passIdx + 1) % PASSES.length;
  startPass(passIdx);
}
startPass(passIdx);
state.run.s = 0.6; // first pass enters right away

function headingFromTrail() {
  const a = trail.sample(0), b = trail.sample(0.25);
  return Math.atan2(a.y - b.y, a.x - b.x);
}

function setMode(m) {
  if (m === state.mode) return;
  const now = performance.now() / 1000;
  if (m === 'follow') {
    if (!state.run || state.gap > 0 || isOffscreen(trail.head, 0.5)) {
      // team is off-screen: bring it in from the side nearest the pointer
      const side = state.pointer.x < 0 ? -1 : 1;
      const y = Math.min(Math.max(state.pointer.y, -halfH * 0.2), halfH * 0.6);
      const x = side * (halfW + 0.8);
      trail.reset(x, y, -side, 0.05);
      chaser.set(x, y, side > 0 ? Math.PI : 0, 3.2);
    } else {
      const h = trail.head;
      chaser.set(h.x, h.y, headingFromTrail(), 2.6 * SPEED);
    }
    state.run = null; state.gap = 0;
  } else {
    const h = trail.head, hd = headingFromTrail();
    state.run = { spline: exitSpline(h.x, h.y, Math.cos(hd), Math.sin(hd), halfW, halfH, TAIL), s: 0, kind: 'exit' };
    app.dataset.pass = 'exit';
  }
  state.mode = m;
  state.modeSince = now;
  syncUI();
}
const isOffscreen = (p, m = 0) => Math.abs(p.x) > halfW + m || Math.abs(p.y) > halfH + m;

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
const toWorld = (cx, cy) => ({ x: (cx / window.innerWidth * 2 - 1) * halfW, y: -(cy / window.innerHeight * 2 - 1) * halfH });
let lastClient = null;
renderer.domElement.addEventListener('pointermove', (e) => {
  if (lastClient && Math.hypot(e.clientX - lastClient[0], e.clientY - lastClient[1]) < 1) return;
  const first = !lastClient;
  lastClient = [e.clientX, e.clientY];
  const w = toWorld(e.clientX, e.clientY);
  Object.assign(state.pointer, w, { has: true, inside: true });
  if (first && e.pointerType === 'mouse') return; // the initial hover isn't intent
  state.pointer.last = performance.now() / 1000;
  if (lock !== 'auto') setMode('follow');
});
renderer.domElement.addEventListener('pointerdown', (e) => {
  Object.assign(state.pointer, toWorld(e.clientX, e.clientY), { has: true, inside: true, last: performance.now() / 1000 });
  lastClient = [e.clientX, e.clientY];
  if (lock !== 'auto') setMode('follow');
});
renderer.domElement.addEventListener('pointerleave', () => { state.pointer.inside = false; });

const ui = document.querySelector('[data-testid="mode-switch"]');
function syncUI() {
  app.dataset.mode = state.mode;
  app.dataset.lock = lock ?? 'none';
  ui?.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
}
ui?.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  lock = b.dataset.mode;
  setMode(lock); syncUI();
});
addEventListener('keydown', (e) => {
  if (e.key === 'c' || e.key === 'C') { lock = 'auto'; setMode('auto'); syncUI(); }
  if (e.key === 'f' || e.key === 'F') { lock = 'follow'; setMode('follow'); syncUI(); }
});
syncUI();

// ---------------------------------------------------------------------------
// Pose the chain from the trail
// ---------------------------------------------------------------------------
const _a = { x: 0, y: 0 }, _b = { x: 0, y: 0 }, _c = { x: 0, y: 0 };
const _v = new THREE.Vector3();
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
function poseRig(e, dt) {
  const r = e.rig;
  trail.sample(e.d, _c);
  trail.sample(Math.max(0, e.d - e.half), _a);
  trail.sample(e.d + e.half, _b);
  let tx = _a.x - _b.x, ty = _a.y - _b.y; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
  // facing flips (with hysteresis) when the path turns back; the flip is a quick 3D yaw
  if (tx > 0.2) r.facing = 1; else if (tx < -0.2) r.facing = -1;
  const target = r.facing > 0 ? 0 : 1;
  r.flip = damp(r.flip, target, 7, dt);
  r.yaw.rotation.y = r.flip * Math.PI;
  const pitch = Math.atan2(ty, tx * r.facing);
  r.pitchV = r.pitchV === undefined ? pitch : damp(r.pitchV, pitch, 10, dt);
  r.pitch.rotation.z = r.pitchV;
  let x = _c.x, y = _c.y;
  if (e.far) { const nx = -ty * r.facing, ny = tx * r.facing; x += nx * 0.14 + tx * 0.05; y += ny * 0.14 + ty * 0.05; }
  r.root.position.set(x, y, 0);
}
const worldOf = (obj) => { obj.getWorldPosition(_v); return [_v.x, _v.y]; };

// ---------------------------------------------------------------------------
// Post: bloom + vignette + grain
// ---------------------------------------------------------------------------
const pipeline = new THREE.RenderPipeline(renderer);
const scenePass = pass(scene, camera, { samples: 4 });
const sceneColor = scenePass.getTextureNode('output');
const glow = bloom(sceneColor, 0.6, 0.35, 0.95);
{
  pipeline.outputColorTransform = false;
  const p = screenUV.sub(0.5).mul(vec2(uAspect, 1));
  const vig = smoothstep(1.15, 0.3, length(p)).mul(0.55).add(0.45);
  const graded = renderOutput(vec4(sceneColor.rgb.add(glow.rgb).mul(vig), 1.0));
  const px = floor(screenCoordinate.xy);
  const n = hash(px.x.add(px.y.mul(4099.0)).add(floor(uTime.mul(24.0)).mod(97.0).mul(7919.0))).sub(0.5);
  const luma = dot(graded.rgb, vec3(0.2126, 0.7152, 0.0722));
  pipeline.outputNode = vec4(graded.rgb.add(n.mul(0.02).mul(smoothstep(0.0, 0.3, luma).mul(0.7).add(0.3))), 1.0);
}

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------
const clock = new THREE.Clock();
let t = 0, leadSpeed = 2.6, prevSleighVy = 0, prevSleighY = null;
const AUTO_SPEED = 2.55;
const IDLE = 4.5, IDLE_OUT = 1.5;

function step(dt) {
  t += dt;
  uTime.value = t;
  const now = performance.now() / 1000;

  if (state.mode === 'follow') {
    const P = state.pointer;
    const idle = now - P.last;
    if (lock !== 'follow' && (idle > IDLE || (!P.inside && idle > IDLE_OUT))) setMode('auto');
  }

  if (state.mode === 'follow') {
    const P = state.pointer;
    const ty = Math.max(P.y, -halfH * 0.3);
    chaser.step(dt, P.x, ty, { minSpeed: 1.9 * SPEED, maxSpeed: 6 * SPEED, floor: -halfH * 0.4 });
    trail.push(chaser.x, chaser.y);
    leadSpeed = chaser.speed;
  } else if (state.gap > 0) {
    state.gap -= dt;
    if (state.gap <= 0) nextPass();
  } else if (state.run) {
    const v = AUTO_SPEED * SPEED;
    state.run.s += v * dt;
    leadSpeed = v;
    const p = state.run.spline.at(state.run.s, _a);
    trail.push(p.x, p.y);
    if (state.run.s >= state.run.spline.length) { state.run = null; state.gap = 1.6; app.dataset.pass = 'gap'; }
  }

  // gallop speed follows airspeed
  const stride = (0.95 + leadSpeed * 0.14) * dt;
  for (const e of team) {
    poseRig(e, dt);
    if (e.kind === 'deer') { e.rig.phase += stride; e.rig.animate(e.rig.phase); }
  }
  // sleigh secondary motion from its vertical acceleration
  const sy = sleigh.root.position.y;
  const vy = prevSleighY === null ? 0 : (sy - prevSleighY) / Math.max(dt, 1e-3);
  prevSleighY = sy;
  const acc = (vy - prevSleighVy) / Math.max(dt, 1e-3); prevSleighVy = vy;
  sleigh.animate(t, dt, Math.max(-40, Math.min(40, -acc)));

  scene.updateMatrixWorld();
  // harness + reins
  const nearDeer = team.filter((e) => e.kind === 'deer' && !e.far).map((e) => e.rig);   // rudolph, pair1..4
  const farDeer = team.filter((e) => e.far).map((e) => e.rig);
  const hook = worldOf(sleigh.hook);
  traceNear.set([hook, ...nearDeer.slice().reverse().map((r) => worldOf(r.collar))], 0.011, 0.06);
  traceFar.set([hook, ...farDeer.slice().reverse().map((r) => worldOf(r.collar)), worldOf(rudolph.collar)], 0.008, 0.06);
  reins.set([worldOf(sleigh.hand), worldOf(nearDeer[PAIRS].collar)], 0.006, 0.09, 18);

  const [nx, ny] = worldOf(rudolph.nose);
  noseCore.position.set(nx, ny, 0);
  noseHalo.position.set(nx, ny, 0);
  uNosePulse.value = 1.0 + 0.18 * Math.sin(t * 3.4) + 0.08 * Math.sin(t * 7.7);
}

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 1 / 20);
  step(dt);
  pipeline.render();
});

window.addEventListener('resize', () => {
  frame();
  renderer.setSize(window.innerWidth, window.innerHeight);
  atmo.resize(halfW, halfH);
  scene.remove(village.group);
  village.group.traverse((o) => { o.geometry?.dispose(); });
  village = buildVillage({ halfW, halfH, uTime, order: ORDER.village });
  scene.add(village.group);
});

await Promise.all([
  document.fonts.load('italic 500 20px "Cormorant Garamond"'),
  document.fonts.load('500 20px "JetBrains Mono"'),
]).catch(() => {});
app.dataset.ready = 'true';
document.body.classList.add('ready');

if (import.meta.env.DEV) window.__sleigh = { state, trail, chaser, team, sleigh, rudolph, setMode, scene, camera, renderer, THREE, get halfW() { return halfW; }, get halfH() { return halfH; } };
