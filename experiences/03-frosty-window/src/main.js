import * as THREE from 'three/webgpu';
import {
  pass, uniform, screenUV, uv, vec2, vec3, vec4, float, smoothstep, length, hash, floor, dot,
  renderOutput, screenCoordinate, texture, positionGeometry,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { createFrost } from './frost.js';
import { createStreet } from './street.js';
import { createBokeh, snowLights, discBlur } from './bokeh.js';
import { createGlassMaterial } from './glass.js';
import { createFrame } from './frame.js';

const q = new URLSearchParams(location.search);
const app = document.getElementById('app');
const isMobile = matchMedia('(pointer: coarse)').matches || Math.min(innerWidth, innerHeight) < 600;

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGPURenderer({ antialias: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, isMobile ? 2 : 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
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
const maxSide = isMobile ? 640 : 1152;
const cellsPerM = maxSide / Math.max(regionW, regionH);
const GW = Math.round(regionW * cellsPerM);
const GH = Math.round(regionH * cellsPerM);

const frost = createFrost(renderer, {
  W: GW,
  H: GH,
  seed: +(q.get('seed') ?? 13),
  params: {
    K: 2.85,
    delta: 0.052,
    noise: 0.24,
    epsBar: 0.0068,
    grain: isMobile ? 60 : 96,
    teqDry: 1.38,
    teqFog: 1.44,
    teqWater: 1.12,
    teqGrad: 0.24,
    interiorSeeds: 0.0,
    barU0: (layout.xB - layout.barHalf - layout.rx0) / regionW,
    barU1: (layout.xB + layout.barHalf - layout.rx0) / regionW,
  },
});
frost.init();

// ---------------------------------------------------------------------------
// Street: base scene -> quarter-res disc blur -> half-res composite with f/1.8 bokeh sprites
// ---------------------------------------------------------------------------
const street = createStreet({ layout });
const rtOpts = { type: THREE.HalfFloatType, depthBuffer: true };
const W0 = () => Math.max(2, Math.round(innerWidth * renderer.getPixelRatio()));
const H0 = () => Math.max(2, Math.round(innerHeight * renderer.getPixelRatio()));
const baseRT = new THREE.RenderTarget(1, 1, rtOpts);
const blurRT = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
const streetRT = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
const diffRT = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });

const uCoc = uniform(0.045);
const uAspect = uniform(innerWidth / innerHeight);

const blurQuad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial());
blurQuad.material.colorNode = discBlur(baseRT.texture, vec2(uCoc.div(uAspect), uCoc), isMobile ? 36 : 64);

const diffQuad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial());
diffQuad.material.colorNode = discBlur(streetRT.texture, vec2(uCoc.mul(1.7).div(uAspect), uCoc.mul(1.7)), isMobile ? 28 : 44);

const comp = new THREE.Scene();
{
  const bg = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false }),
  );
  bg.material.vertexNode = vec4(positionGeometry.xy, 0, 1);
  bg.material.colorNode = texture(blurRT.texture, screenUV);
  bg.frustumCulled = false;
  bg.renderOrder = -1;
  comp.add(bg);

  const bu = { coc: uCoc, aspect: uAspect, gain: uniform(+(q.get('bk') ?? 0.58)) };
  comp.add(createBokeh(street.lights, bu));
  comp.add(createBokeh(snowLights(isMobile ? 150 : 280), { ...bu, gain: uniform(0.65) }, { snow: true }));
}

function resizeTargets() {
  const w = W0(), h = H0();
  baseRT.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
  blurRT.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
  // 0.75x bokeh composite on desktop -> silky smooth optical circles at high FPS; half-res on mobile.
  streetRT.setSize(isMobile ? Math.ceil(w / 2) : Math.ceil(w * 0.75), isMobile ? Math.ceil(h / 2) : Math.ceil(h * 0.75));
  diffRT.setSize(Math.ceil(w / 8), Math.ceil(h / 8));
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

const uRoom = uniform(1.0);
const uTime = uniform(0);
const uCam = uniform(new THREE.Vector2());
const glassMat = createGlassMaterial({
  frost,
  streetTex: streetRT.texture,
  diffuseTex: diffRT.texture,
  layout,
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

const frame = await createFrame({ layout });
scene.add(frame);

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
const uFocusDist = uniform(rig.focusDist);

let gradedBase = sceneColor;
if (!isMobile && q.get('dof') !== '0') {
  // Subtle f/1.8 shallow focus falloff across the oblique pane & near windowsill:
  // Keeps the center frost razor-sharp while gently softening the near sill bullnose & far edge!
  gradedBase = dof(sceneColor, scenePass.getViewZNode(), uFocusDist, float(0.32), float(1.75));
}

const glow = bloom(gradedBase, 0.38, 0.48, 0.88);
{
  pipeline.outputColorTransform = false;
  const p = screenUV.sub(0.5).mul(vec2(uAspect, 1));
  const vig = smoothstep(1.22, 0.28, length(p)).mul(0.42).add(0.58);
  const out = renderOutput(vec4(gradedBase.rgb.add(glow.rgb).mul(vig), 1.0)).rgb;
  // Subtle organic photographic sensor grain (stronger softly in darks, very fine)
  const px = floor(screenCoordinate.xy);
  const n = hash(px.x.add(px.y.mul(4099.0)).add(floor(uTime.mul(24.0)).mod(97.0).mul(7919.0))).sub(0.5);
  const luma = dot(out, vec3(0.2126, 0.7152, 0.0722));
  pipeline.outputNode = vec4(out.add(n.mul(0.022).mul(smoothstep(0.0, 0.35, luma).mul(0.45).add(0.55))), 1.0);
}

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

const input = {
  down: false, mode: 'none', t0: 0, x0: 0, y0: 0,
  last: null, cur: null, breath: 0,
  pointer: new THREE.Vector2(0, 0),
  gyro: new THREE.Vector2(0, 0),
};
const canvas = renderer.domElement;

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
  renderer.setSize(innerWidth, innerHeight);
  uAspect.value = aspect;
  resizeTargets();
});

// ---------------------------------------------------------------------------
// Pre-roll: sweeping fern frost grows from the cold sash edges before frame 0
// ---------------------------------------------------------------------------
const tPre0 = performance.now();
const PRE = +(q.get('pre') ?? (isMobile ? 2000 : 2800));
for (let k = 0; k < PRE; k += 20) {
  frost.step(Math.min(20, PRE - k));
  frost.env(0.18, k * 0.002);
  if (k % 200 === 0) await new Promise((r) => setTimeout(r, 0));
}
frost.u.teqDry.value = +(q.get('teqLive') ?? 0.85);
frost.u.thickRate.value = +(q.get('thick') ?? 0.010);
frost.u.dryGate.value = +(q.get('gate') ?? 0.0); // live: frost regrows only where wet or fogged
frost.output();
app.dataset.preMs = String(Math.round(performance.now() - tPre0));

// ---------------------------------------------------------------------------
// Frame loop
// ---------------------------------------------------------------------------
const ITERS_PER_S = +(q.get('ips') ?? (isMobile ? 380 : 660));
let lastNow = performance.now();
let t = 0, iterAcc = 0;
const camOff = new THREE.Vector2();
const curTarget = new THREE.Vector3();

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
  fu.breathAmt.value = input.breath * 1.65;
  if (input.mode === 'draw' && input.cur && input.last) {
    fu.wipeA.value.copy(input.last);
    fu.wipeB.value.copy(input.cur);
    fu.wipeOn.value = 1;
    input.last = input.cur;
  } else {
    fu.wipeOn.value = 0;
  }

  frost.env(dt, t);
  iterAcc += ITERS_PER_S * dt;
  const n = Math.floor(iterAcc);
  iterAcc -= n;
  frost.step(n);
  frost.output();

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
  // Look toward the glass pane anchor so foreground sill shifts forward & distant street shifts dramatically!
  curTarget.set(
    rig.target.x + camOff.x * 0.12,
    rig.target.y + camOff.y * 0.12,
    rig.target.z,
  );
  camera.lookAt(curTarget);
  uCam.value.copy(camOff);

  street.update(t);

  // Street passes (rendered with the same oblique 3D camera -> exact perspective & parallax!)
  renderer.setRenderTarget(baseRT);
  renderer.render(street.base, camera);
  renderer.setRenderTarget(blurRT);
  blurQuad.render(renderer);
  renderer.setRenderTarget(streetRT);
  renderer.render(comp, camera);
  renderer.setRenderTarget(diffRT);
  diffQuad.render(renderer);
  renderer.setRenderTarget(null);

  pipeline.render();
}

renderer.setAnimationLoop(frameStep);
document.body.classList.add('ready');
app.dataset.ready = 'true';
if (import.meta.env.DEV) window.__fw = { renderer, camera, frost, layout, input, street, THREE };
