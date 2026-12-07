import * as THREE from 'three/webgpu';
import { pass, uniform, screenUV, vec2, vec3, vec4, smoothstep, length, hash, floor, dot, mix, renderOutput, screenCoordinate } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { createWorld } from './world.js';
import { loadTeam, PAIRS, PAIR_GAP, SLEIGH_D, PAIR_HALF } from './team.js';
import { Trail, Chaser, Spline, PASSES, passSpline, exitSpline } from './flight.js';
import { CameraRig, responsiveFov } from './fx/cameraRig.js';
import { createSleighTrail } from './fx/sleighTrail.js';
import { createSfx, computeSfxParams } from './sfx.js';
import { LOOP_T } from './loopNodes.js';
import { STEP, wrapStep, snapCyclesEven, snapRad } from './loopMath.js';
import { cameraPath, heroPoints, window2, loopFov, SKIM, arcAt, speedAt, arcBasis, solve3 } from './loopShot.js';

const Q = new URLSearchParams(location.search);
// ?loop=T: deterministic T-second single shot (no cuts), Cinematic only; see README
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
const fovFor = LOOP ? loopFov : responsiveFov;
function applyCamera(pos, look, baseFov) {
  camera.position.set(pos[0], pos[1], pos[2]);
  const targetFov = lens(fovFor(baseFov, camera.aspect));
  // loop mode: always set it, so the lens never depends on the previous frame (exact seeks)
  if (LOOP || Math.abs(camera.fov - targetFov) > 1e-4) {
    camera.fov = targetFov;
    camera.updateProjectionMatrix();
  }
  camera.lookAt(look[0], look[1], look[2]);
  camera.updateMatrixWorld();
}
function frame() {
  const a = window.innerWidth / window.innerHeight;
  camera.aspect = a;
  camera.fov = lens(fovFor(camRig.fov, a));
  camera.updateProjectionMatrix();
  uAspect.value = a;
  aspectW = Math.max(0.75, Math.min(1.35, a / (16 / 9)));
  // loop: the path spreads with the frame's actual horizontal coverage (narrow cuts see less)
  if (LOOP) {
    const tanH = (fov) => Math.tan((fov * Math.PI) / 360);
    aspectW = Math.max(0.5, Math.min(1.35, (tanH(loopFov(40, a)) * a) / (tanH(40) * (16 / 9))));
  }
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
  if (LOOP) {
    // loop mode: the analytic one-shot camera (a pure function of loop time, no springs)
    const c = loopCam(t, plan);
    applyCamera(c.pos, c.look, c.fov);
    return onScreen(_centreArr, 0.6);
  }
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
  magicTrail.update(t, dt, camera, { emit: isFlying && (!LOOP || t < plan.emitOff) });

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
// Seamless loop (?loop=T, default 24 s): ONE continuous shot, no cuts (src/loopShot.js).
// Fixed 1/60 s steps; step k shows loop time (k mod STEPS) / 60 and depends on nothing else.
// The camera is an analytic closed C2 path of the loop phase (plus a gentle, smooth look-at
// tracking of the team while it is on screen), so it has no state and no seam. The team flies a
// single pass along HERO_PATH; at k = 0 it is far outside the frame, so the flight state (trail
// pre-filled along the path, poses, gallop, Santa's pompom, seeded stardust) is reset there,
// invisibly. Stardust stops emitting once the team has left and is fully faded by the wrap.
// Per aspect ratio, the start point and one speed are calibrated so the team enters the frame at
// LOOP_ENTER s and has fully left by T - LOOP_TAIL s (the camera then eases back to its start).
// ---------------------------------------------------------------------------
const LOOP_ENTER = 1.5;           // s: the head of the team appears (frame 0 is the empty village)
const LOOP_TAIL = 4.5;            // s before the wrap by which the whole team has left the frame
const LOOP_HERO = 0.44;           // loop phase at which the middle of the team is over the star
const LOOP_TRACK = 0.55;          // how much the look direction leans toward the team mid-pass
const camPath = LOOP ? cameraPath() : null;
const BREATH = LOOP ? [0.41, 0.73, 0.53, 0.29, 0.31, 0.37, 0.47].map((w) => snapRad(w, LOOP)) : null;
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

// Team centre at loop time t, low-passed (Gaussian over +-0.4 s) so the look-at stays silky
const _tc = [0, 0, 0];
function teamCentreSmooth(t, P, out) {
  out[0] = out[1] = out[2] = 0;
  let ws = 0;
  for (let j = -4; j <= 4; j++) {
    const w = Math.exp(-(j * j) / 8);
    P.sp.atExt(arcAt(P, t + j * 0.1) - SLEIGH_D * 0.5, _tc);
    out[0] += _tc[0] * w; out[1] += _tc[1] * w; out[2] += _tc[2] * w;
    ws += w;
  }
  out[0] /= ws; out[1] /= ws; out[2] /= ws;
  return out;
}

/** Camera pose at loop time t (pure function of t and the plan). */
const _ctr = [0, 0, 0];
function loopCam(t, P) {
  const c = camPath(t / LOOP);
  const B = BREATH, b = 0.1;
  c.pos[0] += (Math.sin(t * B[0]) * 0.65 + Math.sin(t * B[1] + 1.4) * 0.35) * b;
  c.pos[1] += (Math.sin(t * B[2] + 0.9) * 0.7 + Math.cos(t * B[3]) * 0.3) * b * 0.65;
  c.pos[2] += Math.sin(t * B[4] + 2.1) * b * 0.4;
  c.look[0] += Math.sin(t * B[5] + 0.5) * b * 0.45;
  c.look[1] += Math.cos(t * B[6] + 1.8) * b * 0.35;
  const w = LOOP_TRACK * window2(t, LOOP_ENTER - 1.1, LOOP_ENTER + 3.5, LOOP - LOOP_TAIL - 2.5, LOOP - 1.5);
  if (w > 1e-6) {
    teamCentreSmooth(t, P, _ctr);
    const dx = c.look[0] - c.pos[0], dy = c.look[1] - c.pos[1], dz = c.look[2] - c.pos[2];
    const L0 = Math.hypot(dx, dy, dz);
    const ex = _ctr[0] - c.pos[0], ey = _ctr[1] - c.pos[1], ez = _ctr[2] - c.pos[2];
    const L1 = Math.hypot(ex, ey, ez);
    const bx = (dx / L0) * (1 - w) + (ex / L1) * w;
    const by = (dy / L0) * (1 - w) + (ey / L1) * w;
    const bz = (dz / L0) * (1 - w) + (ez / L1) * w;
    const bl = Math.hypot(bx, by, bz);
    c.look[0] = c.pos[0] + (bx / bl) * L0;
    c.look[1] = c.pos[1] + (by / bl) * L0;
    c.look[2] = c.pos[2] + (bz / bl) * L0;
  }
  return c;
}

function segStart(P) {
  t = 0;
  uTime.value = t; uAge.value = t;
  const sp = P.sp, back = TAIL + 10, sIn = arcAt(P, 0), v0 = speedAt(P, 0);
  const a = sp.atExt(sIn - back), b = sp.atExt(sIn - back + 0.5);
  trail.reset(a[0], a[1], a[2], b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  for (let s = sIn - back + 0.1; s < sIn - 1e-6; s += 0.1) trail.push(...sp.atExt(s));
  trail.push(...sp.atExt(sIn));
  state.mode = 'auto';
  state.run = { name: 'hero', isExit: false, spline: sp, s: sIn, speed: v0 };
  state.gap = 0; state.hold = 0; state.ff = 1;
  leadSpeed = smoothSpeed = v0;
  smoothCadence = cadenceFor(v0);
  resetTeamPose();
  team.santa.pomA = 0; team.santa.pomV = 0;
  for (const d of team.deer) { d.act.time = d.phase * d.act.getClip().duration; d.mixer.update(0); }
  magicTrail.reset(20261225);
  prevCamDist = null; smoothRadialVel = 0;
  app.dataset.pass = 'hero';
}

// CPU-only scan of one period (analytic camera + path, no simulation or rendering):
// when does any part of the team first appear, and when has all of it left?
const _sp3 = [0, 0, 0];
function scanVisibility(P) {
  const vis = (t, m) => {
    const c = loopCam(t, P);
    applyCamera(c.pos, c.look, c.fov);
    camera.updateMatrixWorld();
    const s = arcAt(P, t);
    for (let d = -1; d <= SLEIGH_D + 1.5; d += 0.5) if (onScreen(P.sp.atExt(s - d, _sp3), m)) return true;
    return false;
  };
  let enter = -1, leave = -1;
  for (let k = 0; k < STEPS; k++) {
    const tt = k * STEP;
    if (enter < 0 && vis(tt, 0.1)) enter = tt;
    if (vis(tt, 0.22)) leave = tt;
  }
  return { enter, leave, atZero: vis(0, 0.22) };
}

function buildPlan() {
  const sp = new Spline(heroPoints(aspectW));
  const tE = LOOP_ENTER, tH = LOOP_HERO * LOOP, tL = LOOP - LOOP_TAIL;
  // the middle of the team is over the star at tH (Rudolph is half a team length past it)
  const sH = sp.s[64 * SKIM] + SLEIGH_D * 0.5;
  const P = { sp, s0: 0, v1: AUTO_SPEED, v2: AUTO_SPEED, a: tH - 2.5, D: 5 };
  P.s0 = sH - AUTO_SPEED * tH;
  let r = scanVisibility(P);
  for (let it = 0; it < 8 && r.enter >= 0; it++) {
    const sE = arcAt(P, r.enter), sL = arcAt(P, r.leave);
    const [s0, v1, v2] = solve3([arcBasis(P, tE), arcBasis(P, tH), arcBasis(P, tL)], [sE, sH, sL]);
    Object.assign(P, { s0, v1, v2 });
    r = scanVisibility(P);
  }
  if (r.atZero || r.enter < 0) console.warn('loop plan: team visible at frame 0 or never visible', r);
  const cad = cadenceFor(P.v2);
  plan = {
    T: LOOP, steps: STEPS, aspect: camera.aspect, ...P, hero: tH,
    enter: r.enter, leave: r.leave,
    emitOff: r.leave + 0.15,       // no new stardust once the team is gone: all faded by the wrap
    // offline/live sound: gallop bell half-beats per second (even count per loop), village events
    beatRate: snapCyclesEven(computeSfxParams({ cadence: cad, speed: P.v2 }).gallopHz * 2, LOOP),
    events: [
      { type: 'church', at: 0.5, level: 0.7 },
      { type: 'celesta', at: +(r.leave + 0.5).toFixed(4), level: 0.58 },
    ],
  };
  simKw = -1;
  if (sfx) sfx.setLoop(plan);
  return plan;
}

function simTo(kw) {
  if (simKw < 0 || kw < simKw) {
    segStart(plan);
    afterLeader(0);
    simKw = 0;
  }
  while (simKw < kw) {
    simKw++;
    t = simKw * STEP;
    uTime.value = t; uAge.value = t;
    state.run.s = arcAt(plan, t);
    trail.push(...plan.sp.atExt(state.run.s));
    leadSpeed = speedAt(plan, t);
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
        T: LOOP, steps: STEPS, aspect: +plan.aspect.toFixed(4), shot: 'hero (one continuous shot, no cuts)',
        speedApproach: +plan.v1.toFixed(3), speedHero: +plan.v2.toFixed(3),
        enter: +plan.enter.toFixed(3), hero: +plan.hero.toFixed(3), leave: +plan.leave.toFixed(3),
        emitOff: +plan.emitOff.toFixed(3), beatRate: plan.beatRate, events: plan.events,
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
    /** Camera pose at step k (analytic, no seek): { pos, look, fov } with fov the base (16:9) lens. */
    cameraAt(k) {
      const c = loopCam(wrapStep(Math.round(k), STEPS) * STEP, plan);
      return { pos: c.pos, look: c.look, fov: c.fov };
    },
    /** Test hook: hide/show the team, harness and stardust (for team-pixel checks). */
    setTeamVisible(v) {
      for (const b of allBodies) b.root.visible = v;
      team.harness.straps.visible = team.harness.bells.visible = v;
      magicTrail.sprites.visible = magicTrail.ribbonMesh.visible = v;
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
