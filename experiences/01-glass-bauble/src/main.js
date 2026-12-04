import * as THREE from 'three/webgpu';
import {
  pass, uniform, screenUV, vec2, vec3, vec4, float, mix, smoothstep, length, hash, floor, dot,
  positionLocal, positionWorld, normalWorld, cameraPosition, time, uv, fract, sin, instanceIndex, step, max, pow, abs,
  mx_noise_float, normalize
} from 'three/tsl';
import { normalView, positionView, atan, cos, renderOutput, screenCoordinate } from 'three/tsl';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildInterior } from './interior.js';
import { BaubleRig, G } from './physics.js';
import { createGpuSnow } from './gpuSnow.js';
import { satinMaterial, buildBow, createStrip, setStrip, RIBBON_W } from './ribbon.js';
import { LOOP, STEPS, STEP, rad, PULL, PULL_IN, PULL_HOLD, PULL_TARGET } from './loop.js';
import { wrapStep } from './loopMath.js';
import { createSfx } from './sfx.js';

// --- Sound (procedural Web Audio). ?sfx=0 disables; M toggles mute. Browsers only allow
// audio after a user gesture: the first click/key anywhere on the page unlocks it.
const SFX_ON = new URLSearchParams(location.search).get('sfx') !== '0';
const audio = SFX_ON && typeof AudioContext !== 'undefined' ? new AudioContext({ latencyHint: 'interactive' }) : null;
const sfx = audio ? createSfx(audio) : null;
let muted = false;
let audible = !LOOP;     // ?loop: only real-time steps make sound (never pre-roll / seek / tests)
if (audio) {
  const unlock = () => { if (audio.state !== 'running') audio.resume(); };
  addEventListener('pointerdown', unlock, { capture: true });
  addEventListener('keydown', (e) => {
    unlock();
    if (e.key === 'm' || e.key === 'M') { muted = !muted; sfx.volume = muted ? 0 : 0.9; document.body.dataset.muted = String(muted); }
  }, { capture: true });
}
const sfxLog = [];
function playSfx(name, fn, scriptedEvent = false) {
  if (!sfx || (scriptedEvent && !audible)) return;
  sfxLog.push({ name, t: +performance.now().toFixed(0), state: audio.state });
  if (sfxLog.length > 50) sfxLog.shift();
  if (audio.state === 'running') fn(sfx);
}
const PULL_FULL = 0.6;   // world-unit stretch that counts as a full-strength pull

// ---------------------------------------------------------------------------
// Renderer / scene / camera
// ---------------------------------------------------------------------------
const app = document.getElementById('app');
const renderer = new THREE.WebGPURenderer({ antialias: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.domElement.dataset.testid = 'scene-canvas';
app.appendChild(renderer.domElement);
await renderer.init();
app.dataset.backend = renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.05, 100);
const TARGET = new THREE.Vector3(0, 0.17, 0);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(TARGET);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.enablePan = false;
controls.minDistance = 2.6;
controls.maxDistance = 10;
controls.minPolarAngle = 0.55;
controls.maxPolarAngle = 2.2;
controls.rotateSpeed = 0.6;

let framed = false;
function frameCamera() {
  const aspect = window.innerWidth / window.innerHeight;
  const halfH = 1.55; // world units to keep visible vertically around target
  const vFov = THREE.MathUtils.degToRad(camera.fov);
  let dist = halfH / Math.tan(vFov / 2);
  if (aspect < 1) dist /= Math.max(aspect, 0.45) * 1.05;
  const dir = framed ? camera.position.clone().sub(controls.target) : new THREE.Vector3(0.18, 0.16, 1);
  framed = true;
  dir.normalize().multiplyScalar(dist);
  camera.position.copy(controls.target).add(dir);
}
frameCamera();

// ---------------------------------------------------------------------------
// Studio environment (HDR, prefiltered) — what the glass reflects
// ---------------------------------------------------------------------------
function hdrBasic(hex, intensity, side = THREE.FrontSide) {
  return new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(intensity), side });
}

function buildEnvScene() {
  const env = new THREE.Scene();
  // dark room with a faint warm floor bounce
  const roomGeo = new THREE.SphereGeometry(20, 64, 32);
  const cols = [];
  const lo = new THREE.Color(0.05, 0.006, 0.01), hi = new THREE.Color(0.006, 0.004, 0.006), c = new THREE.Color();
  for (let i = 0; i < roomGeo.attributes.position.count; i++) {
    const y = roomGeo.attributes.position.getY(i) / 20;
    c.copy(lo).lerp(hi, THREE.MathUtils.smoothstep(y, -0.6, 0.4));
    cols.push(c.r, c.g, c.b);
  }
  roomGeo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  const room = new THREE.Mesh(roomGeo, new THREE.MeshBasicMaterial({ side: THREE.BackSide, vertexColors: true }));
  env.add(room);

  const panel = (w, h, hex, I, pos, look = new THREE.Vector3()) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), hdrBasic(hex, I, THREE.DoubleSide));
    m.position.copy(pos); m.lookAt(look); env.add(m); return m;
  };
  // key softbox upper-left, rim strip right, cool kicker back, top hairline
  panel(6, 4, 0xfff1de, 30.0, new THREE.Vector3(-8, 7, 7));
  panel(1.2, 9, 0xffffff, 26.0, new THREE.Vector3(9, 1, 2));
  panel(0.7, 7, 0xcfe2ff, 14.0, new THREE.Vector3(-7, 0, -8));
  panel(10, 0.5, 0xffe3c4, 12.0, new THREE.Vector3(0, 10, -2));
  // warm window to camera-right-back for a long highlight
  panel(3, 5, 0xffb070, 8.0, new THREE.Vector3(6, 3, -9));

  // christmas glints: small red / gold / warm lamps scattered around the horizon
  const rng = mulberry32(7);
  const lampGeo = new THREE.SphereGeometry(0.22, 12, 8);
  const palette = [[0xff2a1a, 30], [0xffb340, 30], [0xfff0d0, 24], [0xff0a20, 26]];
  for (let i = 0; i < 70; i++) {
    const [hex, I] = palette[Math.floor(rng() * palette.length)];
    const lamp = new THREE.Mesh(lampGeo, hdrBasic(hex, I));
    const a = rng() * Math.PI * 2, y = (rng() - 0.35) * 8, r = 11 + rng() * 5;
    lamp.position.set(Math.cos(a) * r, y, Math.sin(a) * r);
    lamp.scale.setScalar(0.5 + rng() * 1.2);
    env.add(lamp);
  }
  return env;
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = buildEnvScene();
const envRT = pmrem.fromScene(envScene, 0.012);
scene.environment = envRT.texture;
scene.environmentIntensity = 0.16;
const ENV = envRT.texture;

// Background: deep burgundy-to-black radial falloff (lives in the refraction buffer too)
const uAspect = uniform(window.innerWidth / window.innerHeight);
{
  const p = screenUV.sub(vec2(0.5, 0.52)).mul(vec2(uAspect, 1));
  const r = length(p);
  const bg = mix(vec3(0.045, 0.006, 0.01), vec3(0.003, 0.001, 0.0015), smoothstep(0.0, 0.95, r));
  scene.backgroundNode = bg;
}

// ---------------------------------------------------------------------------
// The ornament
// ---------------------------------------------------------------------------
const ANCHOR_Y = 9.0;                      // ribbon anchor (far above, out of frame)
const ATTACH_Y = 1.2;                      // ribbon attachment on the ornament (wire loop)
const ornament = new THREE.Group();
scene.add(ornament);

const R = 1.0;          // glass outer radius
const RI = 0.95;        // usable interior radius

// --- Glass shell (front faces: refraction + dispersion + thin-film) ---------
const glassGeo = new THREE.SphereGeometry(R, 160, 120);
const glass = new THREE.MeshPhysicalNodeMaterial({
  color: 0xffffff,
  metalness: 0,
  roughness: 0.015,
  transmission: 1,
  thickness: 0.22,
  ior: 1.52,
  dispersion: 0.3,
  iridescence: 0.22,
  iridescenceIOR: 1.35,
  iridescenceThicknessRange: [180, 520],
  specularIntensity: 1,
  clearcoat: 0.35,
  clearcoatRoughness: 0.02,
  attenuationColor: new THREE.Color(1.0, 0.97, 0.95),
  attenuationDistance: 3.0,
  envMap: ENV,
  envMapIntensity: 1.0,
  side: THREE.FrontSide,
  depthWrite: false
});
// Art-directed Fresnel: keep the crisp studio reflections on the silhouette,
// but fade them out at normal incidence so the face of the ball stays clear.
const facing = dot(normalView, normalize(positionView.negate())).abs();
const edgeW = smoothstep(0.4, 0.95, facing.oneMinus());
const reflectW = mix(float(0.004), float(1.0), edgeW);
glass.specularIntensityNode = reflectW;
glass.clearcoatNode = edgeW.mul(0.35);
glass.iridescenceNode = edgeW.mul(edgeW).mul(0.22);   // thin-film only at grazing angles
// heavy blown glass: thin and tack-sharp in the centre, thick (strong lensing) toward the rim
glass.thicknessNode = mix(float(0.06), float(0.48), pow(facing.oneMinus(), 2.2));
const glassMesh = new THREE.Mesh(glassGeo, glass);
glassMesh.renderOrder = 1;
ornament.add(glassMesh);

// --- Inner surface reflections (back faces), additive over the refraction ---
const backGlass = new THREE.MeshPhysicalNodeMaterial({
  color: 0x000000,
  metalness: 0,
  roughness: 0.02,
  specularIntensity: 1,
  ior: 1.52,
  iridescence: 0.3,
  iridescenceIOR: 1.35,
  iridescenceThicknessRange: [200, 500],
  side: THREE.BackSide,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  envMap: ENV,
  envMapIntensity: 0.6
});
const backEdge = smoothstep(0.55, 0.97, facing.oneMinus());
backGlass.specularIntensityNode = mix(float(0.002), float(1.0), backEdge);
backGlass.iridescenceNode = backEdge.mul(backEdge).mul(0.3);
// warm reflection of the lit tree on the far inner wall: mirror the view ray on the inner
// normal and glow where it points back at the tree core (cheap analytic "light probe")
const uTreeCore = uniform(new THREE.Vector3(0, 0, 0));
{
  const P = positionWorld;
  const V = normalize(P.sub(cameraPosition));
  const N = normalize(P.sub(uTreeCore.add(vec3(0, 0.0, 0)))).negate();   // inward-facing wall normal
  const Rv = V.sub(N.mul(dot(V, N).mul(2.0)));
  const toTree = normalize(uTreeCore.sub(P));
  const hit = pow(dot(Rv, toTree).max(0.0), 6.0);
  const wall = smoothstep(0.15, 0.85, facing.oneMinus());                  // only off-centre, like a real reflection
  backGlass.emissiveNode = vec3(1.0, 0.55, 0.22).mul(hit).mul(wall).mul(0.05);
}
const backMesh = new THREE.Mesh(new THREE.SphereGeometry(R - 0.012, 128, 96), backGlass);
backMesh.renderOrder = 2;
ornament.add(backMesh);

// --- Gold crown cap -----------------------------------------------------------
// Smooth profile (rolled bottom bead, gently tapering collar with two soft bands, smooth
// shoulder + dome), rounded vertical scallops, circumferential brushing and crevice darkening.
const CAP_SCALLOPS = 24;
const gold = new THREE.MeshPhysicalNodeMaterial({
  color: new THREE.Color(1.0, 0.74, 0.34), metalness: 1, roughness: 0.22,
  anisotropy: 0.45,                         // lathe uv.x runs around -> circular brushing
  clearcoat: 0.35, clearcoatRoughness: 0.08, envMap: ENV, envMapIntensity: 0.3
});
{
  const ang = atan(positionLocal.z, positionLocal.x);
  const lobe = cos(ang.mul(CAP_SCALLOPS)).mul(0.5).add(0.5);          // 1 = scallop crest, 0 = valley
  const band = smoothstep(0.958, 0.975, positionLocal.y).mul(smoothstep(1.095, 1.075, positionLocal.y));
  const valleyAO = mix(float(1.0), mix(float(0.55), float(1.0), pow(lobe, 0.6)), band);
  const grain = mx_noise_float(vec3(ang.mul(3.0), positionLocal.y.mul(900.0), 0.0)).mul(0.5).add(0.5);
  gold.colorNode = vec3(1.0, 0.74, 0.34).mul(valleyAO).mul(mix(float(0.94), float(1.04), grain));
  gold.roughnessNode = mix(float(0.16), float(0.3), grain).add(band.mul(lobe.oneMinus()).mul(0.12));
}
{
  const pts = [];
  const push = (r, y) => pts.push(new THREE.Vector2(r, y));
  push(0.168, 0.948);
  // rolled bottom bead (half round)
  for (let i = 0; i <= 12; i++) { const t = -Math.PI / 2 + (i / 12) * Math.PI; push(0.2045 + Math.cos(t) * 0.0085, 0.9585 + Math.sin(t) * 0.0085); }
  // collar: gentle concave taper with two soft raised bands
  const y0 = 0.968, y1 = 1.085, N = 60;
  for (let i = 1; i <= N; i++) {
    const t = i / N, y = y0 + (y1 - y0) * t;
    const taper = 0.2035 - 0.024 * Math.pow(t, 1.35);
    const bands = 0.0045 * Math.exp(-Math.pow((t - 0.32) / 0.05, 2)) + 0.0045 * Math.exp(-Math.pow((t - 0.72) / 0.05, 2));
    push(taper + bands, y);
  }
  // rolled top rim
  for (let i = 1; i <= 8; i++) { const t = -Math.PI / 2 + (i / 8) * Math.PI; push(0.1795 + Math.cos(t) * 0.006, 1.091 + Math.sin(t) * 0.006); }
  // smooth shoulder + dome (quarter ellipse)
  for (let i = 1; i <= 24; i++) {
    const t = (i / 24) * Math.PI / 2;
    push(0.176 * Math.cos(t), 1.097 + 0.05 * Math.sin(t));
  }
  const geo = new THREE.LatheGeometry(pts, 288);
  // rounded vertical scallops on the collar (between the bead and the top rim)
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const a = Math.atan2(z, x);
    const w = THREE.MathUtils.smoothstep(y, 0.966, 0.978) * (1 - THREE.MathUtils.smoothstep(y, 1.07, 1.086));
    const lobe = Math.pow(0.5 + 0.5 * Math.cos(a * CAP_SCALLOPS), 0.6);   // rounded crests, soft valleys
    const k = 1 + 0.022 * w * (lobe - 0.6);
    p.setX(i, x * k); p.setZ(i, z * k);
  }
  geo.computeVertexNormals();
  const capMesh = new THREE.Mesh(geo, gold);
  capMesh.name = 'gold-cap';
  ornament.add(capMesh);

  // glass neck hidden under the cap
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.08, 64, 1, true), gold);
  neck.position.y = 0.955;
  ornament.add(neck);

  // wire hanging loop (springy wire: slightly oval, thinner)
  const loop = new THREE.Mesh(new THREE.TorusGeometry(0.052, 0.0075, 20, 96), gold);
  loop.position.y = 1.19;
  loop.scale.set(0.92, 1.05, 1);
  ornament.add(loop);
}

// --- Satin ribbon: bow + hanger loop (ornament space) --------------------------
const satin = satinMaterial({ envMap: ENV });
let bowRig = null, bowSphere = null;
{
  bowRig = buildBow(satin);
  const bow = bowRig.group;
  bow.position.set(0, 1.285, 0.04);
  bow.rotation.x = -0.12;
  bow.scale.setScalar(2.05);
  ornament.add(bow);
  // colliders in ornament space: glass sphere + gold cap (crown r~0.214 incl. flutes),
  // with a margin for half the ribbon width / thickness
  bow.updateMatrix();
  bowSphere = {
    toParent: bow.matrix.clone(), toBow: bow.matrix.clone().invert(),
    sphereR: R,
    // outer silhouette of the gold crown (from the lathe profile incl. flutes)
    cap: { y0: 0.93, profile: [[0, 1.147], [0.06, 1.143], [0.12, 1.13], [0.16, 1.115], [0.183, 1.093], [0.19, 1.06], [0.205, 0.99], [0.215, 0.96], [0.215, 0.93]] }
  };
  // the ribbon wraps under the top bar of the wire loop (hidden mostly by the knot)
  const wrap = createStrip(24);
  setStrip(wrap,
    (t, out) => out.set(0, 1.25 - Math.sin(t * Math.PI) * 0.016, Math.cos(t * Math.PI) * 0.014),
    (t, out) => out.set(1, 0, 0));
  ornament.add(new THREE.Mesh(wrap, satin));
}

// ---------------------------------------------------------------------------
// Interior: snow-globe diorama (src/interior.js)
// ---------------------------------------------------------------------------
const inside = buildInterior({ RI });
const interior = inside.group;
ornament.add(interior);
const snowHeight = inside.snowHeight;
// Key light lives in the ornament frame so its miniature shadows stay glued to the diorama
// as the ball swings. Tight frustum around the interior = crisp shadows from a 1024 map.
const keyLight = new THREE.DirectionalLight(0xfff0e0, 0.75);
keyLight.position.set(-0.9, 1.6, 1.1);
keyLight.target.position.set(0.05, -0.35, 0);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
{
  const c = keyLight.shadow.camera;
  c.left = -1.0; c.right = 1.0; c.top = 1.0; c.bottom = -1.0; c.near = 0.2; c.far = 4.0;
  keyLight.shadow.bias = -0.0006;
  keyLight.shadow.normalBias = 0.004;
  keyLight.shadow.radius = 3;
}
ornament.add(keyLight, keyLight.target);
function enableInteriorShadows() {
  interior.traverse((o) => {
    if (!o.isMesh) return;
    const n = (o.name || '').toLowerCase();
    const isFx = /particle|smoke|spark|glow|bulb|flake|snow-gpu/.test(n) || o.material?.blending === THREE.AdditiveBlending || o.material?.transparent;
    o.castShadow = !isFx && !/snow-(top|bowl)/.test(n);
    o.receiveShadow = !isFx;
  });
}
enableInteriorShadows();

// --- Hanging ribbon: two satin strands (front / back of the wire loop) rising to
// the anchor. World space; they stretch, go slack and twist with the ornament.
const STRAND_ROWS = 60;
const strands = [-1, 1].map((side) => {
  const g = createStrip(STRAND_ROWS);
  const m = new THREE.Mesh(g, satin);
  m.frustumCulled = false;
  scene.add(m);
  return { g, side };
});
const _ra = new THREE.Vector3(), _rb = new THREE.Vector3(), _rc = new THREE.Vector3(), _ox = new THREE.Vector3();
const _sa = new THREE.Vector3(), _sb = new THREE.Vector3(), _sc = new THREE.Vector3();
const WX = new THREE.Vector3(1, 0, 0);
const strandPath = (s, out) => {
  const u = s ** 1.7, mu = 1 - u;                                       // denser rows near the ornament
  return out.set(0, 0, 0).addScaledVector(_sa, mu * mu).addScaledVector(_sc, 2 * mu * u).addScaledVector(_sb, u * u);
};
function updateRibbon(t) {
  _ox.set(1, 0, 0).applyQuaternion(ornament.quaternion);
  for (const { g, side } of strands) {
    // both strands rise out of the back of the bow knot (the bow is tied around them),
    // one layer slightly in front of the other
    ornament.localToWorld(_ra.set(side * 0.004, 1.315, 0.03 + side * 0.006));
    _rb.set(0, ANCHOR_Y, side * 0.003);                               // anchor (strands meet)
    const len = _ra.distanceTo(_rb);
    const slack = Math.max(0, rig.restLen + ATTACH_Y - 1.315 - len + 0.02);
    _rc.copy(_ra).add(_rb).multiplyScalar(0.5);
    const bulge = Math.sqrt(slack * len) * 0.55;
    _rc.x += bulge * Math.sin(t * rad(1.3) + 0.4 + side * 0.3); _rc.z += bulge * 0.6 * Math.cos(t * rad(1.1)) + side * 0.004;
    _sa.copy(_ra); _sb.copy(_rb); _sc.copy(_rc);
    setStrip(g, strandPath,
      // width follows the ornament's spin at the bottom and relaxes to flat at the top:
      // the ribbon visibly twists as the ball turns
      (s, out) => out.copy(_ox).lerp(WX, Math.min(1, (s ** 1.7) * 6)).normalize(),
      { width: RIBBON_W * 0.92 });
  }
}

// --- Physics: bungee ribbon + snow-globe flurry ---------------------------------
const rig = new BaubleRig({ anchorY: ANCHOR_Y, attach: ATTACH_Y });
// Snow-globe flurry: ~20k powder / crystal / glitter particles simulated in a TSL
// compute shader (src/gpuSnow.js), driven by the ornament's inertial acceleration.
const snow = createGpuSnow({ renderer, snowHeight, envMap: ENV, radius: 0.9, count: 20000, seed: 3 });
snow.group.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
interior.add(snow.group);
await snow.init?.();
const _p = new THREE.Vector3();

// --- Orientation: ornament hangs along the ribbon, spins slowly -----------------
const UP = new THREE.Vector3(0, 1, 0);
const _tilt = new THREE.Quaternion(), _tiltTarget = new THREE.Quaternion(), _spin = new THREE.Quaternion(), _dir = new THREE.Vector3();
// Ribbon twist: a torsion spring around the slowly drifting idle angle, so a release
// sends the ball spinning, the ribbon winds up and it unwinds back and forth.
const IDLE_SPIN = 0.12, TWIST_K = 1.6, TWIST_C = 0.9;
let spinAngle = 0, spinVel = IDLE_SPIN, idleAngle = 0;
// Wobble: small damped rocking of the ball about its hanging point
const wob = { x: 0, z: 0, vx: 0, vz: 0 };
const _wob = new THREE.Quaternion(), _wobE = new THREE.Euler(), _pivA = new THREE.Vector3(), _pivB = new THREE.Vector3();
function kickSpin(strength, dirSign) {
  const sign = dirSign || (Math.random() < 0.5 ? -1 : 1);
  spinVel += sign * strength;
}
function kickWobble(vx, vz) { wob.vx += vx; wob.vz += vz; }
// ?loop: a steady drift (0.12 rad/s) never returns to its start, so in loop mode the
// idle angle swings gently back and forth once per loop instead.
const LOOP_TWIST = 0.32;
function updateOrnament(dt, t = 0) {
  ornament.position.fromArray(rig.p);
  const { dir } = rig.rope();
  _dir.fromArray(dir);
  _tiltTarget.setFromUnitVectors(UP, _dir);
  _tilt.slerp(_tiltTarget, 1 - Math.exp(-dt * (rig.taut || rig.grabbed ? 9 : 1.5)));
  let idleRate = IDLE_SPIN;
  if (LOOP) {
    const w = rad(0.0001);                                    // exactly one swing per loop
    idleAngle = LOOP_TWIST * Math.sin(w * t);
    idleRate = LOOP_TWIST * w * Math.cos(w * t);
  } else {
    idleAngle += IDLE_SPIN * dt;
  }
  if (rig.grabbed) {
    spinVel += (-(spinVel) * 3.0) * dt;                       // held: spin is damped by the hand
  } else {
    const tw = spinAngle - idleAngle;
    spinVel += (-TWIST_K * tw - TWIST_C * (spinVel - idleRate) + rig.v[0] * 0.15) * dt;
  }
  spinAngle += spinVel * dt;
  // pitch / roll: the ball rocks about its ribbon loop like a compound pendulum,
  // excited by the ornament's acceleration (bounce, swing) and release kicks
  const WK = 9, WC = 0.75;
  // held off-centre, the ball turns so the grab point rotates up toward the hand
  let tx = 0, tz = 0;
  if (rig.grabbed) { tx = THREE.MathUtils.clamp(grabOffset.z * 0.35, -0.22, 0.22); tz = THREE.MathUtils.clamp(grabOffset.x * 0.35, -0.22, 0.22); }
  wob.vx += (WK * (tx - wob.x) - WC * wob.vx + rig.a[2] * 0.03) * dt;   // pitch (about x)
  wob.vz += (WK * (tz - wob.z) - WC * wob.vz - rig.a[0] * 0.03) * dt;   // roll  (about z)
  wob.x += wob.vx * dt; wob.z += wob.vz * dt;
  wob.x = THREE.MathUtils.clamp(wob.x, -0.3, 0.3);
  wob.z = THREE.MathUtils.clamp(wob.z, -0.3, 0.3);
  _wobE.set(wob.x, 0, wob.z);
  _wob.setFromEuler(_wobE);
  _spin.setFromAxisAngle(UP, spinAngle);
  // world-space rocking (so pitch/roll stay camera-readable regardless of the spin)
  ornament.quaternion.copy(_wob).multiply(_tilt).multiply(_spin);
  // pivot about the attachment loop, not the ball centre
  _pivA.set(0, ATTACH_Y, 0).applyQuaternion(_tilt);
  _pivB.set(0, ATTACH_Y, 0).applyQuaternion(ornament.quaternion);
  ornament.position.add(_pivA).sub(_pivB);
}

// --- Interaction: drag the ball on its ribbon, click to yank ------------------
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const grabPlane = new THREE.Plane();
const grabOffset = new THREE.Vector3();
const _hit = new THREE.Vector3();
const pickables = [glassMesh];
let press = null;     // { x, y, t, dragging }
function setNdc(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
}
function hitBall(e) { setNdc(e); return raycaster.intersectObjects(pickables, false)[0]; }
const canvas = renderer.domElement;
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const hit = hitBall(e);
  if (!hit) return;
  e.stopImmediatePropagation();
  controls.enabled = false;
  canvas.setPointerCapture(e.pointerId);
  camera.getWorldDirection(_dir);
  grabPlane.setFromNormalAndCoplanarPoint(_dir.negate(), hit.point);
  grabOffset.fromArray(rig.p).sub(hit.point);
  press = { x: e.clientX, y: e.clientY, t: performance.now(), dragging: false };
  canvas.style.cursor = 'grabbing';
  if (audio && audio.state !== 'running') audio.resume().then(() => playSfx('grab', (f) => f.grab()));
  else playSfx('grab', (f) => f.grab());
}, { capture: true });
canvas.addEventListener('pointermove', (e) => {
  if (press) {
    if (!press.dragging && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) { press.dragging = true; rig.grab(rig.p); }
    if (press.dragging) {
      setNdc(e);
      if (raycaster.ray.intersectPlane(grabPlane, _hit)) rig.setGrabTarget(_hit.add(grabOffset).toArray());
    }
    return;
  }
  if (e.buttons === 0) canvas.style.cursor = hitBall(e) ? 'grab' : '';
});
function endPress(e) {
  if (!press) return;
  if (press.dragging) {
    // release: spin proportional to how far it was pulled, direction from the pull side
    const pull = Math.hypot(...rig.p);
    const side = Math.sign(rig.p[0]) || 1;
    playSfx('release', (f) => { f.stopDrag(); f.release(pull / PULL_FULL); });
    rig.release();
    kickSpin(0.15 + pull * 0.25, -side);                              // just a hint of yaw
    // rock opposite to the pull: pulled right -> rolls back left; pulled down/toward -> pitches
    kickWobble((Math.random() < 0.5 ? -1 : 1) * (0.45 + Math.abs(rig.p[1]) * 0.6) - rig.p[2] * 0.7, rig.p[0] * 1.1);
  } else {
    rig.tug(1);
    playSfx('yank', (f) => f.yank());
    kickSpin((Math.random() - 0.5) * 0.3);
    const a = Math.random() * Math.PI * 2;
    kickWobble(Math.cos(a) * 0.8, Math.sin(a) * 0.8);
  }
  press = null;
  controls.enabled = true;
  canvas.style.cursor = e && hitBall(e) ? 'grab' : '';
}
canvas.addEventListener('pointerup', endPress);
canvas.addEventListener('pointercancel', endPress);

// ---------------------------------------------------------------------------
// Post: bloom + vignette + fine grain (tone mapping in output transform)
// ---------------------------------------------------------------------------
const uGrainSeed = uniform(0);
const pipeline = new THREE.RenderPipeline(renderer);
const scenePass = pass(scene, camera, { samples: 4 });
const sceneColor = scenePass.getTextureNode('output');
const glow = bloom(sceneColor, 0.42, 0.55, 0.92);
{
  // HDR: scene + bloom, vignette -> ACES + sRGB (explicit) -> film grain in display space,
  // pixel-locked and luminance-weighted (mid-tones grainier than blacks, like film)
  pipeline.outputColorTransform = false;
  const p = screenUV.sub(0.5).mul(vec2(uAspect, 1));
  const vig = smoothstep(1.05, 0.25, length(p)).mul(0.7).add(0.3);
  const hdr = vec4(sceneColor.rgb.add(glow.rgb).mul(vig), 1.0);
  const graded = renderOutput(hdr);
  const px = floor(screenCoordinate.xy);
  // ?loop: grain is keyed to the loop step so it repeats with everything else
  const frameSeed = LOOP ? uGrainSeed : floor(time.mul(24.0)).mod(97.0);
  const n = hash(px.x.add(px.y.mul(4099.0)).add(frameSeed.mul(7919.0))).sub(0.5);
  const luma = dot(graded.rgb, vec3(0.2126, 0.7152, 0.0722));
  const grain = n.mul(0.022).mul(smoothstep(0.0, 0.35, luma).mul(0.75).add(0.25));
  pipeline.outputNode = vec4(graded.rgb.add(grain), 1.0);
}

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------
const clock = new THREE.Clock();
const _ge = new THREE.Vector3(), _qi = new THREE.Quaternion(), _gl = new THREE.Vector3(), _al = new THREE.Vector3(), _follow = new THREE.Vector3(), _delta = new THREE.Vector3();
let frameNo = 0;
let tAcc = 0;
// One simulation step. t is the animation time (wrapped into [0, LOOP) in loop mode).
// &pull: the same drag + release a hand would do, but scripted and deterministic
let scripted = null;
function scriptPull(t) {
  const u = (((t - PULL) % LOOP) + LOOP) % LOOP;            // seconds since this loop's pull began
  if (u < PULL_IN + PULL_HOLD) {
    if (!scripted) { scripted = { from: [...rig.p] }; grabOffset.set(0, 0, 0); rig.grab(rig.p); playSfx('grab', (f) => f.grab({ seed: 101 }), true); }
    const x = Math.min(1, u / PULL_IN), e = x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
    rig.setGrabTarget(scripted.from.map((v, i) => v + (PULL_TARGET[i] - v) * e));
  } else if (scripted) {
    // identical to a mouse release (endPress), minus the random rock direction
    const pull = Math.hypot(...rig.p), side = Math.sign(rig.p[0]) || 1;
    playSfx('release', (f) => { f.stopDrag(); f.release(pull / PULL_FULL, { seed: 202 }); }, true);
    rig.release();
    kickSpin(0.15 + pull * 0.25, -side);
    kickWobble((0.45 + Math.abs(rig.p[1]) * 0.6) - rig.p[2] * 0.7, rig.p[0] * 1.1);
    scripted = null;
  }
}
const _prevP = [0, 0, 0];
function simulate(dt, t, { snowOn = true, loopPhase = 0 } = {}) {
  if (PULL !== null) scriptPull(t);
  // satin rustle follows how fast the held ribbon moves
  if (sfx && audible && rig.grabbed && dt > 0) {
    const sp = Math.hypot(rig.p[0] - _prevP[0], rig.p[1] - _prevP[1], rig.p[2] - _prevP[2]) / dt;
    if (audio.state === 'running') sfx.drag(sp, Math.hypot(...rig.p) / PULL_FULL);
  }
  _prevP[0] = rig.p[0]; _prevP[1] = rig.p[1]; _prevP[2] = rig.p[2];
  // physics: ribbon rig (with a faint draught for idle sway) -> ornament -> snow
  rig.step(dt, [Math.sin(t * rad(0.5)) * 0.05, 0, Math.sin(t * rad(0.37) + 1) * 0.035]);
  updateOrnament(dt, t);
  _qi.copy(ornament.quaternion).invert();
  _gl.set(0, -G, 0).applyQuaternion(_qi);
  _al.fromArray(rig.a).applyQuaternion(_qi);
  if (snowOn) snow.update(dt, _gl, _al, loopPhase);
  updateRibbon(t);
  ornament.localToWorld(uTreeCore.value.set(0, -0.05, 0));
  inside.update(t, dt, { shake: snow.shake, gLocal: _gl, accLocal: _al });
  _ge.copy(_gl).sub(_al);
  bowRig.update(dt, _ge, _al, bowSphere);
  // camera gently follows the ornament so it stays the subject
  _follow.copy(TARGET).addScaledVector(_p.fromArray(rig.p), 0.4);
  _delta.copy(_follow).sub(controls.target).multiplyScalar(1 - Math.exp(-dt * 3));
  controls.target.add(_delta); camera.position.add(_delta);
  controls.update();
}
function writeStatus() {
  if ((frameNo++ & 7) === 0) {
    app.dataset.ballState = press?.dragging ? 'grabbed' : (Math.hypot(...rig.v) > 0.08 ? 'bouncing' : 'idle');
    app.dataset.airborneFlakes = String(snow.airborne);
  }
}

if (!LOOP) {
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 1 / 20);
    tAcc += dt;
    simulate(dt, tAcc);
    writeStatus();
    pipeline.render();
  });
} else {
  // ---- Seamless loop (?loop=T) -------------------------------------------------
  // Fixed 1/60 s steps; step k shows animation time (k mod STEPS) / 60, so the page
  // repeats exactly every STEPS steps. The spring systems (ribbon sway, wobble, slosh,
  // bow tails, camera follow) are damped, so a silent pre-roll lets them reach their
  // periodic steady state before t = 0: no settling, no intro.
  let k = 0, acc = 0, last = null, paused = false, holdGrain = false;
  const stepOnce = (snowOn = true) => {
    const kw = wrapStep(k, STEPS);
    simulate(STEP, kw * STEP, { snowOn, loopPhase: kw / STEPS });
    if (!holdGrain) uGrainSeed.value = Math.floor(kw * 0.4);
    k++;
  };
  const PRE_STEPS = Math.ceil(150 / LOOP) * STEPS;     // >= 150 s: spring transients die out
  k = -PRE_STEPS;
  while (k < -1) stepOnce(false);
  stepOnce(true);   // last pre-roll step also puts the GPU snow at the loop phase
  const snapshot = () => [
    ...rig.p, ...rig.v, ...ornament.quaternion.toArray(), wob.x, wob.z, wob.vx, wob.vz,
    ...camera.position.toArray(), ...controls.target.toArray(),
    ...Object.values(inside.slosh),
    ...bowRig.sides.flatMap((sd) => [sd.lx, sd.lz, sd.flap, ...sd.x.flatMap((v) => v.toArray())]),
  ];
  window.__loop = {
    T: LOOP, steps: STEPS, get k() { return k; },
    pause() { paused = true; }, resume() { paused = false; last = null; acc = 0; },
    holdGrain(on) { holdGrain = on; if (on) uGrainSeed.value = 7; },
    /** Advance (never rewinds: pass any k >= current) and wait until that frame is on screen. */
    async seek(target) {
      if (target < k) throw new Error(`seek(${target}) is behind current step ${k}`);
      while (k < target) stepOnce();
      pipeline.render();
      await renderer.backend.device.queue.onSubmittedWorkDone();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    },
    /** Max abs difference of the CPU simulation state across one full period. */
    periodError() {
      const a = snapshot();
      for (let i = 0; i < STEPS; i++) stepOnce();
      const b = snapshot();
      return Math.max(...a.map((v, i) => Math.abs(v - b[i])));
    },
    /**
     * Test hook: re-evaluate every time-driven (non-physics) consumer at the current step
     * with time shifted by n whole loops (n = 0 restores). If every rate is snapped, the
     * frame must not change. Then render and wait for it.
     */
    async retime(n) {
      const t = wrapStep(k - 1, STEPS) * STEP + n * LOOP;
      updateRibbon(t);
      inside.update(t, 0, { shake: snow.shake, gLocal: _gl, accLocal: _al });
      await this.seek(k);
    },
  };
  renderer.setAnimationLoop((now) => {
    if (!paused) {
      if (last !== null) acc += Math.min((now - last) / 1000, 0.25);
      last = now;
      let n = 0;
      audible = true;
      while (acc >= STEP && n < 4) { stepOnce(); acc -= STEP; n++; }
      audible = false;
      if (n === 4) acc = 0;
    }
    writeStatus();
    pipeline.render();
  });
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  uAspect.value = camera.aspect;
  renderer.setSize(window.innerWidth, window.innerHeight);
  frameCamera();
});

await Promise.all([
  document.fonts.load('italic 500 20px "Cormorant Garamond"'),
  document.fonts.load('500 20px "JetBrains Mono"'),
]).catch(() => {});
app.dataset.ready = 'true';
document.body.classList.add('ready');
if (LOOP) {
  // shader compiles happen on the first frames; mark t = 0 once frames are flowing
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))));
  window.__loop.resume();
  document.body.dataset.loopStart = String(performance.now());
}

if (import.meta.env.DEV) window.__bauble = { sfx, audio, sfxLog, bowRig: () => bowRig, TARGET, inside, wob, rig, snow, scene, camera, controls, glassMesh, backMesh, interior, ornament, renderer, envRT, THREE };
