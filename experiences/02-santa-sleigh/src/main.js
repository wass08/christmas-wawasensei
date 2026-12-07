import * as THREE from 'three/webgpu';
import { pass, uniform, screenUV, vec2, vec3, vec4, smoothstep, length, hash, floor, dot, mix, renderOutput, screenCoordinate } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { createWorld } from './world.js';
import { loadTeam, PAIRS, PAIR_GAP, SLEIGH_D, PAIR_HALF } from './team.js';
import { Trail, Chaser, PASSES, passSpline, exitSpline } from './flight.js';
import { CameraRig, responsiveFov } from './fx/cameraRig.js';
import { createSleighTrail } from './fx/sleighTrail.js';
import { createSfx, computeSfxParams } from './sfx.js';
import { LOOP_T } from './loopNodes.js';
import { STEP, wrapStep, snapCyclesEven } from './loopMath.js';

const Q = new URLSearchParams(location.search);
// ?loop=T: deterministic T-second timeline (flyby, then swoop), Cinematic only; see README
const LOOP = LOOP_T;
const STEPS = LOOP ? Math.round(LOOP / STEP) : 0;
let plan = null;            // loop timeline (built by buildPlan(), per aspect ratio)
const SPEED = LOOP ? 1 : Math.min(3, Math.max(0.25, parseFloat(Q.get('speed') ?? '1') || 1));
const ONLY = Q.has('only') ? parseInt(Q.get('only'), 10) % PASSES.length : null;
let passIdx = ONLY ?? (parseInt(Q.get('pass') ?? '0', 10) || 0) % PASSES.length;
let lock = LOOP ? 'auto' : ['auto', 'follow'].includes(Q.get('mode')) ? Q.get('mode') : null;
const CAM_MODE = Q.get('cam') === 'static' ? 'static' : 'cinematic';
const SFX_DISABLED = Q.get('sfx') === '0';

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
const camRig = new CameraRig({ mode: CAM_MODE });
const uAspect = uniform(1);
let aspectW = 1;
// &zoom=Z tightens (Z > 1) or widens the lens on every shot, e.g. for vertical social crops
const ZOOM = Math.min(3, Math.max(0.5, parseFloat(Q.get('zoom') ?? '1') || 1));
const lens = (fov) => (ZOOM === 1 ? fov : (2 * Math.atan(Math.tan((fov * Math.PI) / 360) / ZOOM) * 180) / Math.PI);
function applyCamera(pos, look, baseFov) {
  camera.position.set(pos[0], pos[1], pos[2]);
  const targetFov = lens(responsiveFov(baseFov, camera.aspect));
  if (Math.abs(camera.fov - targetFov) > 1e-4) {
    camera.fov = targetFov;
    camera.updateProjectionMatrix();
  }
  camera.lookAt(look[0], look[1], look[2]);
  camera.updateMatrixWorld();
}
function frame() {
  const a = window.innerWidth / window.innerHeight;
  camera.aspect = a;
  camera.fov = lens(responsiveFov(camRig.fov, a));
  camera.updateProjectionMatrix();
  uAspect.value = a;
  aspectW = Math.max(0.75, Math.min(1.35, a / (16 / 9)));
}
frame();
applyCamera(camRig.pos, camRig.look, camRig.fov);

const uTime = uniform(0);   // animation clock (loop mode: wraps every T, every rate snapped)
const uAge = uniform(0);    // clock that stardust particle ages are measured on
const world = createWorld({ scene, uTime });
const team = await loadTeam(scene);
const allBodies = [team.rudolph, ...team.pairs.flat(), team.sleigh];
const magicTrail = createSleighTrail({ scene, uTime, uAge, team });

// ---------------------------------------------------------------------------
// Flight state & whole-team frustum visibility helpers
// ---------------------------------------------------------------------------
const TAIL = SLEIGH_D + 4;
const trail = new Trail(TAIL + 6);
const chaser = new Chaser();
const AUTO_SPEED = 7.5;
const state = {
  mode: lock === 'follow' ? 'follow' : 'auto',
  run: null, gap: 0, ff: 1, hold: 0,
  pointer: { x: 0, y: 0, has: false, last: -1e9, inside: true },
  rawTarget: new THREE.Vector3(0, 22, -2),
  target: new THREE.Vector3(0, 22, -2),
};

const headDir = () => trail.tangent(0);
const _view = new THREE.Vector3();
const _ndc = new THREE.Vector3();
const _visSample = [0, 0, 0];

function onScreen(p, m = 0.15) {
  _view.set(p[0], p[1], p[2]).applyMatrix4(camera.matrixWorldInverse);
  if (_view.z > 0.5) return false;
  if (_view.z >= -0.1) return Math.hypot(_view.x, _view.y) < 3.0;
  _ndc.copy(_view).applyMatrix4(camera.projectionMatrix);
  return _ndc.z >= -1 && _ndc.z <= 1 && Math.abs(_ndc.x) < 1 + m && Math.abs(_ndc.y) < 1 + m;
}

function isTeamOnScreen(m = 0.15) {
  camera.updateMatrixWorld();
  for (let d = 0; d <= SLEIGH_D + 2; d += 2) {
    trail.sample(d, _visSample);
    if (onScreen(_visSample, m)) return true;
  }
  for (const b of allBodies) {
    const pos = b.root.position;
    if (onScreen([pos.x, pos.y, pos.z], m)) return true;
  }
  return false;
}
const isTeamOffScreen = (m = 0.15) => !isTeamOnScreen(m);

function resetTeamPose() {
  for (const b of allBodies) {
    b.init = false;
    b.bank = 0;
    if (b.ox !== undefined) { b.ox = 0; b.oy = 0; b.vx = 0; b.vy = 0; }
  }
  prevY = null;
  prevVy = 0;
}

function isSpanOffScreen(origin, dir, m = 0.25) {
  camera.updateMatrixWorld();
  for (let d = 0; d <= SLEIGH_D + 2; d += 2) {
    const px = origin[0] - dir[0] * d;
    const py = origin[1] - dir[1] * d;
    const pz = origin[2] - dir[2] * d;
    if (onScreen([px, py, pz], m)) return false;
  }
  return true;
}

function startPass(i) {
  const passDef = PASSES[i];
  // Intentional cinematic shot switch while the entire team is off-screen
  camRig.snapToShot(passDef.name, 0);
  applyCamera(camRig.pos, camRig.look, camRig.fov);

  const sp = passSpline(passDef, aspectW, TAIL);
  let startS = 0;
  const p = sp.atExt(0);
  // Guarantee the whole team starts completely outside the shot's frustum even on extreme aspect ratios
  let guard = 0;
  while (!isSpanOffScreen(p, sp.dirIn, 0.25) && guard < 35) {
    startS -= 3;
    sp.atExt(startS, p);
    guard++;
  }
  trail.reset(p[0], p[1], p[2], ...sp.dirIn);
  state.run = { name: passDef.name, isExit: false, spline: sp, s: startS, speed: AUTO_SPEED * SPEED };
  state.ff = 1;
  resetTeamPose();
  poseTeam(0, AUTO_SPEED * SPEED);
  magicTrail.reset();
  prevCamDist = null;
  smoothRadialVel = 0;
  app.dataset.pass = passDef.name;
}
function nextPass() { passIdx = ONLY ?? (passIdx + 1) % PASSES.length; startPass(passIdx); }

function setMode(m) {
  if (m === state.mode) return;
  if (m === 'follow') {
    if (!state.run || state.gap > 0 || isTeamOffScreen(0.25)) {
      // Whole team is off-screen: bring it in cleanly from well outside the side nearest the pointer
      const side = state.pointer.x < 0 ? -1 : 1;
      const z = -14;
      const dz = Math.max(camera.position.z - z, 10);
      const halfW = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * camera.aspect * dz;
      const dir = [-side, 0, 0.14];
      const dl = Math.hypot(...dir);
      dir[0] /= dl; dir[1] /= dl; dir[2] /= dl;
      const p = [camera.position.x + side * (halfW * 1.38 + 6), 23, z];
      let guard = 0;
      while (!isSpanOffScreen(p, dir, 0.25) && guard < 12) {
        p[0] += side * 4;
        guard++;
      }
      trail.reset(p[0], p[1], p[2], ...dir);
      chaser.set(p, dir, 10 * SPEED);
      leadSpeed = 10 * SPEED;
      smoothSpeed = leadSpeed;
      resetTeamPose();
      poseTeam(0, leadSpeed);
      magicTrail.reset();
      prevCamDist = null;
      smoothRadialVel = 0;
    } else {
      // Seamless C1 handoff in-place from current heading and speed
      const v0 = Math.max(leadSpeed, 6.8 * SPEED);
      chaser.set(trail.head, headDir(), v0);
    }
    state.run = null; state.gap = 0; state.hold = 0; state.ff = 1;
    pointerTarget(true);
  } else {
    if (isTeamOffScreen(0.25)) {
      state.run = null;
      state.gap = 0.25;
      app.dataset.pass = 'gap';
    } else {
      const sp = exitSpline([...trail.head], headDir(), aspectW, TAIL);
      state.run = { name: 'exit', isExit: true, spline: sp, s: 0, speed: Math.max(leadSpeed, AUTO_SPEED * SPEED * 0.85) };
      state.ff = 1;
      app.dataset.pass = 'exit';
    }
  }
  state.mode = m;
  syncUI();
}

// ---------------------------------------------------------------------------
// Input: pointer -> smoothly filtered point on a vertical plane in front of the village
// ---------------------------------------------------------------------------
const ray = new THREE.Raycaster();
const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -1);  // z = +1, ~35-37 m from the camera
const _hit = new THREE.Vector3();
const _ndc2 = new THREE.Vector2();
function pointerTarget(snap = false) {
  // Keep the target comfortably inside the frame so the whole team stays in shot
  _ndc2.set(
    THREE.MathUtils.clamp(state.pointer.x, -0.78, 0.78),
    THREE.MathUtils.clamp(state.pointer.y, -0.18, 0.56),
  );
  ray.setFromCamera(_ndc2, camera);
  if (!ray.ray.intersectPlane(plane, _hit)) return;
  _hit.x = THREE.MathUtils.clamp(_hit.x, -23 * aspectW, 23 * aspectW);
  _hit.y = THREE.MathUtils.clamp(_hit.y, 17.5, 27.5);
  state.rawTarget.copy(_hit);
  if (snap) state.target.copy(_hit);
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

// ---------------------------------------------------------------------------
// Procedural soundscape (Web Audio, capture-phase unlock, M mute, ?sfx=0)
// ---------------------------------------------------------------------------
const soundBtn = document.querySelector('[data-testid="sound-toggle"]');
let audioCtx = null;
let sfx = null;
let sfxMuted = SFX_DISABLED;
let prevCamDist = null;
let smoothRadialVel = 0;

function syncSoundUI() {
  if (!soundBtn) return;
  const active = !SFX_DISABLED && !sfxMuted;
  soundBtn.setAttribute('aria-pressed', String(active));
}
function ensureAudio() {
  if (SFX_DISABLED) return null;
  if (!audioCtx) {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return null;
    audioCtx = new AudioCtor();
    sfx = createSfx(audioCtx, LOOP ? { loopT: LOOP } : {});
    if (LOOP && plan) sfx.setLoop(plan);
    sfx.setMuted(sfxMuted);
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return sfx;
}
function unlockAudio() {
  if (SFX_DISABLED) return;
  ensureAudio();
  if (audioCtx && audioCtx.state === 'running') {
    window.removeEventListener('pointerdown', unlockAudio, { capture: true });
    window.removeEventListener('keydown', unlockAudio, { capture: true });
  }
}
function toggleMute() {
  if (SFX_DISABLED) return;
  sfxMuted = !sfxMuted;
  if (!sfxMuted) ensureAudio();
  if (sfx) sfx.setMuted(sfxMuted);
  syncSoundUI();
}
if (!SFX_DISABLED) {
  // Attempt immediate autoplay (works with --autoplay-policy=no-user-gesture-required & ?ui=0)
  ensureAudio();
  window.addEventListener('pointerdown', unlockAudio, { capture: true });
  window.addEventListener('keydown', unlockAudio, { capture: true });
}
soundBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleMute();
});
syncSoundUI();

const ui = document.querySelector('[data-testid="mode-switch"]');
function syncUI() {
  app.dataset.mode = state.mode;
  app.dataset.lock = lock ?? 'none';
  ui?.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
}
ui?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; lock = b.dataset.mode; setMode(lock); syncUI(); });
addEventListener('keydown', (e) => {
  if (e.key === 'm' || e.key === 'M') { if (LOOP) toggleMute(); }
  if (LOOP) return;   // the loop timeline is Cinematic only
  if (e.key === 'c' || e.key === 'C') { lock = 'auto'; setMode('auto'); syncUI(); }
  if (e.key === 'f' || e.key === 'F') { lock = 'follow'; setMode('follow'); syncUI(); }
  if (e.key === 'm' || e.key === 'M') { toggleMute(); }
});
syncUI();

// ---------------------------------------------------------------------------
// Pose a body from the smooth C1 trail: reference-up frame + low-pass, rate-limited bank
// ---------------------------------------------------------------------------
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const MAX_BANK = THREE.MathUtils.degToRad(34);
const MAX_BANK_RATE = 1.15;    // rad/s (~66 deg/s)
const G_BANK = 16.0;
const _posArr = [0, 0, 0], _tanArr = [0, 0, 0], _curvArr = [0, 0, 0];
const _pos = new THREE.Vector3(), _f = new THREE.Vector3();
const _r0 = new THREE.Vector3(), _u0 = new THREE.Vector3();
const _r = new THREE.Vector3(), _u = new THREE.Vector3();
const _sr = new THREE.Vector3(), _su = new THREE.Vector3();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion();

function place(body, d, span, speed, dt, lateral = 0, secondary = false) {
  trail.sample(d, _posArr);
  trail.tangent(d, _tanArr);
  trail.curvature(d, span, _curvArr);

  _pos.set(_posArr[0], _posArr[1], _posArr[2]);
  _f.set(_tanArr[0], _tanArr[1], _tanArr[2]).normalize();

  // Level reference-up frame with parallel-transport fallback if ever near vertical
  _r0.crossVectors(WORLD_UP, _f);
  if (_r0.lengthSq() < 1e-4) {
    _r0.copy(body.prevRight).addScaledVector(_f, -body.prevRight.dot(_f));
    if (_r0.lengthSq() < 1e-4) _r0.set(1, 0, 0);
  }
  _r0.normalize();
  _u0.crossVectors(_f, _r0).normalize();

  // Bank strictly from horizontal/lateral curvature so pitch-downs can never flip roll
  const latCurv = _curvArr[0] * _r0.x + _curvArr[1] * _r0.y + _curvArr[2] * _r0.z;
  const targetBank = THREE.MathUtils.clamp(Math.atan2(latCurv * speed * speed, G_BANK), -MAX_BANK, MAX_BANK);

  if (!body.init || dt <= 0) {
    body.bank = targetBank;
  } else {
    const desired = body.bank + (targetBank - body.bank) * (1 - Math.exp(-dt * 4.5));
    const maxStep = MAX_BANK_RATE * dt;
    body.bank += THREE.MathUtils.clamp(desired - body.bank, -maxStep, maxStep);
  }

  const cb = Math.cos(body.bank), sb = Math.sin(body.bank);
  _r.copy(_r0).multiplyScalar(cb).addScaledVector(_u0, -sb);
  _u.copy(_u0).multiplyScalar(cb).addScaledVector(_r0, sb);
  _m.makeBasis(_r, _u, _f);
  _q.setFromRotationMatrix(_m);

  if (!body.init || dt <= 0) {
    body.q.copy(_q);
    body.prevRight.copy(_r0);
    body.init = true;
  } else {
    body.q.slerp(_q, 1 - Math.exp(-dt * 12));
    body.prevRight.copy(_r0);
  }
  body.root.quaternion.copy(body.q);

  // Derive lateral/vertical offset axes from smoothed body.q so offsets never snap
  _sr.set(1, 0, 0).applyQuaternion(body.q);
  _su.set(0, 1, 0).applyQuaternion(body.q);

  let ox = 0, oy = 0;
  if (secondary && dt > 0) {
    const ph = body.phase * Math.PI * 2;
    const tgtX = THREE.MathUtils.clamp(-body.bank * 0.055 + Math.sin(t * 2.1 + ph) * 0.018, -0.055, 0.055);
    const tgtY = Math.sin(t * 3.4 + ph) * 0.032;
    const k = 22, c = 8.5;
    body.vx += ((tgtX - body.ox) * k - body.vx * c) * dt;
    body.vy += ((tgtY - body.oy) * k - body.vy * c) * dt;
    body.ox = THREE.MathUtils.clamp(body.ox + body.vx * dt, -0.065, 0.065);
    body.oy = THREE.MathUtils.clamp(body.oy + body.vy * dt, -0.055, 0.055);
    ox = body.ox;
    oy = body.oy;
  }

  body.root.position.copy(_pos).addScaledVector(_sr, lateral + ox).addScaledVector(_su, oy);
  return _pos;
}

function poseTeam(dt, speed) {
  place(team.rudolph, 0, 1.0, speed, dt, 0, true);
  team.pairs.forEach(([l, r], k) => {
    const d = (k + 1) * PAIR_GAP;
    place(l, d, 1.0, speed, dt, -PAIR_HALF, true);
    place(r, d + 0.12, 1.0, speed, dt, PAIR_HALF, true);
  });
  return place(team.sleigh, SLEIGH_D, 1.4, speed, dt, 0, false).clone();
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
  // grain re-seeds 24x/s; in loop mode its frame counter wraps with the loop (24 * T frames)
  const n = hash(px.x.add(px.y.mul(4099.0)).add(floor(uTime.mul(24.0)).mod(LOOP ? 24.0 * LOOP : 97.0).mul(7919.0))).sub(0.5);
  const luma = dot(graded.rgb, vec3(0.2126, 0.7152, 0.0722));
  pipeline.outputNode = vec4(graded.add(n.mul(0.022).mul(smoothstep(0.0, 0.3, luma).mul(0.7).add(0.3))), 1.0);
}

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------
const clock = new THREE.Clock();
let t = 0, leadSpeed = AUTO_SPEED * SPEED, smoothSpeed = AUTO_SPEED * SPEED;
const cadenceFor = (v) => THREE.MathUtils.clamp(v / 12, 0.55, 1.25) * 0.62;
let smoothCadence = cadenceFor(AUTO_SPEED * SPEED);
let prevVy = 0, prevY = null;
const IDLE = 4.5, IDLE_OUT = 1.5;
const tmp = new THREE.Vector3();
const _centreArr = [0, 0, 0], _dirArr = [0, 0, 0];
const _centreVec = new THREE.Vector3(), _sfxNdc = new THREE.Vector3();
const collar = (d, side) => d.root.localToWorld(tmp.set(side * 0.17, 1.12, 0.62)).clone();
let camSnap = false;      // next camera update is a hard cut onto its target (loop segment starts)
let audible = !LOOP;      // loop mode: only real-time steps make sound (never seeks / replays)
let lastTele = null;      // sound telemetry of the latest step (loop mode: read by the offline renderer)

if (LOOP) {
  // the flight is driven by the loop timeline below
} else if (state.mode === 'follow') {
  const z = -14;
  const dz = Math.max(camera.position.z - z, 10);
  const halfW = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * camera.aspect * dz;
  const dir = [-1, 0, 0.14];
  const dl = Math.hypot(...dir);
  dir[0] /= dl; dir[1] /= dl; dir[2] /= dl;
  const p = [camera.position.x + halfW * 1.38 + 6, 23, z];
  trail.reset(p[0], p[1], p[2], ...dir);
  chaser.set(p, dir, 10 * SPEED);
  leadSpeed = 10 * SPEED;
  smoothSpeed = leadSpeed;
  resetTeamPose();
  poseTeam(0, leadSpeed);
  magicTrail.reset();
  app.dataset.pass = 'follow';
} else {
  startPass(passIdx);
  state.hold = 0.6;   // seconds of establishing shot before the first pass moves
}

function step(dt) {
  t += dt;
  uTime.value = t;
  uAge.value = t;

  if (state.mode === 'follow' && lock !== 'follow') {
    const idle = now() - state.pointer.last;
    if (idle > IDLE || (!state.pointer.inside && idle > IDLE_OUT)) setMode('auto');
  }
  if (state.mode === 'follow') {
    pointerTarget(false);
    state.target.lerp(state.rawTarget, 1 - Math.exp(-dt * 3.8));
    chaser.step(dt, state.target.toArray(), {
      minSpeed: 6.8 * SPEED,
      maxSpeed: 15 * SPEED,
      maxTurn: 1.35,
      minRadius: 6.2,
      maxLatAccel: 12.5,
      floor: 15.5,
      ceiling: 30,
    });
    trail.push(...chaser.p);
    leadSpeed = chaser.speed;
  } else if (state.hold > 0) {
    state.hold -= dt;
  } else if (state.gap > 0) {
    state.gap -= dt;
    if (state.gap <= 0 && isTeamOffScreen(0.18)) nextPass();
  } else if (state.run) {
    // Smoothly blend exit speed toward AUTO_SPEED
    const targetV = AUTO_SPEED * SPEED;
    state.run.speed += (targetV - state.run.speed) * (1 - Math.exp(-dt * 2.2));
    // Fast-forward ONLY while the entire team is far outside the frustum; always 1.0 before entering view
    const farAway = isTeamOffScreen(0.45);
    const targetFF = farAway ? 2.0 : 1.0;
    state.ff += (targetFF - state.ff) * (1 - Math.exp(-dt * (farAway ? 4 : 18)));
    if (!isTeamOffScreen(0.18)) state.ff = 1;
    state.run.s += state.run.speed * state.ff * dt;
    leadSpeed = state.run.speed;
    trail.push(...state.run.spline.atExt(state.run.s));
    if (state.run.s >= state.run.spline.length && (isTeamOffScreen(0.20) || state.run.s > state.run.spline.length + 120)) {
      state.run = null;
      state.gap = 0.6;
      state.ff = 1;
      app.dataset.pass = 'gap';
    }
  }
  afterLeader(dt);
}

// camera: bespoke cinematic shots in auto mode, lazy non-nauseating framing in follow mode
function cameraStep(dt) {
  trail.sample(SLEIGH_D * 0.5, _centreArr);
  trail.tangent(SLEIGH_D * 0.5, _dirArr);
  const teamVis = onScreen(_centreArr, 0.6);
  let camKind = 'pass';
  let shotName = camRig.shotName;
  let passU = 0;
  if (state.mode === 'follow') {
    camKind = 'follow';
  } else if (state.run && state.run.isExit) {
    camKind = 'exit';
  } else if (state.gap > 0 || !state.run) {
    camKind = 'gap';
    passU = 1;
  } else {
    camKind = 'pass';
    shotName = state.run.name;
    passU = THREE.MathUtils.clamp(state.run.s / Math.max(state.run.spline.length, 1e-3), 0, 1);
  }
  const cam = camRig.step(dt, {
    t,
    kind: camKind,
    shotName,
    u: passU,
    teamCenter: _centreArr,
    teamDir: _dirArr,
    teamVisible: teamVis,
    pointer: state.pointer,
    snap: camSnap,
  });
  camSnap = false;
  applyCamera(cam.pos, cam.look, cam.fov);
  return teamVis;
}

// Everything after the leader moved: team pose, gallop, harness, camera, stardust, sound, world
function afterLeader(dt) {
  // Smooth airspeed and gallop cadence (never rewinds or pops)
  smoothSpeed += (leadSpeed - smoothSpeed) * (1 - Math.exp(-dt * 4));
  const targetCadence = cadenceFor(smoothSpeed);
  smoothCadence += (targetCadence - smoothCadence) * (1 - Math.exp(-dt * 3.5));

  const sleighPos = poseTeam(dt, smoothSpeed);
  for (const d of team.deer) d.mixer.update(dt * Math.max(smoothCadence, 0.25));

  // sleigh + Santa secondary motion
  const S = team.santa, sl = team.sleigh;
  sl.body.position.y = 0.06 * Math.sin(t * 2.0);
  sl.body.rotation.x = 0.025 * Math.sin(t * 1.3 + 0.6);
  S.torso.position.y = 0.025 * Math.sin(t * 4.1 + 1);
  S.head.rotation.y = 0.12 * Math.sin(t * 0.6);
  const vy = prevY === null || dt <= 0 ? 0 : (sleighPos.y - prevY) / Math.max(dt, 1e-3); prevY = sleighPos.y;
  const acc = dt <= 0 ? 0 : THREE.MathUtils.clamp((vy - prevVy) / Math.max(dt, 1e-3), -60, 60); prevVy = vy;
  S.pomV += (-70 * S.pomA - 5 * S.pomV - acc * 0.06) * dt; S.pomA += S.pomV * dt;
  S.hat.rotation.x = THREE.MathUtils.clamp(S.pomA, -0.6, 0.6) + 0.05 * Math.sin(t * 3);
  S.arms.forEach(({ sh }, i) => { sh.rotation.x = 0.08 * Math.sin(t * 2.6 + i * 0.5); });
  if (team.rudolph.pulse) team.rudolph.pulse.value = 1 + 0.2 * Math.sin(t * 3.3) + 0.08 * Math.sin(t * 8.1);

  scene.updateMatrixWorld(true);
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

  const teamVis = cameraStep(dt);
  if (import.meta.env.DEV && window.__camOverride) window.__camOverride(camera, team);

  // GPU magic stardust & runner ribbons (emit only while flying; existing sparks fade on GPU)
  const isFlying = state.hold <= 0 && (state.mode === 'follow' || Boolean(state.run));
  magicTrail.update(t, dt, camera, { emit: isFlying });

  // Procedural audio: spatialized gallop-synced bells, wind/whoosh, distant village ambience
  const live = sfx && audioCtx && audioCtx.state === 'running' && !sfxMuted;
  if (live || LOOP) {
    _centreVec.set(_centreArr[0], _centreArr[1], _centreArr[2]);
    const dist = camera.position.distanceTo(_centreVec);
    const rawRadVel = prevCamDist === null || dt <= 0 ? 0 : (prevCamDist - dist) / Math.max(dt, 1e-3);
    prevCamDist = dist;
    smoothRadialVel += (THREE.MathUtils.clamp(rawRadVel, -30, 30) - smoothRadialVel) * (1 - Math.exp(-dt * 6));
    _sfxNdc.copy(_centreVec).project(camera);
    const sx = Number.isFinite(_sfxNdc.x) ? _sfxNdc.x : 0;
    lastTele = {
      distance: dist,
      screenX: sx,
      speed: isFlying ? smoothSpeed : 0,
      radialVel: isFlying ? smoothRadialVel : 0,
      cadence: smoothCadence,
      onScreen: teamVis && isFlying,
      ...(LOOP ? { loopTime: t } : {}),
    };
    if (live && audible) sfx.step(dt, lastTele);
  }

  world.update(t, dt);
}

// ---------------------------------------------------------------------------
// Seamless loop (?loop=T, default 20 s): pass 'flyby' then 'swoop', exactly T seconds.
// Fixed 1/60 s steps; step k shows loop time (k mod STEPS) / 60 and depends on nothing else:
// each pass starts on a cut with a full reset (trail pre-filled along the path, camera at rest
// on its target, poses, gallop, stardust RNG), so seeking anywhere is exact and frame k + STEPS
// is frame k. Time-driven shaders use loop-snapped rates (src/loopNodes.js).
// The plan is calibrated per aspect ratio: the team bursts into frame ~0.5 s after each cut and
// the next cut happens right after it has fully left, then speeds are scaled to fill T exactly.
// ---------------------------------------------------------------------------
const LOOP_PASSES = ['flyby', 'swoop'];
const LOOP_ENTER = [0.6, 0.45];   // s after each cut when the head of the team enters the frame
const LOOP_EXIT_PAD = 0.12;       // s between the team fully leaving the frame and the next cut
let simKw = -1;
let loopK = 0;

function teamInFrame(m) {
  camera.updateMatrixWorld();
  for (let d = 0; d <= SLEIGH_D + 1; d += 1) {
    trail.sample(d, _visSample);
    if (onScreen(_visSample, m)) return true;
  }
  return false;
}

function segStart(seg) {
  t = seg.k0 * STEP;
  uTime.value = t; uAge.value = t;
  const sp = seg.sp, back = TAIL + 10;
  const a = sp.atExt(seg.sIn - back), b = sp.atExt(seg.sIn - back + 0.5);
  trail.reset(a[0], a[1], a[2], b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  for (let s = seg.sIn - back + 0.1; s < seg.sIn - 1e-6; s += 0.1) trail.push(...sp.atExt(s));
  trail.push(...sp.atExt(seg.sIn));
  state.mode = 'auto';
  state.run = { name: seg.name, isExit: false, spline: sp, s: seg.sIn, speed: seg.v };
  state.gap = 0; state.hold = 0; state.ff = 1;
  leadSpeed = smoothSpeed = seg.v;
  smoothCadence = cadenceFor(seg.v);
  resetTeamPose();
  team.santa.pomA = 0; team.santa.pomV = 0;
  for (const d of team.deer) { d.act.time = d.phase * d.act.getClip().duration; d.mixer.update(0); }
  magicTrail.reset(20261225 + seg.i * 7919);
  prevCamDist = null; smoothRadialVel = 0;
  camRig.shotName = seg.name;
  camSnap = true;
  app.dataset.pass = seg.name;
}

// CPU-only dry run of one pass (trail + camera, no rendering): when does the team enter / leave?
function dryRun(name, sIn, v) {
  const sp = passSpline(PASSES.find((p) => p.name === name), aspectW, TAIL);
  const seg = { i: 0, name, sp, sIn, v, k0: 0 };
  segStart(seg);
  cameraStep(0);
  const startVisible = teamInFrame(0.02);
  let enter = -1, last = -1;
  const maxJ = Math.ceil((sp.length + TAIL + 80 - sIn) / v / STEP);
  for (let j = 1; j <= maxJ; j++) {
    t = j * STEP;
    state.run.s = sIn + v * j * STEP;
    trail.push(...sp.atExt(state.run.s));
    cameraStep(STEP);
    if (enter < 0 && teamInFrame(0.02)) enter = j;
    if (teamInFrame(0.2)) last = j;
  }
  return { sp, startVisible, enter: enter * STEP, leave: last * STEP };
}

function calibratePass(name, enterAt, v) {
  let sIn = -12, r = dryRun(name, sIn, v);
  for (let g = 0; r.startVisible && g < 12; g++) { sIn -= 10; r = dryRun(name, sIn, v); }
  for (let it = 0; it < 3; it++) {
    if (r.enter < 0) break;
    sIn += v * (r.enter - enterAt);
    r = dryRun(name, sIn, v);
  }
  const sOut = sIn + v * (r.leave + LOOP_EXIT_PAD);
  return { name, sp: r.sp, sIn, sOut, enter: r.enter, dur: (sOut - sIn) / v };
}

function buildPlan() {
  let v = AUTO_SPEED;
  let cal = LOOP_PASSES.map((n, i) => calibratePass(n, LOOP_ENTER[i], v));
  for (let it = 0; it < 2; it++) {
    const total = cal.reduce((a, c) => a + c.dur, 0);
    v *= total / LOOP;          // same speed everywhere, scaled so both passes fill T
    cal = LOOP_PASSES.map((n, i) => calibratePass(n, LOOP_ENTER[i], v));
  }
  const total = cal.reduce((a, c) => a + c.dur, 0);
  const k1 = Math.round((cal[0].dur / total) * STEPS);
  const ks = [[0, k1], [k1, STEPS]];
  const segs = cal.map((c, i) => ({
    i, name: c.name, sp: c.sp, sIn: c.sIn, sOut: c.sOut,
    k0: ks[i][0], k1: ks[i][1],
    v: (c.sOut - c.sIn) / ((ks[i][1] - ks[i][0]) * STEP),
    enter: c.enter,
  }));
  const t1 = k1 * STEP;
  const cad = cadenceFor((segs[0].v + segs[1].v) / 2);
  plan = {
    T: LOOP, steps: STEPS, aspect: camera.aspect, segs,
    // offline/live sound: gallop bell half-beats per second (even count per loop), village events
    beatRate: snapCyclesEven(computeSfxParams({ cadence: cad, speed: segs[0].v }).gallopHz * 2, LOOP),
    events: [
      { type: 'church', at: +(t1 + 0.35).toFixed(4), level: 0.7 },
      { type: 'celesta', at: +(LOOP - 3.4).toFixed(4), level: 0.58 },
    ],
  };
  simKw = -1;
  if (sfx) sfx.setLoop(plan);
  return plan;
}

const segFor = (kw) => (kw < plan.segs[0].k1 ? plan.segs[0] : plan.segs[1]);

function simTo(kw) {
  const seg = segFor(kw);
  if (simKw < 0 || kw < simKw || segFor(simKw) !== seg) {
    segStart(seg);
    afterLeader(0);
    simKw = seg.k0;
  }
  while (simKw < kw) {
    simKw++;
    t = simKw * STEP;
    uTime.value = t; uAge.value = t;
    state.run.s = seg.sIn + seg.v * (simKw - seg.k0) * STEP;
    trail.push(...seg.sp.atExt(state.run.s));
    leadSpeed = seg.v;
    afterLeader(STEP);
  }
}

// compile every pipeline before the first frame so the opening isn't a stutter
if (LOOP) {
  buildPlan();
  simTo(0);
} else {
  step(1 / 60);
}
await renderer.compileAsync(scene, camera);
pipeline.render();
clock.getDelta();

if (!LOOP) {
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 1 / 20);
    step(dt);
    pipeline.render();
  });
  window.addEventListener('resize', () => { frame(); renderer.setSize(window.innerWidth, window.innerHeight); });
} else {
  let acc = 0, last = null, paused = true;
  const advance = () => { loopK++; simTo(wrapStep(loopK, STEPS)); };
  const snapshot = () => [
    ...trail.head, ...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov,
    ...allBodies.flatMap((b) => [...b.root.position.toArray(), ...b.root.quaternion.toArray()]),
    ...team.deer.map((d) => d.act.time), team.santa.pomA, uTime.value,
  ];
  window.__loop = {
    T: LOOP, steps: STEPS,
    get k() { return loopK; },
    get plan() {
      return {
        aspect: +plan.aspect.toFixed(4), beatRate: plan.beatRate, events: plan.events,
        segs: plan.segs.map((s) => ({ name: s.name, k0: s.k0, k1: s.k1, speed: +s.v.toFixed(3), enter: +s.enter.toFixed(3) })),
      };
    },
    pause() { paused = true; },
    resume() { paused = false; last = null; acc = 0; },
    /** Show step k (any integer, forward or back; frame depends only on k mod steps) and wait until it is on screen. */
    async seek(k) {
      loopK = Math.round(k);
      simTo(wrapStep(loopK, STEPS));
      pipeline.render();
      await renderer.backend.device?.queue.onSubmittedWorkDone();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    },
    /** CPU state (team, camera, gallop, time) at the current step, for exactness checks. */
    state: snapshot,
    /** Which pass is on, and is any part of the team inside the frame right now? */
    probe() {
      return { k: loopK, kw: wrapStep(loopK, STEPS), pass: state.run?.name, s: state.run?.s, teamInFrame: teamInFrame(0) };
    },
    /** Sound telemetry for every step of one period (what the live page feeds src/sfx.js). */
    telemetry() {
      const keep = loopK, tele = [];
      for (let kw = 0; kw < STEPS; kw++) { simTo(kw); tele.push({ ...lastTele }); }
      loopK = keep; simTo(wrapStep(keep, STEPS));
      return { T: LOOP, steps: STEPS, step: STEP, aspect: plan.aspect, beatRate: plan.beatRate, events: plan.events, tele };
    },
    /**
     * Test hook: re-evaluate the time-driven consumers (shaders on uTime, clouds, tree light) at
     * the current step shifted by n whole loops (n = 0 restores), then render. Must not change pixels.
     */
    async retime(n) {
      const tw = wrapStep(loopK, STEPS) * STEP + n * LOOP;
      uTime.value = tw;
      world.update(tw, 0);
      pipeline.render();
      await renderer.backend.device?.queue.onSubmittedWorkDone();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    },
  };
  renderer.setAnimationLoop((now) => {
    if (!paused) {
      if (last !== null) acc += Math.min((now - last) / 1000, 0.25);
      last = now;
      let n = 0;
      audible = true;
      while (acc >= STEP && n < 4) { advance(); acc -= STEP; n++; }
      audible = false;
      if (n === 4) acc = 0;
    }
    pipeline.render();
  });
  window.addEventListener('resize', () => {
    frame();
    renderer.setSize(window.innerWidth, window.innerHeight);
    buildPlan();
    simTo(wrapStep(loopK, STEPS));
  });
  // no intro in loop mode: title and logo are already at full opacity on frame 0
  for (const el of document.querySelectorAll('.brand, .title')) el.style.transition = 'none';
}

await Promise.all([
  document.fonts.load('italic 500 20px "Cormorant Garamond"'),
  document.fonts.load('500 20px "JetBrains Mono"'),
]).catch(() => {});
app.dataset.ready = 'true';
document.body.classList.add('ready');
if (LOOP) {
  // shader compiles happen on the first frames; start the clock once frames are flowing
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))));
  loopK = 0; simTo(0);
  window.__loop.resume();
  document.body.dataset.loopStart = String(performance.now());
}

if (import.meta.env.DEV) window.__sleigh = { state, trail, chaser, team, world, camRig, magicTrail, get sfx() { return sfx; }, setMode, scene, camera, renderer, THREE, get plan() { return plan; } };
