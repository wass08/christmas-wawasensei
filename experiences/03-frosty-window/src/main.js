import * as THREE from 'three/webgpu';
import {
  pass, uniform, screenUV, uv, vec2, vec3, vec4, float, smoothstep, length, hash, floor, dot,
  renderOutput, screenCoordinate, texture, positionGeometry,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { createFrost } from './frost.js';
import { frostSetup } from './frostSetup.js';
import { createStreet } from './street.js';
import { createBokeh, snowLights, preBlurStreet, bokehGather, discBlur } from './bokeh.js';
import { createGlassMaterial } from './glass.js';
import { createFrame } from './frame.js';
import { createCup } from './cup.js';
import { createDrops } from './drops.js';
import { createSfx } from './sfx.js';
import { loopInput, LOOP_DEFAULTS, DEFAULT_SAFE_BOX } from './loop.js';

const q = new URLSearchParams(location.search);
const app = document.getElementById('app');
const mobileParam = q.get('mobile');
const isMobile = mobileParam === '1'
  ? true
  : mobileParam === '0'
    ? false
    : (matchMedia('(pointer: coarse)').matches || Math.min(innerWidth, innerHeight) < 600);
const SFX_DISABLED = q.get('sfx') === '0';
const LOOP_ENABLED = q.has('loop');
const LOOP_RAW = parseFloat(q.get('loop'));
const LOOP_T = LOOP_ENABLED
  ? (Number.isFinite(LOOP_RAW) && LOOP_RAW > 0 ? LOOP_RAW : LOOP_DEFAULTS.T)
  : 0;
const LOOP_TEXT = q.get('text') || LOOP_DEFAULTS.text;
const LOOP_LAYOUT = q.get('layout') === 'one' ? 'one' : LOOP_DEFAULTS.layout;

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGPURenderer({ antialias: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.domElement.dataset.testid = 'scene-canvas';
app.appendChild(renderer.domElement);
await renderer.init();
app.dataset.backend = renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';

// ---------------------------------------------------------------------------
// Physical Window Layout (meters; glass lies on z = 0)
// Fixed world coordinates keep the frost grid & frame rock-solid across resizes & parallax.
// ---------------------------------------------------------------------------
const layout = {
  xS: -0.34,       // left stile inner glass edge
  yR: -0.115,      // bottom rail inner glass edge
  yT: 0.34,        // top rail inner glass edge
  xB: 0.165,       // vertical glazing bar (muntin) center
  barHalf: 0.0135, // muntin half-width
  rx0: -0.34,
  ry0: -0.115,
  rx1: 0.44,
  ry1: 0.34,
};
const regionW = layout.rx1 - layout.rx0;
const regionH = layout.ry1 - layout.ry0;

// Oblique photographic camera framing (real ~25° yaw, slight downward pitch):
// Shows the deep recessed plaster reveal, stepped wooden sash, deep interior windowsill,
// vertical glazing bar receding in perspective, and a wide frosted main pane.
function getCameraRig(aspect) {
  const portrait = aspect < 1;
  if (portrait) {
    return {
      fov: 48,
      pos: new THREE.Vector3(0.17, 0.072, 0.58),
      target: new THREE.Vector3(-0.145, 0.048, 0.0),
      focusDist: 0.62,
    };
  }
  return {
    fov: 40,
    pos: new THREE.Vector3(0.185, 0.078, 0.495),
    target: new THREE.Vector3(-0.06, 0.025, 0.0),
    focusDist: 0.55,
  };
}

let rig = getCameraRig(innerWidth / innerHeight);
const camera = new THREE.PerspectiveCamera(rig.fov, innerWidth / innerHeight, 0.02, 200);
camera.position.copy(rig.pos);
camera.lookAt(rig.target);

// ---------------------------------------------------------------------------
// Frost Simulation (GPU Kobayashi phase-field on pane UV)
// ---------------------------------------------------------------------------
const FULL = q.get('frost') !== 'edge';   // default: fully frosted pane; ?frost=edge = frosted frame only
const { GW, GH, params: frostParams } = frostSetup({ isMobile, layout, regionW, regionH, full: FULL });
const frost = createFrost(renderer, {
  W: GW,
  H: GH,
  seed: +(q.get('seed') ?? 13),
  params: frostParams,
  enableSnapshot: LOOP_T > 0,
});
frost.init();

// ---------------------------------------------------------------------------
// Street: half-res HDR + depth -> tent pre-filter -> cat's-eye bokeh gather
//         -> native full-res HDR composite with physically-based bokeh sprites
// ---------------------------------------------------------------------------
const street = createStreet({ layout, loopT: LOOP_T });
const rtOpts = { type: THREE.HalfFloatType, depthBuffer: true };
const W0 = () => Math.max(2, Math.round(innerWidth * renderer.getPixelRatio()));
const H0 = () => Math.max(2, Math.round(innerHeight * renderer.getPixelRatio()));
const baseRT = new THREE.RenderTarget(1, 1, rtOpts);
const preBlurRT = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
const blurRT = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
const streetRT = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
const diffRT = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
const wideDiffRT = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });

const baseCoc = +(q.get('coc') ?? 0.031);
const cocForAspect = (a) => baseCoc * (a < 1 ? Math.min(1, a * 0.62 + 0.36) : 1.0);
const uCoc = uniform(cocForAspect(innerWidth / innerHeight));
const uAspect = uniform(innerWidth / innerHeight);
const uFocusDist = uniform(rig.focusDist);
const uTanHalfFov = uniform(Math.tan(THREE.MathUtils.degToRad(rig.fov * 0.5)));
const uBaseTexel = uniform(new THREE.Vector2(1 / 512, 1 / 512));
const uStreetResY = uniform(H0());

const preBlurQuad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial());
preBlurQuad.material.fragmentNode = preBlurStreet(baseRT.texture, uBaseTexel);

const blurQuad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial());
blurQuad.material.fragmentNode = bokehGather(
  preBlurRT.texture,
  { coc: uCoc, aspect: uAspect, focusDist: uFocusDist },
  isMobile ? 20 : 44,
);

const diffQuad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial());
diffQuad.material.colorNode = discBlur(
  streetRT.texture,
  vec2(uCoc.mul(1.18).div(uAspect), uCoc.mul(1.18)),
  isMobile ? 20 : 32,
);

const wideDiffQuad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial());
wideDiffQuad.material.colorNode = discBlur(
  diffRT.texture,
  vec2(uCoc.mul(3.1).div(uAspect), uCoc.mul(3.1)),
  isMobile ? 16 : 24,
);

const uRoom = uniform(1.0);
const uTime = uniform(0);
const uCam = uniform(new THREE.Vector2());

const comp = new THREE.Scene();
{
  const bg = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false }),
  );
  bg.material.vertexNode = vec4(positionGeometry.xy, 0, 1);
  bg.material.colorNode = texture(blurRT.texture, screenUV).rgb;
  bg.frustumCulled = false;
  bg.renderOrder = -1;
  comp.add(bg);

  const bu = {
    coc: uCoc,
    aspect: uAspect,
    gain: uniform(+(q.get('bk') ?? 0.44)),
    focusDist: uFocusDist,
    tanHalfFov: uTanHalfFov,
    resY: uStreetResY,
    time: uTime,
  };
  // ?lights=0..1 optionally thins the curated point lights (deterministic per light)
  const keep = +(q.get('lights') ?? 1.0);
  const thinned = keep >= 0.999
    ? street.lights
    : street.lights.filter((l, i) => ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1 < keep || l.keep);
  comp.add(createBokeh(thinned, bu, { baseTex: baseRT.texture, isMobile, loopT: LOOP_T }));
  const dynBokeh = createBokeh(street.dynamicLights, bu, { baseTex: baseRT.texture, isMobile, loopT: LOOP_T });
  street.setDynamicMesh(dynBokeh);
  comp.add(dynBokeh);
  comp.add(createBokeh(
    snowLights(isMobile ? 25 : 55),
    { ...bu, gain: uniform(0.62) },
    { snow: true, baseTex: baseRT.texture, isMobile, loopT: LOOP_T },
  ));
}

let streetForceRender = true;

function resizeTargets() {
  const w = W0(), h = H0();
  const bw = isMobile ? Math.ceil(w / 3) : Math.ceil(w / 2);
  const bh = isMobile ? Math.ceil(h / 3) : Math.ceil(h / 2);
  baseRT.setSize(bw, bh);
  preBlurRT.setSize(bw, bh);
  blurRT.setSize(bw, bh);
  uBaseTexel.value.set(1 / bw, 1 / bh);
  // Crisp native res on desktop; lean 0.55x on mobile for fast phone frame times.
  const sw = isMobile ? Math.ceil(w * 0.55) : w;
  const sh = isMobile ? Math.ceil(h * 0.55) : h;
  streetRT.setSize(sw, sh);
  uStreetResY.value = sh;
  diffRT.setSize(Math.ceil(w / (isMobile ? 6 : 4)), Math.ceil(h / (isMobile ? 6 : 4)));
  wideDiffRT.setSize(Math.ceil(w / (isMobile ? 14 : 12)), Math.ceil(h / (isMobile ? 14 : 12)));
  streetForceRender = true;
}
resizeTargets();

// ---------------------------------------------------------------------------
// Main scene: pane + 3D architectural window frame + cozy room IBL + warm/cool lights
// ---------------------------------------------------------------------------
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x06070c);

// Procedural PMREM environment map: warm dimly-lit tungsten room behind viewer,
// cold indigo night window opening ahead -> authentic PBR sheen on wood & plaster!
{
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x0b0908);

  const mkPanel = (w, h, color, pos, rot) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    m.position.set(...pos);
    m.rotation.set(...rot);
    envScene.add(m);
  };
  // Warm 3000K table-lamp softbox behind viewer, upper-right (+X, +Y, +Z)
  mkPanel(3.2, 3.2, new THREE.Color(1.75, 1.25, 0.78), [2.6, 1.8, 3.2], [0, -Math.PI * 0.78, 0]);
  // Subtle warm room wall bounce on left-back
  mkPanel(4.0, 3.0, new THREE.Color(0.24, 0.18, 0.13), [-3.2, 0.4, 2.5], [0, Math.PI * 0.65, 0]);
  // Cold midnight-blue winter night opening outside (-Z)
  mkPanel(5.0, 4.0, new THREE.Color(0.28, 0.44, 0.82), [0, 0.4, -3.5], [0, 0, 0]);
  // Warm street-bokeh glow lower outside (-Z, -Y)
  mkPanel(3.5, 1.5, new THREE.Color(0.55, 0.34, 0.16), [-0.6, -1.2, -3.3], [0, 0, 0]);
  // Dark cozy ceiling / floor
  mkPanel(8, 8, new THREE.Color(0.06, 0.055, 0.05), [0, 3.5, 0], [Math.PI / 2, 0, 0]);
  mkPanel(8, 8, new THREE.Color(0.03, 0.028, 0.026), [0, -3.5, 0], [-Math.PI / 2, 0, 0]);

  scene.environment = pmrem.fromScene(envScene, 0.06).texture;
  scene.environmentIntensity = 0.72;
  pmrem.dispose();
}

const glassMat = createGlassMaterial({
  frost,
  streetTex: streetRT.texture,
  diffuseTex: diffRT.texture,
  wideDiffTex: wideDiffRT.texture,
  layout,
  isMobile,
  loopT: LOOP_T,
  u: {
    room: uRoom,
    time: uTime,
    cam: uCam,
    aspect: uAspect,
    view: uniform(q.get('view') === 'street' ? 1 : 0),
  },
});

const pane = new THREE.Mesh(new THREE.PlaneGeometry(regionW, regionH), glassMat);
pane.position.set((layout.rx0 + layout.rx1) / 2, (layout.ry0 + layout.ry1) / 2, 0);
scene.add(pane);

const DROP_SEED = +(q.get('seed') ?? 13) + 28;
const drops = createDrops({
  layout,
  regionW,
  regionH,
  streetTex: streetRT.texture,
  baseTex: baseRT.texture,
  u: { room: uRoom, aspect: uAspect },
  isMobile,
  seed: DROP_SEED,
});
scene.add(drops.mesh);

const frame = await createFrame({ layout });
scene.add(frame);
const cup = await createCup({ layout, scene, camera, renderer, isMobile, frame, loopT: LOOP_T });
scene.add(cup.group);

// Physically motivated moody warm-room vs cold-night lighting
{
  // Warm 3000K tungsten table lamp behind viewer to the right: rakes gently across sill & ovolo mouldings
  const lamp = new THREE.PointLight(0xffd2a4, 1.48, 0, 2);
  lamp.position.set(0.75, 0.46, 1.05);
  scene.add(lamp);

  // Subtle warm interior fill to keep plaster reveal readable in deep moody shadow
  const roomBounce = new THREE.PointLight(0xffb478, 0.22, 0, 2);
  roomBounce.position.set(-0.60, -0.05, 0.98);
  scene.add(roomBounce);

  // Cold winter moonlight streaming through the glass onto inner sash rebates & putty bead
  const fromOutside = new THREE.DirectionalLight(0x7ca6f0, 0.88);
  fromOutside.position.set(-0.25, 0.40, -1.0);
  scene.add(fromOutside);

  // Subtle warm streetlamp bounce grazing the glass-side edge of the left stile & vertical muntin
  const streetBounce = new THREE.PointLight(0xffad54, 0.24, 1.8, 2);
  streetBounce.position.set(-0.12, 0.04, -0.25);
  scene.add(streetBounce);

  scene.add(new THREE.HemisphereLight(0x364060, 0x120f0d, 0.22));
}

// ---------------------------------------------------------------------------
// Post-processing: subtle shallow DoF (desktop), photographic bloom, vignette, film grain
// ---------------------------------------------------------------------------
const pipeline = new THREE.RenderPipeline(renderer);
const scenePass = pass(scene, camera, { samples: isMobile ? 1 : 2 });
const sceneColor = scenePass.getTextureNode('output');

let gradedBase = sceneColor;
if (!isMobile && q.get('dof') !== '0') {
  // Subtle f/1.8 shallow focus falloff across the oblique pane & near windowsill:
  // Keeps the center frost razor-sharp while gently softening the near sill bullnose & far edge!
  gradedBase = dof(sceneColor, scenePass.getViewZNode(), uFocusDist, float(0.32), float(1.75));
}

// Subtle optical halation strictly for genuinely clipped HDR cores (never hazes dark night sky!)
const glow = bloom(gradedBase, 0.16, 0.36, 1.48);
{
  pipeline.outputColorTransform = false;
  const p = screenUV.sub(0.5).mul(vec2(uAspect, 1));
  const vig = smoothstep(1.22, 0.28, length(p)).mul(0.42).add(0.58);
  const out = renderOutput(vec4(gradedBase.rgb.add(glow.rgb).mul(vig), 1.0)).rgb;
  // Triangular-PDF dither + subtle organic photographic sensor grain (zero 8-bit dark banding!)
  // In loop mode, frame counter wraps cleanly at 24 * LOOP_T frames so t=0 and t=T match!
  const px = floor(screenCoordinate.xy);
  const grainCycle = LOOP_T > 0 ? float(Math.max(1, Math.round(24.0 * LOOP_T))) : float(97.0);
  const seedA = px.x.add(px.y.mul(4099.0)).add(floor(uTime.mul(24.0)).mod(grainCycle).mul(7919.0));
  const n1 = hash(seedA);
  const n2 = hash(seedA.add(1301.0));
  const triNoise = n1.add(n2).sub(1.0); // [-1, 1] triangular PDF
  const luma = dot(out, vec3(0.2126, 0.7152, 0.0722));
  const grain = triNoise.mul(0.015).mul(smoothstep(0.0, 0.35, luma).mul(0.45).add(0.55));
  const dither = triNoise.mul(1.0 / 255.0);
  pipeline.outputNode = vec4(out.add(grain).add(dither), 1.0);
}

// ---------------------------------------------------------------------------
// Procedural soundscape (Web Audio, capture-phase unlock, M mute, ?sfx=0)
// ---------------------------------------------------------------------------
const soundBtn = document.querySelector('[data-testid="sound-toggle"]');
let audioCtx = null;
let sfx = null;
let sfxMuted = SFX_DISABLED;
let lastSfxBreath = 0;
let lastSfxBreathPan = 0;
let lastSfxFingerSpeed = 0;
let lastSfxFingerPressure = 0;
let lastSfxFingerPan = 0;
let lastSfxFingerX = 0.34;
let lastSfxFingerY = 0.5;
let lastSfxFrostRate = 0;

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
    sfx = createSfx(audioCtx, { seed: 2026, ambience: true, loopMode: LOOP_T > 0 });
    sfx.setMuted(sfxMuted);
  }
  return sfx;
}
function syncVoicesImmediate() {
  if (!sfx || !audioCtx || audioCtx.state !== 'running') return;
  sfx.setBreath(lastSfxBreath, { pan: lastSfxBreathPan });
  sfx.setFinger(lastSfxFingerSpeed, lastSfxFingerPressure, {
    pan: lastSfxFingerPan,
    x: lastSfxFingerX,
    y: lastSfxFingerY,
  });
  sfx.setFrostGrowth(lastSfxFrostRate);
}
function unlockAudio() {
  if (SFX_DISABLED) return;
  ensureAudio();
  if (!audioCtx) return;
  const onRunning = () => {
    window.removeEventListener('pointerdown', unlockAudio, { capture: true });
    window.removeEventListener('keydown', unlockAudio, { capture: true });
    syncVoicesImmediate();
  };
  if (audioCtx.state === 'running') {
    onRunning();
  } else {
    audioCtx.resume().then(onRunning).catch(() => {});
  }
}
function toggleMute() {
  if (SFX_DISABLED) return;
  sfxMuted = !sfxMuted;
  if (!sfxMuted) {
    ensureAudio();
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().then(syncVoicesImmediate).catch(() => {});
    }
  }
  if (sfx) sfx.setMuted(sfxMuted);
  syncSoundUI();
}

syncSoundUI();
if (!SFX_DISABLED) {
  ensureAudio();
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().then(syncVoicesImmediate).catch(() => {});
  }
  window.addEventListener('pointerdown', unlockAudio, { capture: true });
  window.addEventListener('keydown', unlockAudio, { capture: true });
}
soundBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleMute();
});
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'm' || e.key === 'M') {
    toggleMute();
  }
});

// ---------------------------------------------------------------------------
// Input: hold = breathe, drag = draw (raycast onto pane plane z = 0 under oblique perspective)
// ---------------------------------------------------------------------------
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const hit = new THREE.Vector3();
const panePlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

function paneUV(cx, cy) {
  ndc.set((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  if (!ray.ray.intersectPlane(panePlane, hit)) return null;
  return new THREE.Vector2((hit.x - layout.rx0) / regionW, (hit.y - layout.ry0) / regionH);
}

/** Compute the visible main-pane UV safe box (works cleanly for both 16:9 and 9:16 portrait!). */
function computeLoopSafeBox() {
  camera.position.copy(rig.pos);
  camera.lookAt(rig.target);
  camera.updateMatrixWorld(true);
  const barU0 = (layout.xB - layout.barHalf - layout.rx0) / regionW;
  const aspect = innerWidth / innerHeight;
  if (aspect >= 1.15) {
    return { ...DEFAULT_SAFE_BOX, paneAspect: regionW / regionH };
  }
  // Portrait / narrow viewports: raycast screen safe margins onto the glass plane,
  // shifted right and up clear of the foreground mug steam plume
  const tl = paneUV(innerWidth * 0.18, innerHeight * 0.16);
  const tr = paneUV(innerWidth * 0.94, innerHeight * 0.16);
  const bl = paneUV(innerWidth * 0.18, innerHeight * 0.56);
  const br = paneUV(innerWidth * 0.94, innerHeight * 0.56);
  const pts = [tl, tr, bl, br].filter(Boolean);
  if (pts.length < 4) return { ...DEFAULT_SAFE_BOX, paneAspect: regionW / regionH };
  const u0 = THREE.MathUtils.clamp(Math.max(pts[0].x, pts[2].x), 0.125, barU0 - 0.18);
  const u1 = THREE.MathUtils.clamp(Math.min(pts[1].x, pts[3].x), u0 + 0.18, barU0 - 0.022);
  const v0 = THREE.MathUtils.clamp(Math.max(pts[2].y, pts[3].y), 0.34, 0.58);
  const v1 = THREE.MathUtils.clamp(Math.min(pts[0].y, pts[1].y), v0 + 0.24, 0.86);
  return { u0, u1, v0, v1, paneAspect: regionW / regionH };
}

let loopSafeBox = computeLoopSafeBox();

function getLoopWipeR() {
  if (LOOP_TEXT === 'heart' || LOOP_TEXT === 'tree') return 0.0175;
  if (LOOP_LAYOUT === 'one') return 0.0080;
  return innerWidth < innerHeight ? 0.0080 : 0.0094;
}

const input = {
  down: false, mode: 'none', t0: 0, x0: 0, y0: 0,
  last: null, cur: null, breath: 0,
  pointer: new THREE.Vector2(0, 0),
  gyro: new THREE.Vector2(0, 0),
};
const canvas = renderer.domElement;

if (!LOOP_T) {
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    document.body.classList.add('touched');
    input.down = true;
    input.mode = 'press';
    input.t0 = performance.now();
    input.x0 = e.clientX;
    input.y0 = e.clientY;
    input.cur = input.last = paneUV(e.clientX, e.clientY);
  });

  addEventListener('pointermove', (e) => {
    input.pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    if (!input.down) return;
    input.cur = paneUV(e.clientX, e.clientY);
    if (input.mode === 'press' && Math.hypot(e.clientX - input.x0, e.clientY - input.y0) > 7) {
      input.mode = 'draw';
    }
  });

  const up = () => { input.down = false; input.mode = 'none'; input.last = null; };
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);

  if (isMobile && typeof DeviceOrientationEvent !== 'undefined') {
    addEventListener('deviceorientation', (e) => {
      if (e.gamma == null || e.beta == null) return;
      input.gyro.set(
        THREE.MathUtils.clamp(e.gamma / 30, -1, 1),
        THREE.MathUtils.clamp((e.beta - 45) / 30, -1, 1),
      );
    }, { passive: true });
  }
}

// ---------------------------------------------------------------------------
// Resize
// ---------------------------------------------------------------------------
addEventListener('resize', () => {
  const aspect = innerWidth / innerHeight;
  rig = getCameraRig(aspect);
  camera.fov = rig.fov;
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
  uFocusDist.value = rig.focusDist;
  uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(rig.fov * 0.5));
  renderer.setSize(innerWidth, innerHeight);
  uAspect.value = aspect;
  uCoc.value = cocForAspect(aspect);
  resizeTargets();
  loopSafeBox = computeLoopSafeBox();
  if (LOOP_T > 0) {
    const r = getLoopWipeR();
    frost.u.wipeR.value = r;
    drops.setWipeRadius(r * regionH);
  }
});

// ---------------------------------------------------------------------------
// Pre-roll: sweeping fern frost grows from the cold sash edges before frame 0
// ---------------------------------------------------------------------------
const tPre0 = performance.now();
const defaultPre = FULL ? (isMobile ? 1500 : 2040) : (isMobile ? 2000 : 2800);
const PRE = +(q.get('pre') ?? defaultPre);
for (let k = 0; k < PRE; k += 60) {
  frost.step(Math.min(60, PRE - k));
  frost.env(0.54, k * 0.002);
  if (k % 600 === 0) await new Promise((r) => setTimeout(r, 0));
}
frost.u.cool.value = 0.44;
frost.u.tau.value = 1.32e-4;
frost.u.teqDry.value = +(q.get('teqLive') ?? 0.85);
frost.u.thickRate.value = +(q.get('thick') ?? 0.010);
frost.u.dryGate.value = +(q.get('gate') ?? 0.0); // live: frost regrows only where wet or fogged
if (LOOP_T > 0) {
  const r = getLoopWipeR();
  frost.u.wipeR.value = r;
  frost.u.breathR.value = 0.088;
  drops.setWipeRadius(r * regionH);
  frost.snapshot0();
} else {
  drops.setWipeRadius(frost.u.wipeR.value * regionH);
}
frost.output();
app.dataset.preMs = String(Math.round(performance.now() - tPre0));

// ---------------------------------------------------------------------------
// Shared street render helper
// ---------------------------------------------------------------------------
const ITERS_PER_S = +(q.get('ips') ?? (isMobile ? 380 : 660));
const camOff = new THREE.Vector2();
const curTarget = new THREE.Vector3();
const lastStreetCam = new THREE.Vector3(1e9, 1e9, 1e9);
let lastStreetT = -1e9;
const streetInterval = isMobile ? 1 / 20 : 1 / 36;

function renderStreet(simT, force = false) {
  const camMoved = camera.position.distanceToSquared(lastStreetCam) > 2.5e-7;
  if (force || streetForceRender || camMoved || Math.abs(simT - lastStreetT) >= streetInterval) {
    streetForceRender = false;
    lastStreetCam.copy(camera.position);
    lastStreetT = simT;
    street.update(simT);
    renderer.setRenderTarget(baseRT);
    renderer.render(street.base, camera);
    renderer.setRenderTarget(preBlurRT);
    preBlurQuad.render(renderer);
    renderer.setRenderTarget(blurRT);
    blurQuad.render(renderer);
    renderer.setRenderTarget(streetRT);
    renderer.render(comp, camera);
    renderer.setRenderTarget(diffRT);
    diffQuad.render(renderer);
    renderer.setRenderTarget(wideDiffRT);
    wideDiffQuad.render(renderer);
    renderer.setRenderTarget(null);
  }
}

const panePan = (uVal) => THREE.MathUtils.clamp((uVal - 0.34) * 1.15, -0.75, 0.75);

function pushSfxFrame({ breath, breathX, fingerSpeed, fingerPressure, fingerX, fingerY = 0.5, frostRate, released, dt }) {
  lastSfxBreath = breath;
  lastSfxBreathPan = panePan(breathX);
  lastSfxFingerSpeed = fingerSpeed;
  lastSfxFingerPressure = fingerPressure;
  lastSfxFingerPan = panePan(fingerX);
  lastSfxFingerX = fingerX;
  lastSfxFingerY = fingerY;
  lastSfxFrostRate = frostRate;

  if (!sfx || !audioCtx || audioCtx.state !== 'running') return;
  sfx.setBreath(lastSfxBreath, { pan: lastSfxBreathPan });
  sfx.setFinger(lastSfxFingerSpeed, lastSfxFingerPressure, {
    pan: lastSfxFingerPan,
    x: lastSfxFingerX,
    y: lastSfxFingerY,
  });
  sfx.setFrostGrowth(lastSfxFrostRate);
  if (released && released.length > 0) {
    for (let i = 0; i < released.length; i++) {
      const r = released[i];
      sfx.drip(r.size, { pan: panePan(r.x) });
    }
  }
  sfx.step(dt);
}

// ---------------------------------------------------------------------------
// Frame loop: either deterministic ?loop=T recording mode or live interactive
// ---------------------------------------------------------------------------
if (LOOP_T > 0) {
  // No fade-in transition in loop mode so frame 0 opens instantaneously at full opacity
  for (const el of document.querySelectorAll('.brand, .title')) el.style.transition = 'none';

  const LOOP_STEP = 1 / 60;
  const BLEND_DUR = Math.min(1.65, LOOP_T * 0.14);
  const BLEND_END = LOOP_T - 0.10;
  const BLEND_START = BLEND_END - BLEND_DUR;

  let loopSimT = 0;
  let loopIterAcc = 0;
  let loopPaused = true;
  let loopLastNow = null;
  let loopAcc = 0;
  let prevFingerDown = false;
  let prevStrokeIdx = -1;
  const prevFingerUV = new THREE.Vector2();
  const curFingerUV = new THREE.Vector2();
  let loopBellFired = false;
  let loopSleighFired = false;
  let loopBreathSmooth = 0;

  function resetLoopPeriod() {
    frost.restore0();
    drops.reset(DROP_SEED);
    loopSimT = 0;
    loopIterAcc = 0;
    prevFingerDown = false;
    prevStrokeIdx = -1;
    loopBellFired = false;
    loopSleighFired = false;
    loopBreathSmooth = 0;
    if (sfx) sfx.resetLoopState();
  }

  function stepLoopTick(dt, audible) {
    const nextT = Math.min(LOOP_T, loopSimT + dt);
    const evalT = nextT >= LOOP_T - 1e-6 ? LOOP_T - 1e-5 : nextT;
    const state = loopInput(evalT, {
      T: LOOP_T,
      text: LOOP_TEXT,
      layout: LOOP_LAYOUT,
      box: loopSafeBox,
    });

    const fu = frost.u;
    const bTarget = state.breath.active ? state.breath.level : 0;
    loopBreathSmooth += (bTarget - loopBreathSmooth) * (1 - Math.exp(-dt * 12));
    fu.breathPos.value.set(state.breath.x, state.breath.y);
    fu.breathAmt.value = loopBreathSmooth * 0.78;

    let wipeOn = false;
    if (state.finger.down) {
      curFingerUV.set(state.finger.x, state.finger.y);
      if (prevFingerDown && prevStrokeIdx === state.strokeIndex) {
        fu.wipeA.value.copy(prevFingerUV);
        fu.wipeB.value.copy(curFingerUV);
      } else {
        fu.wipeA.value.copy(curFingerUV);
        fu.wipeB.value.copy(curFingerUV);
      }
      fu.wipeOn.value = 1;
      wipeOn = true;
      prevFingerUV.copy(curFingerUV);
      prevFingerDown = true;
      prevStrokeIdx = state.strokeIndex;
    } else {
      fu.wipeOn.value = 0;
      prevFingerDown = false;
      prevStrokeIdx = -1;
    }

    fu.loopRegrow.value = state.regrowRate;

    const dropRes = drops.update({
      dt,
      breathActive: state.breath.active,
      breathPos: fu.breathPos.value,
      breathAmt: fu.breathAmt.value,
      wipeOn,
      wipeA: fu.wipeA.value,
      wipeB: fu.wipeB.value,
    });
    frost.setDropTrails(dropRes.trailSegs, dropRes.trailMetas, dropRes.trailCount);

    frost.env(dt, nextT);
    loopIterAcc += ITERS_PER_S * dt;
    const n = Math.floor(loopIterAcc);
    loopIterAcc -= n;
    frost.step(n);

    // Final ~1.6 s seamless convergence toward frost0 (invisible where frost already regrew)
    if (nextT >= BLEND_START) {
      const uFrac = THREE.MathUtils.clamp((nextT - BLEND_START) / Math.max(BLEND_DUR, 1e-4), 0, 1);
      const dropFade = THREE.MathUtils.smoothstep(uFrac, 0.0, 0.85);
      drops.setGlobalFade(1.0 - dropFade);
      if (nextT >= BLEND_END) {
        frost.blendTo0(1.0);
        drops.setGlobalFade(0);
      } else {
        const k = 1 - Math.exp(-dt * (1.2 + 7.5 * uFrac * uFrac));
        frost.blendTo0(k);
      }
    } else {
      drops.setGlobalFade(1.0);
    }

    if (audible) {
      pushSfxFrame({
        breath: bTarget,
        breathX: state.breath.x,
        fingerSpeed: state.finger.down ? state.finger.speed : 0,
        fingerPressure: state.finger.down ? 0.9 : 0,
        fingerX: state.finger.x,
        fingerY: state.finger.y,
        frostRate: state.regrowRate,
        released: dropRes.released,
        dt,
      });
      if (sfx && audioCtx && audioCtx.state === 'running') {
        if (!loopBellFired && nextT >= LOOP_T * 0.14) {
          loopBellFired = true;
          sfx.triggerDistantBell({ level: 0.14, seed: 7001 });
        }
        if (!loopSleighFired && nextT >= LOOP_T * 0.72) {
          loopSleighFired = true;
          sfx.triggerDistantSleigh({ level: 0.13, seed: 7002 });
        }
      }
    }

    loopSimT = nextT;
  }

  function applyLoopVisuals(tVis, forceStreet = false) {
    uTime.value = tVis;
    const wCam = (Math.PI * 2) / LOOP_T;
    const breathX = Math.sin(tVis * wCam) * 0.0022;
    const breathY = Math.sin(tVis * wCam + 1.0) * 0.0016;
    camOff.set(0, 0);
    camera.position.set(rig.pos.x + breathX, rig.pos.y + breathY, rig.pos.z);
    curTarget.copy(rig.target);
    camera.lookAt(curTarget);
    camera.updateMatrixWorld();
    uCam.value.set(0, 0);

    cup.update(tVis, LOOP_STEP);
    frost.output();
    renderStreet(tVis, forceStreet);
  }

  async function seekLoop(targetT) {
    const raw = Number.isFinite(targetT) ? targetT : 0;
    // Allow exact t = LOOP_T to simulate the full period honestly without modulo-cheating to 0!
    const tGoal = Math.abs(raw - LOOP_T) < 1e-6
      ? LOOP_T
      : ((raw % LOOP_T) + LOOP_T) % LOOP_T;

    if (tGoal <= 1e-6) {
      resetLoopPeriod();
    } else {
      if (tGoal < loopSimT - 1e-6) resetLoopPeriod();
      while (loopSimT + LOOP_STEP <= tGoal + 1e-6) {
        stepLoopTick(LOOP_STEP, false);
      }
      const rem = tGoal - loopSimT;
      if (rem > 1e-5) {
        stepLoopTick(rem, false);
      }
    }
    applyLoopVisuals(tGoal, true);
    pipeline.render();
    await renderer.backend.device?.queue.onSubmittedWorkDone();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }

  window.__loop = {
    T: LOOP_T,
    get t() { return loopSimT; },
    seek: seekLoop,
    pause() { loopPaused = true; },
    resume() { loopPaused = false; loopLastNow = null; loopAcc = 0; },
  };

  resetLoopPeriod();
  applyLoopVisuals(0, true);
  pipeline.render();

  renderer.setAnimationLoop((now) => {
    if (!loopPaused) {
      if (loopLastNow !== null) {
        loopAcc += Math.min((now - loopLastNow) / 1000, 0.12);
      }
      loopLastNow = now;
      let steps = 0;
      while (loopAcc >= LOOP_STEP && steps < 4) {
        if (loopSimT >= LOOP_T - 1e-5) {
          resetLoopPeriod();
        }
        stepLoopTick(LOOP_STEP, true);
        loopAcc -= LOOP_STEP;
        steps++;
      }
      if (steps === 4) loopAcc = 0;
    }
    applyLoopVisuals(loopSimT, false);
    pipeline.render();
  });

  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))));
  resetLoopPeriod();
  applyLoopVisuals(0, true);
  pipeline.render();
  document.body.classList.add('ready');
  app.dataset.ready = 'true';
  window.__loop.resume();
} else {
  let lastNow = performance.now();
  let t = 0, iterAcc = 0;
  let smoothFingerSpeed = 0;
  let smoothRegrowRate = 0;

  function frameStep() {
    const now = performance.now();
    const dt = Math.min((now - lastNow) / 1000, 1 / 20);
    lastNow = now;
    t += dt;
    uTime.value = t;

    // Input -> frost uniforms
    const fu = frost.u;
    const held = input.down && input.mode === 'press' && now - input.t0 > 160;
    input.breath += ((held ? 1 : 0) - input.breath) * (1 - Math.exp(-dt * (held ? 5 : 3)));
    if (held && input.cur) fu.breathPos.value.lerp(input.cur, 1 - Math.exp(-dt * 8));
    fu.breathAmt.value = input.breath * 1.20;

    let rawSpeed = 0;
    let fingerX = 0.34;
    let fingerY = 0.50;
    if (input.mode === 'draw' && input.cur && input.last) {
      fu.wipeA.value.copy(input.last);
      fu.wipeB.value.copy(input.cur);
      fu.wipeOn.value = 1;
      const du = (input.cur.x - input.last.x) * (regionW / regionH);
      const dv = input.cur.y - input.last.y;
      rawSpeed = Math.hypot(du, dv) / Math.max(dt, 1 / 240);
      fingerX = input.cur.x;
      fingerY = input.cur.y;
      input.last = input.cur;
    } else {
      fu.wipeOn.value = 0;
    }
    smoothFingerSpeed += (rawSpeed - smoothFingerSpeed) * (1 - Math.exp(-dt * 18));

    // Deterministic water droplets: nucleate/grow along stroke edges & breath zones, run down & carve trails
    const dropRes = drops.update({
      dt,
      breathActive: held,
      breathPos: fu.breathPos.value,
      breathAmt: fu.breathAmt.value,
      wipeOn: fu.wipeOn.value > 0.5,
      wipeA: fu.wipeA.value,
      wipeB: fu.wipeB.value,
    });
    frost.setDropTrails(dropRes.trailSegs, dropRes.trailMetas, dropRes.trailCount);

    frost.env(dt, t);
    iterAcc += ITERS_PER_S * dt;
    const n = Math.floor(iterAcc);
    iterAcc -= n;
    frost.step(n);
    frost.output();

    // Actual frost regrowth activity: rises gently once cooling begins after breath/drawing
    const coolingRegrow = (!held && input.mode !== 'draw') ? frost.getActivity() * 0.55 : 0;
    smoothRegrowRate += (coolingRegrow - smoothRegrowRate) * (1 - Math.exp(-dt * 2.5));

    pushSfxFrame({
      breath: input.breath,
      breathX: fu.breathPos.value.x,
      fingerSpeed: input.mode === 'draw' ? smoothFingerSpeed : 0,
      fingerPressure: input.mode === 'draw' ? 0.9 : 0,
      fingerX,
      fingerY,
      frostRate: smoothRegrowRate,
      released: dropRes.released,
      dt,
    });

    // Believable 3D parallax (pointer + gyro) + subtle handheld breathing around oblique viewpoint
    const pxIn = isMobile ? input.gyro.x : input.pointer.x;
    const pyIn = isMobile ? input.gyro.y : input.pointer.y;
    const parallaxGoal = new THREE.Vector2(pxIn * 0.048, pyIn * 0.026);
    camOff.lerp(parallaxGoal, 1 - Math.exp(-dt * 2.6));

    const breathX = Math.sin(t * 0.37) * 0.0022;
    const breathY = Math.sin(t * 0.29 + 1.0) * 0.0016;
    camera.position.set(
      rig.pos.x + camOff.x + breathX,
      rig.pos.y + camOff.y + breathY,
      rig.pos.z - camOff.x * 0.14,
    );
    curTarget.set(
      rig.target.x + camOff.x * 0.12,
      rig.target.y + camOff.y * 0.12,
      rig.target.z,
    );
    camera.lookAt(curTarget);
    uCam.value.copy(camOff);

    cup.update(t, dt);
    renderStreet(t, false);
    pipeline.render();
  }

  renderer.setAnimationLoop(frameStep);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  document.body.classList.add('ready');
  app.dataset.ready = 'true';
}

if (import.meta.env.DEV) {
  window.__fw = { renderer, camera, frost, drops, cup, layout, input, street, get sfx() { return sfx; }, THREE };
}
