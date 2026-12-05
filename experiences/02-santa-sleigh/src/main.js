import * as THREE from 'three/webgpu';
import { pass, uniform, screenUV, vec2, vec3, vec4, smoothstep, length, hash, floor, dot, mix, renderOutput, screenCoordinate } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { createWorld } from './world.js';
import { loadTeam, PAIRS, PAIR_GAP, SLEIGH_D, PAIR_HALF } from './team.js';
import { Trail, Chaser, PASSES, passSpline, exitSpline } from './flight.js';

const Q = new URLSearchParams(location.search);
const SPEED = Math.min(3, Math.max(0.25, parseFloat(Q.get('speed') ?? '1') || 1));
const ONLY = Q.has('only') ? parseInt(Q.get('only'), 10) % PASSES.length : null;
let passIdx = ONLY ?? (parseInt(Q.get('pass') ?? '0', 10) || 0) % PASSES.length;
let lock = ['auto', 'follow'].includes(Q.get('mode')) ? Q.get('mode') : null;

// ---------------------------------------------------------------------------
// Renderer / camera
// ---------------------------------------------------------------------------
const app = document.getElementById('app');
const renderer = new THREE.WebGPURenderer({ antialias: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
renderer.domElement.dataset.testid = 'scene-canvas';
app.appendChild(renderer.domElement);
await renderer.init();
app.dataset.backend = renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.1, 2000);
const CAM_POS = new THREE.Vector3(0, 19, 38);
const CAM_LOOK = new THREE.Vector3(0, 19.5, -20);
const uAspect = uniform(1);
let aspectW = 1;
function frame() {
  const a = window.innerWidth / window.innerHeight;
  camera.aspect = a;
  // keep the horizontal field roughly constant on narrow screens
  camera.fov = a >= 1.6 ? 38 : THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(19)) * 1.6 / a));
  camera.fov = Math.min(camera.fov, 75);
  camera.updateProjectionMatrix();
  uAspect.value = a;
  aspectW = Math.max(0.75, Math.min(1.35, a / (16 / 9)));
}
frame();
camera.position.copy(CAM_POS);
camera.lookAt(CAM_LOOK);

const uTime = uniform(0);
const world = createWorld({ scene, uTime });
const team = await loadTeam(scene);

// ---------------------------------------------------------------------------
// Flight state
// ---------------------------------------------------------------------------
const TAIL = SLEIGH_D + 4;
const trail = new Trail(TAIL + 4);
const chaser = new Chaser();
const AUTO_SPEED = 7.5;
const state = {
  mode: lock === 'follow' ? 'follow' : 'auto',
  run: null, gap: 0, ff: 1,
  pointer: { x: 0, y: 0, has: false, last: -1e9, inside: true },
  target: new THREE.Vector3(0, 22, -6),
};

function startPass(i) {
  const sp = passSpline(PASSES[i], aspectW, TAIL);
  const p = sp.at(0);
  trail.reset(p[0], p[1], p[2], ...sp.dirIn);
  state.run = { spline: sp, s: 0 };
  app.dataset.pass = PASSES[i].name;
}
function nextPass() { passIdx = ONLY ?? (passIdx + 1) % PASSES.length; startPass(passIdx); }
startPass(passIdx);
state.run.s = 0;
state.hold = 0.6;   // seconds of establishing shot before the first pass moves

const headDir = () => { const a = trail.sample(0), b = trail.sample(0.6); const d = a.map((v, i) => v - b[i]); const l = Math.hypot(...d) || 1; return d.map((v) => v / l); };
const _ndc = new THREE.Vector3();
function onScreen(p, m = 0.1) { _ndc.set(...p).project(camera); return _ndc.z < 1 && Math.abs(_ndc.x) < 1 + m && Math.abs(_ndc.y) < 1 + m; }

function setMode(m) {
  if (m === state.mode) return;
  if (m === 'follow') {
    if (!state.run || state.gap > 0 || !onScreen(trail.head, 0.3)) {
      // team is away: bring it in from the side nearest the pointer
      const side = state.pointer.x < 0 ? -1 : 1;
      const p = [side * 34 * aspectW, 23, -14];
      trail.reset(...p, -side, 0, 0.15);
      chaser.set(p, [-side, 0, 0.15], 12);
    } else {
      chaser.set(trail.head, headDir(), AUTO_SPEED * SPEED);
    }
    state.run = null; state.gap = 0;
  } else {
    state.run = { spline: exitSpline([...trail.head], headDir(), aspectW, TAIL), s: 0 };
    app.dataset.pass = 'exit';
  }
  state.mode = m;
  syncUI();
}

// ---------------------------------------------------------------------------
// Input: pointer -> point on a vertical plane in front of the village
// ---------------------------------------------------------------------------
const ray = new THREE.Raycaster();
const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -3);  // z = +3, ~35 m from the camera
function pointerTarget() {
  // keep the target inside a comfortable part of the frame so the whole team stays in shot
  ray.setFromCamera(new THREE.Vector2(THREE.MathUtils.clamp(state.pointer.x, -0.85, 0.85), THREE.MathUtils.clamp(state.pointer.y, -0.3, 0.62)), camera);
  const hit = new THREE.Vector3();
  if (!ray.ray.intersectPlane(plane, hit)) return;
  hit.y = Math.max(hit.y, 16);
  state.target.copy(hit);
}
let lastClient = null;
const now = () => performance.now() / 1000;
renderer.domElement.addEventListener('pointermove', (e) => {
  if (lastClient && Math.hypot(e.clientX - lastClient[0], e.clientY - lastClient[1]) < 1) return;
  const first = !lastClient;
  lastClient = [e.clientX, e.clientY];
  state.pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
  state.pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
  state.pointer.inside = true; state.pointer.has = true;
  if (first && e.pointerType === 'mouse') return;     // the initial hover isn't intent
  state.pointer.last = now();
  if (lock !== 'auto') setMode('follow');
});
renderer.domElement.addEventListener('pointerdown', (e) => {
  lastClient = [e.clientX, e.clientY];
  state.pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
  state.pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
  state.pointer.last = now(); state.pointer.inside = true;
  if (lock !== 'auto') setMode('follow');
});
renderer.domElement.addEventListener('pointerleave', () => { state.pointer.inside = false; });

const ui = document.querySelector('[data-testid="mode-switch"]');
function syncUI() {
  app.dataset.mode = state.mode;
  app.dataset.lock = lock ?? 'none';
  ui?.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
}
ui?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; lock = b.dataset.mode; setMode(lock); syncUI(); });
addEventListener('keydown', (e) => {
  if (e.key === 'c' || e.key === 'C') { lock = 'auto'; setMode('auto'); syncUI(); }
  if (e.key === 'f' || e.key === 'F') { lock = 'follow'; setMode('follow'); syncUI(); }
});
syncUI();

// ---------------------------------------------------------------------------
// Pose a body from the trail: position, heading, pitch and a bank into turns
// ---------------------------------------------------------------------------
const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const _a = [0, 0, 0], _b = [0, 0, 0], _c = [0, 0, 0];
const _f = new THREE.Vector3(), _up = new THREE.Vector3(), _r = new THREE.Vector3(), _acc = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion();
const G = 14;
function frameAt(d, half, speed) {
  trail.sample(Math.max(0, d - half), _a); trail.sample(d, _b); trail.sample(d + half, _c);
  _f.set(_a[0] - _c[0], _a[1] - _c[1], _a[2] - _c[2]).normalize();
  // centripetal acceleration ~ curvature * v^2 -> bank angle like a real turn
  _acc.set(_a[0] - 2 * _b[0] + _c[0], _a[1] - 2 * _b[1] + _c[1], _a[2] - 2 * _b[2] + _c[2]).multiplyScalar(speed * speed / (half * half));
  _acc.addScaledVector(_f, -_acc.dot(_f));
  _up.set(0, G, 0).add(_acc.clampLength(0, G * 1.4)).normalize();
  _r.crossVectors(_up, _f).normalize();
  _up.crossVectors(_f, _r);
  _m.makeBasis(_r, _up, _f);
  _q.setFromRotationMatrix(_m);
  return { pos: V(_b), q: _q.clone(), right: _r.clone() };
}
function place(body, d, half, speed, dt, lateral = 0) {
  const fr = frameAt(d, half, speed);
  if (!body.init) { body.q.copy(fr.q); body.init = true; }
  body.q.slerp(fr.q, 1 - Math.exp(-dt * 9));
  body.root.quaternion.copy(body.q);
  body.root.position.copy(fr.pos).addScaledVector(fr.right, lateral);
  return fr;
}

// ---------------------------------------------------------------------------
// Post: bloom + vignette + grain
// ---------------------------------------------------------------------------
const pipeline = new THREE.RenderPipeline(renderer);
const scenePass = pass(scene, camera, { samples: 4 });
const sceneColor = scenePass.getTextureNode('output');
const glow = bloom(sceneColor, 0.55, 0.45, 0.85);
{
  pipeline.outputColorTransform = false;
  const p = screenUV.sub(0.5).mul(vec2(uAspect, 1));
  const vig = smoothstep(1.2, 0.35, length(p)).mul(0.5).add(0.5);
  const out = renderOutput(vec4(sceneColor.rgb.add(glow.rgb).mul(vig), 1.0)).rgb;
  // gentle S-curve for depth, slightly cooler shadows
  const sc = out.mul(out).mul(out.mul(-2.0).add(3.0));
  const graded = mix(out, sc, 0.35).add(vec3(-0.004, 0.0, 0.01).mul(smoothstep(0.4, 0.0, dot(out, vec3(0.33)))));
  const px = floor(screenCoordinate.xy);
  const n = hash(px.x.add(px.y.mul(4099.0)).add(floor(uTime.mul(24.0)).mod(97.0).mul(7919.0))).sub(0.5);
  const luma = dot(graded.rgb, vec3(0.2126, 0.7152, 0.0722));
  pipeline.outputNode = vec4(graded.add(n.mul(0.022).mul(smoothstep(0.0, 0.3, luma).mul(0.7).add(0.3))), 1.0);
}

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------
const clock = new THREE.Clock();
let t = 0, leadSpeed = AUTO_SPEED, prevVy = 0, prevY = null;
const IDLE = 4.5, IDLE_OUT = 1.5;
const camLook = CAM_LOOK.clone(), camPos = CAM_POS.clone();
const tmp = new THREE.Vector3();
const hook = new THREE.Vector3(), handL = new THREE.Vector3(), handR = new THREE.Vector3();
const collar = (d, side) => d.root.localToWorld(tmp.set(side * 0.17, 1.12, 0.62)).clone();

function step(dt) {
  t += dt;
  uTime.value = t;

  if (state.mode === 'follow' && lock !== 'follow') {
    const idle = now() - state.pointer.last;
    if (idle > IDLE || (!state.pointer.inside && idle > IDLE_OUT)) setMode('auto');
  }
  if (state.mode === 'follow') {
    pointerTarget();
    chaser.step(dt, state.target.toArray(), { minSpeed: 6.5 * SPEED, maxSpeed: 16 * SPEED, maxTurn: 1.6, floor: 15 });
    trail.push(...chaser.p);
    leadSpeed = chaser.speed;
  } else if (state.hold > 0) {
    state.hold -= dt;
  } else if (state.gap > 0) {
    state.gap -= dt;
    if (state.gap <= 0) nextPass();
  } else if (state.run) {
    // no dead air: while the whole team is off-screen (entering/leaving), fast-forward
    const away = !onScreen(trail.head, 0.15) && !onScreen(trail.sample(SLEIGH_D), 0.15) && !onScreen(trail.sample(SLEIGH_D * 0.5), 0.15);
    state.ff += ((away ? 3.2 : 1) - state.ff) * (1 - Math.exp(-dt * 6));
    const v = AUTO_SPEED * SPEED;
    state.run.s += v * state.ff * dt; leadSpeed = v;
    trail.push(...state.run.spline.at(state.run.s));
    if (state.run.s >= state.run.spline.length) { state.run = null; state.gap = 0.7; app.dataset.pass = 'gap'; }
  }

  // reindeer: gallop cadence follows airspeed
  const cadence = THREE.MathUtils.clamp(leadSpeed / 12, 0.55, 1.25) * 0.62;
  place(team.rudolph, 0, 0.9, leadSpeed, dt);
  team.pairs.forEach(([l, r], k) => {
    const d = (k + 1) * PAIR_GAP;
    place(l, d, 0.9, leadSpeed, dt, -PAIR_HALF);
    place(r, d + 0.12, 0.9, leadSpeed, dt, PAIR_HALF);
  });
  for (const d of team.deer) d.mixer.update(dt * cadence);
  const sf = place(team.sleigh, SLEIGH_D, 1.4, leadSpeed, dt);

  // sleigh + Santa secondary motion
  const S = team.santa, sl = team.sleigh;
  sl.body.position.y = 0.06 * Math.sin(t * 2.0);
  sl.body.rotation.x = 0.025 * Math.sin(t * 1.3 + 0.6);
  S.torso.position.y = 0.025 * Math.sin(t * 4.1 + 1);
  S.head.rotation.y = 0.12 * Math.sin(t * 0.6);
  const vy = prevY === null ? 0 : (sf.pos.y - prevY) / Math.max(dt, 1e-3); prevY = sf.pos.y;
  const acc = THREE.MathUtils.clamp((vy - prevVy) / Math.max(dt, 1e-3), -60, 60); prevVy = vy;
  S.pomV += (-70 * S.pomA - 5 * S.pomV - acc * 0.06) * dt; S.pomA += S.pomV * dt;
  S.hat.rotation.x = THREE.MathUtils.clamp(S.pomA, -0.6, 0.6) + 0.05 * Math.sin(t * 3);
  S.arms.forEach(({ sh }, i) => { sh.rotation.x = 0.08 * Math.sin(t * 2.6 + i * 0.5); });
  if (team.rudolph.pulse) team.rudolph.pulse.value = 1 + 0.2 * Math.sin(t * 3.3) + 0.08 * Math.sin(t * 8.1);

  scene.updateMatrixWorld();
  // harness: two traces from the sleigh front through each pair, to Rudolph; reins from Santa
  const H = team.harness; H.begin();
  const hooks = [-1, 1].map((s) => sl.body.localToWorld(new THREE.Vector3(s * 0.45, 0.55, 1.45)));
  const lead = collar(team.rudolph, 0);
  for (const [side, idx] of [[-1, 0], [1, 1]]) {
    let prev = hooks[idx];
    for (let k = PAIRS - 1; k >= 0; k--) {
      const d = team.pairs[k][idx];
      const c = collar(d, 0);
      H.rope(prev, c, 0.018, 0.05);
      H.bell(c.clone().add(tmp.set(0, -0.12, 0)), 0.055);
      prev = c;
    }
    H.rope(prev, lead, 0.018, 0.05);
  }
  S.arms.forEach(({ hand }, i) => {
    const hp = hand.getWorldPosition(new THREE.Vector3());
    const to = collar(team.pairs[PAIRS - 1][i], 0).add(tmp.set(0, 0.35, 0));
    H.rope(hp, to, 0.009, 0.1, 10);
  });
  H.end();

  // camera: a slow handheld drift, and a gentle pan toward the team like an operator would
  const centre = trail.sample(SLEIGH_D * 0.5);
  const vis = onScreen(centre, 0.6) ? 1 : 0;
  tmp.set(...centre);
  const want = CAM_LOOK.clone().lerp(tmp, 0.14 * vis);
  camLook.lerp(want, 1 - Math.exp(-dt * 1.2));
  const px = state.pointer.has ? state.pointer.x : 0, py = state.pointer.has ? state.pointer.y : 0;
  camPos.set(CAM_POS.x + Math.sin(t * 0.13) * 0.6 + px * 0.8, CAM_POS.y + Math.sin(t * 0.17 + 1) * 0.3 + py * 0.4, CAM_POS.z);
  camera.position.lerp(camPos, 1 - Math.exp(-dt * 2));
  camera.lookAt(camLook);
  if (import.meta.env.DEV && window.__camOverride) window.__camOverride(camera, team);
  world.update(t, dt);
}

// compile every pipeline before the first frame so the opening isn't a stutter
step(1 / 60);
await renderer.compileAsync(scene, camera);
pipeline.render();
clock.getDelta();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 1 / 20);
  step(dt);
  pipeline.render();
});

window.addEventListener('resize', () => { frame(); renderer.setSize(window.innerWidth, window.innerHeight); });

await Promise.all([
  document.fonts.load('italic 500 20px "Cormorant Garamond"'),
  document.fonts.load('500 20px "JetBrains Mono"'),
]).catch(() => {});
app.dataset.ready = 'true';
document.body.classList.add('ready');

if (import.meta.env.DEV) window.__sleigh = { state, trail, chaser, team, world, setMode, scene, camera, renderer, THREE };
