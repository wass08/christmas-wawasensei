import * as THREE from 'three/webgpu';
import {
  pass, uniform, screenUV, uv, vec2, vec3, vec4, float, smoothstep, length, hash, floor, dot, mix, renderOutput, screenCoordinate, texture, positionGeometry, Fn,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { createFrost } from './frost.js';
import { createStreet } from './street.js';
import { createBokeh, snowLights, discBlur } from './bokeh.js';
import { createGlassMaterial } from './glass.js';
import { createFrame } from './frame.js';

const q = new URLSearchParams(location.search);
const app = document.getElementById('app');
const isMobile = matchMedia('(pointer: coarse)').matches || Math.min(innerWidth, innerHeight) < 600;

// ---------------------------------------------------------------------------
// Renderer / camera
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGPURenderer({ antialias: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, isMobile ? 2 : 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.domElement.dataset.testid = 'scene-canvas';
app.appendChild(renderer.domElement);
await renderer.init();
app.dataset.backend = renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';

const CAM_Z = 0.62, FOV = 38;
const camera = new THREE.PerspectiveCamera(FOV, innerWidth / innerHeight, 0.02, 200);
camera.position.set(0, 0, CAM_Z);

// ---------------------------------------------------------------------------
// Layout: what part of the pane is visible, where the frame sits, the frost grid region
// ---------------------------------------------------------------------------
function computeLayout(aspect) {
  const halfH = CAM_Z * Math.tan(THREE.MathUtils.degToRad(FOV / 2));
  const halfW = halfH * aspect;
  const portrait = aspect < 1;
  const xS = -halfW + 2 * halfW * (portrait ? 0.15 : 0.11);       // stile inner edge
  const yR = -halfH + 2 * halfH * (portrait ? 0.12 : 0.17);       // rail inner edge
  const barHalf = 0.016;
  const xB = portrait ? null : -halfW + 2 * halfW * 0.86;         // glazing bar centre (landscape)
  const m = 0.035;                                                // parallax margin
  const rx0 = xS, ry0 = yR, rx1 = halfW + m, ry1 = halfH + m;
  return { halfW, halfH, xS, yR, xB, barHalf, rx0, ry0, rx1, ry1 };
}
let layout = computeLayout(innerWidth / innerHeight);

// frost grid: ~constant cell size on the glass; capped on phones
const regionW = layout.rx1 - layout.rx0, regionH = layout.ry1 - layout.ry0;
const maxSide = isMobile ? 640 : 1024;
const cellsPerM = maxSide / Math.max(regionW, regionH);
const GW = Math.round(regionW * cellsPerM), GH = Math.round(regionH * cellsPerM);
const frost = createFrost(renderer, {
  W: GW, H: GH, seed: +(q.get('seed') ?? 3),
  params: { K: 2.6, delta: 0.05, noise: 0.12, epsBar: 0.009, teqDry: 1.3, teqFog: 1.35, teqWater: 1.2, interiorSeeds: 0.03,
    barU0: layout.xB != null ? (layout.xB - layout.barHalf - layout.rx0) / regionW : 2,
    barU1: layout.xB != null ? (layout.xB + layout.barHalf - layout.rx0) / regionW : 2 },
});
frost.init();

// ---------------------------------------------------------------------------
// Street: base scene -> quarter-res disc blur -> half-res composite with bokeh sprites
// ---------------------------------------------------------------------------
const street = createStreet();
const rtOpts = { type: THREE.HalfFloatType, depthBuffer: true };
const W0 = () => Math.max(2, Math.round(innerWidth * renderer.getPixelRatio()));
const H0 = () => Math.max(2, Math.round(innerHeight * renderer.getPixelRatio()));
const baseRT = new THREE.RenderTarget(1, 1, rtOpts);
const blurRT = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
const streetRT = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
const diffRT = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
const uCoc = uniform(0.042), uAspect = uniform(innerWidth / innerHeight);
const blurQuad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial());
blurQuad.material.colorNode = discBlur(baseRT.texture, vec2(uCoc.div(uAspect), uCoc), isMobile ? 40 : 72);
const diffQuad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial());
diffQuad.material.colorNode = discBlur(streetRT.texture, vec2(uCoc.mul(1.6).div(uAspect), uCoc.mul(1.6)), 40);

const comp = new THREE.Scene();
{
  const bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false }));
  bg.material.vertexNode = vec4(positionGeometry.xy, 0, 1);
  bg.material.colorNode = texture(blurRT.texture, uv());
  bg.frustumCulled = false; bg.renderOrder = -1;
  comp.add(bg);
  const bu = { coc: uCoc, aspect: uAspect, gain: uniform(+(q.get('bk') ?? 0.4)) };
  comp.add(createBokeh(street.lights, bu));
  comp.add(createBokeh(snowLights(isMobile ? 160 : 280), { ...bu, gain: uniform(0.6) }, { snow: true }));
}

function resizeTargets() {
  const w = W0(), h = H0();
  baseRT.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
  blurRT.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
  streetRT.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
  diffRT.setSize(Math.ceil(w / 8), Math.ceil(h / 8));
}
resizeTargets();

// ---------------------------------------------------------------------------
// Main scene: the pane + frame + room light
// ---------------------------------------------------------------------------
const scene = new THREE.Scene();
const uRoom = uniform(1.0), uTime = uniform(0), uCam = uniform(new THREE.Vector2());
const glassMat = createGlassMaterial({ frost, streetTex: streetRT.texture, diffuseTex: diffRT.texture, u: { room: uRoom, time: uTime, cam: uCam, aspect: uAspect, view: uniform(q.get('view') === 'street' ? 1 : 0) } });
const pane = new THREE.Mesh(new THREE.PlaneGeometry(regionW, regionH), glassMat);
pane.position.set((layout.rx0 + layout.rx1) / 2, (layout.ry0 + layout.ry1) / 2, 0);
scene.add(pane);
const frame = await createFrame({ layout });
scene.add(frame);
{
  const lamp = new THREE.PointLight(0xffd2a0, 1.4, 0, 2);   // table lamp behind you, upper right
  lamp.position.set(0.55, 0.45, 1.1);
  scene.add(lamp);
  const fromOutside = new THREE.DirectionalLight(0x9fb2d8, 0.25); // cold night light through the glass
  fromOutside.position.set(0.3, 0.4, -1);
  scene.add(fromOutside);
  scene.add(new THREE.HemisphereLight(0x3a3040, 0x101018, 0.35));
}

// ---------------------------------------------------------------------------
// Post: bloom, vignette, grain
// ---------------------------------------------------------------------------
const pipeline = new THREE.RenderPipeline(renderer);
const scenePass = pass(scene, camera, { samples: 4 });
const sceneColor = scenePass.getTextureNode('output');
const glow = bloom(sceneColor, 0.5, 0.5, 0.75);
{
  pipeline.outputColorTransform = false;
  const p = screenUV.sub(0.5).mul(vec2(uAspect, 1));
  const vig = smoothstep(1.15, 0.3, length(p)).mul(0.45).add(0.55);
  const out = renderOutput(vec4(sceneColor.rgb.add(glow.rgb).mul(vig), 1.0)).rgb;
  const px = floor(screenCoordinate.xy);
  const n = hash(px.x.add(px.y.mul(4099.0)).add(floor(uTime.mul(24.0)).mod(97.0).mul(7919.0))).sub(0.5);
  const luma = dot(out, vec3(0.2126, 0.7152, 0.0722));
  pipeline.outputNode = vec4(out.add(n.mul(0.03).mul(smoothstep(0.0, 0.3, luma).mul(0.6).add(0.4))), 1.0);
}

// ---------------------------------------------------------------------------
// Input: hold = breathe, drag = draw with a finger
// ---------------------------------------------------------------------------
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hit = new THREE.Vector3();
const panePlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
function paneUV(cx, cy) {
  ndc.set((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  if (!ray.ray.intersectPlane(panePlane, hit)) return null;
  return new THREE.Vector2((hit.x - layout.rx0) / regionW, (hit.y - layout.ry0) / regionH);
}
const input = { down: false, mode: 'none', t0: 0, x0: 0, y0: 0, last: null, cur: null, breath: 0, pointer: new THREE.Vector2(0, 0) };
const canvas = renderer.domElement;
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  input.down = true; input.mode = 'press'; input.t0 = performance.now(); input.x0 = e.clientX; input.y0 = e.clientY;
  input.cur = input.last = paneUV(e.clientX, e.clientY);
});
addEventListener('pointermove', (e) => {
  input.pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  if (!input.down) return;
  input.cur = paneUV(e.clientX, e.clientY);
  if (input.mode === 'press' && Math.hypot(e.clientX - input.x0, e.clientY - input.y0) > 7) input.mode = 'draw';
});
const up = () => { input.down = false; input.mode = 'none'; input.last = null; };
addEventListener('pointerup', up); addEventListener('pointercancel', up);

// ---------------------------------------------------------------------------
// Resize
// ---------------------------------------------------------------------------
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); uAspect.value = camera.aspect;
  resizeTargets();
});

// ---------------------------------------------------------------------------
// Pre-roll: the glass starts fully frosted (the payoff is on frame 0)
// ---------------------------------------------------------------------------
const tPre0 = performance.now();
const PRE = +(q.get('pre') ?? 2000);
for (let k = 0; k < PRE; k += 20) { frost.step(Math.min(20, PRE - k)); frost.env(0.2, k * 0.002); if (k % 200 === 0) await new Promise((r) => setTimeout(r, 0)); }
frost.u.teqDry.value = +(q.get('teqLive') ?? 0.85);
frost.u.thickRate.value = +(q.get('thick') ?? 0.012);
frost.u.dryGate.value = +(q.get('gate') ?? 0.0);       // dry glass: frost creeps very slowly; wet/fogged glass regrows   // live: old ice barely thickens further   // live regrowth: slower than the night that frosted it
frost.output();
app.dataset.preMs = String(Math.round(performance.now() - tPre0));

// ---------------------------------------------------------------------------
// Frame loop
// ---------------------------------------------------------------------------
const ITERS_PER_S = +(q.get('ips') ?? (isMobile ? 420 : 900));
const clock = new THREE.Clock();
let t = 0, iterAcc = 0;
const camOff = new THREE.Vector2();
function frameStep() {
  const dt = Math.min(clock.getDelta(), 1 / 20);
  t += dt;
  uTime.value = t;
  // input -> frost uniforms
  const fu = frost.u;
  const held = input.down && input.mode === 'press' && performance.now() - input.t0 > 160;
  input.breath += ((held ? 1 : 0) - input.breath) * (1 - Math.exp(-dt * (held ? 5 : 3)));
  if (held && input.cur) fu.breathPos.value.lerp(input.cur, 1 - Math.exp(-dt * 8));
  fu.breathAmt.value = input.breath * 1.6;
  if (input.mode === 'draw' && input.cur && input.last) {
    fu.wipeA.value.copy(input.last); fu.wipeB.value.copy(input.cur); fu.wipeOn.value = 1;
    input.last = input.cur;
  } else fu.wipeOn.value = 0;
  frost.env(dt, t);
  iterAcc += ITERS_PER_S * dt;
  const n = Math.floor(iterAcc); iterAcc -= n;
  frost.step(n);
  frost.output();
  // camera: gentle parallax with the pointer + a slow handheld breathing
  camOff.lerp(new THREE.Vector2(input.pointer.x * 0.018, input.pointer.y * 0.01), 1 - Math.exp(-dt * 2.2));
  camera.position.set(camOff.x + Math.sin(t * 0.37) * 0.0025, camOff.y + Math.sin(t * 0.29 + 1) * 0.0018, CAM_Z);
  camera.lookAt(camOff.x * 0.4, camOff.y * 0.4, -6);
  uCam.value.copy(camOff);
  street.update(t);
  // street passes
  renderer.setRenderTarget(baseRT); renderer.render(street.base, camera);
  renderer.setRenderTarget(blurRT); blurQuad.render(renderer);
  renderer.setRenderTarget(streetRT); renderer.render(comp, camera);
  renderer.setRenderTarget(diffRT); diffQuad.render(renderer);
  renderer.setRenderTarget(null);
  pipeline.render();
}
renderer.setAnimationLoop(frameStep);
document.body.classList.add('ready');
app.dataset.ready = 'true';
if (import.meta.env.DEV) window.__fw = { renderer, camera, frost, layout, input, street, THREE };
