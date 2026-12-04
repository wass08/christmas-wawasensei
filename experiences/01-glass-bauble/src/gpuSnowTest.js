import * as THREE from 'three/webgpu';
import { pass, vec2, vec3, vec4, screenUV, uniform, mix, smoothstep, length } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BaubleRig, G } from './physics.js';
import { createGpuSnow } from './gpuSnow.js';

const params = new URLSearchParams(window.location.search);
if (params.get('clean') === '1') document.body.classList.add('clean');
const forceWebGL = params.get('forceWebGL') === '1';
const countParam = Number(params.get('count')) || 20000;
const manualMode = params.get('manual') === '1';

const app = document.getElementById('app');
const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
app.appendChild(renderer.domElement);
await renderer.init();

const backendName = renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';
app.dataset.backend = backendName;
const hudBackend = document.getElementById('hud-backend');
const hudCount = document.getElementById('hud-count');
const hudAirborne = document.getElementById('hud-airborne');
const hudShake = document.getElementById('hud-shake');
const hudGpu = document.getElementById('hud-gpu');
if (hudBackend) hudBackend.textContent = backendName;
if (hudCount) hudCount.textContent = String(countParam);

// Scene & camera
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.05, 50);
camera.position.set(0.25, 0.25, 4.4);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, -0.02, 0);
controls.enableDamping = true;
controls.update();

// Burgundy studio background matching main.js
const uAspect = uniform(window.innerWidth / window.innerHeight);
{
  const p = screenUV.sub(vec2(0.5, 0.52)).mul(vec2(uAspect, 1));
  const bg = mix(vec3(0.055, 0.008, 0.014), vec3(0.004, 0.001, 0.002), smoothstep(0.0, 0.95, length(p)));
  scene.backgroundNode = bg;
}

// Studio HDR environment for metallic glitter reflections
function buildEnv() {
  const env = new THREE.Scene();
  const room = new THREE.Mesh(
    new THREE.SphereGeometry(16, 32, 16),
    new THREE.MeshBasicMaterial({ color: 0x160408, side: THREE.BackSide })
  );
  env.add(room);
  const addPanel = (w, h, hex, intensity, pos) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(intensity), side: THREE.DoubleSide })
    );
    m.position.copy(pos);
    m.lookAt(0, 0, 0);
    env.add(m);
  };
  addPanel(6, 4, 0xfff1de, 24.0, new THREE.Vector3(-8, 7, 7));
  addPanel(1.2, 9, 0xffffff, 22.0, new THREE.Vector3(9, 1, 2));
  addPanel(3, 5, 0xffb070, 8.0, new THREE.Vector3(6, 3, -9));
  return env;
}
const pmrem = new THREE.PMREMGenerator(renderer);
const envRT = pmrem.fromScene(buildEnv(), 0.015);
scene.environment = envRT.texture;
scene.environmentIntensity = 0.25;

// Lights similar to interior.js + main.js
const keyLight = new THREE.DirectionalLight(0xfff0e0, 0.75);
keyLight.position.set(-3, 4, 3);
scene.add(keyLight);

const warmTreeLight = new THREE.PointLight(0xffc682, 1.1, 2.2, 2);
warmTreeLight.position.set(0.05, 0.18, 0.28);
scene.add(warmTreeLight);

const warmRimLight = new THREE.PointLight(0xff9a44, 0.55, 1.8, 2);
warmRimLight.position.set(-0.45, -0.1, 0.3);
scene.add(warmRimLight);

// Representative snowHeight(x, z): ~-0.455 centre rising smoothly to ~-0.37 near glass
const RADIUS = 0.9;
const snowHeight = (x, z) => {
  const r = Math.hypot(x, z);
  const rim = Math.max(0, r / 0.87 - 0.42);
  const drift = 0.014 * Math.sin(x * 3.1 + 0.4) * Math.cos(z * 2.7 - 0.3);
  return -0.455 + 0.088 * rim * rim + drift;
};

// Visual snow ground disc + glass rim guide (so screenshots clearly show sphere & ground containment)
const interior = new THREE.Group();
scene.add(interior);

{
  // Subdivided polar snow ground disc matching snowHeight(x, z) accurately
  const g = new THREE.RingGeometry(0.001, 0.865, 96, 32);
  g.rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    p.setY(i, snowHeight(x, z));
  }
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0xcfd9e8, roughness: 0.78, metalness: 0.02 });
  interior.add(new THREE.Mesh(g, mat));

  // Subtle lower snow bowl
  const bowlGeo = new THREE.SphereGeometry(0.92, 64, 32, 0, Math.PI * 2, Math.PI * 0.63, Math.PI * 0.37);
  const bowlMat = new THREE.MeshStandardMaterial({ color: 0x6f7a8f, roughness: 0.85, side: THREE.DoubleSide });
  interior.add(new THREE.Mesh(bowlGeo, bowlMat));

  // Subtle translucent glass rim wireframe/shell for spatial reference
  const shellGeo = new THREE.SphereGeometry(0.95, 64, 48);
  const shellMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.04,
    metalness: 0,
    transparent: true,
    opacity: 0.09,
    depthWrite: false,
    envMap: envRT.texture,
    envMapIntensity: 1.0
  });
  interior.add(new THREE.Mesh(shellGeo, shellMat));
}

// Create GPU Snow!
const gpuSnow = createGpuSnow({
  renderer,
  snowHeight,
  envMap: envRT.texture,
  radius: RADIUS,
  count: countParam,
  seed: 3
});
interior.add(gpuSnow.group);
await gpuSnow.init?.();

// Post-processing with bloom matching main.js (0.42, 0.55, 0.92) to verify no neon glitter orbs!
const pipeline = new THREE.RenderPipeline(renderer);
const scenePass = pass(scene, camera, { samples: 4 });
const sceneColor = scenePass.getTextureNode('output');
const glow = bloom(sceneColor, 0.42, 0.55, 0.92);
pipeline.outputNode = vec4(sceneColor.rgb.add(glow.rgb), 1.0);

// Physics rig for realistic tug/impulse testing
const rig = new BaubleRig();
const gLocal = new THREE.Vector3(0, -G, 0);
const accLocal = new THREE.Vector3(0, 0, 0);

let activeRigFrames = 0;
let closeup = false;

function stepOnce(dt = 1 / 60, customAcc = null) {
  if (customAcc) {
    accLocal.copy(customAcc);
  } else if (activeRigFrames > 0) {
    rig.step(dt);
    accLocal.fromArray(rig.a);
    activeRigFrames--;
  } else {
    accLocal.set(0, 0, 0);
  }
  gpuSnow.update(dt, gLocal, accLocal);
}

// UI buttons
document.getElementById('btn-tug')?.addEventListener('click', () => {
  rig.tug(1.1);
  activeRigFrames = 180;
});
document.getElementById('btn-shake')?.addEventListener('click', () => {
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 4;
    stepOnce(1 / 60, new THREE.Vector3(Math.cos(a) * 28, Math.sin(a * 1.5) * 35, Math.sin(a) * 22));
  }
});
document.getElementById('btn-close')?.addEventListener('click', () => {
  closeup = !closeup;
  camera.position.set(closeup ? 0.1 : 0.25, closeup ? -0.08 : 0.25, closeup ? 1.85 : 4.4);
  controls.target.set(0, closeup ? -0.15 : -0.02, 0);
  controls.update();
});

// GPU readback verification helper (reads storage buffers back to CPU for strict assertions)
async function readbackStats() {
  if (!renderer.backend.isWebGPUBackend) {
    return { backend: backendName, count: gpuSnow.count, estimatedAirborne: gpuSnow.airborne, shake: gpuSnow.shake };
  }
  const posRaw = await renderer.getArrayBufferAsync(gpuSnow.buffers.posLife.value);
  const velRaw = await renderer.getArrayBufferAsync(gpuSnow.buffers.velState.value);
  const posF32 = new Float32Array(posRaw);
  const velF32 = new Float32Array(velRaw);

  let airborne = 0, settled = 0;
  let visibleSnow = 0, fadingCount = 0;
  let maxR = 0, minGroundMargin = Infinity, nanCount = 0;
  let sumYAir = 0, sumSpeedAir = 0;
  const byKind = {};

  for (const k of gpuSnow.kinds) {
    byKind[k.name] = { total: k.count, airborne: 0, visible: 0 };
  }

  for (let i = 0; i < gpuSnow.count; i++) {
    const o = i * 4;
    const x = posF32[o], y = posF32[o + 1], z = posF32[o + 2], vis = posF32[o + 3];
    const vx = velF32[o], vy = velF32[o + 1], vz = velF32[o + 2], st = velF32[o + 3];

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(vis) ||
        !Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) {
      nanCount++;
      continue;
    }

    const r = Math.hypot(x, y, z);
    if (r > maxR) maxR = r;
    const margin = y - snowHeight(x, z);
    if (margin < minGroundMargin) minGroundMargin = margin;

    const isAir = st < 0.5;
    if (isAir) {
      airborne++;
      sumYAir += y;
      sumSpeedAir += Math.hypot(vx, vy, vz);
    } else {
      settled++;
    }
    if (vis > 0.05 && vis < 0.95) fadingCount++;
    if (vis > 0.05) visibleSnow++;

    for (const k of gpuSnow.kinds) {
      if (i >= k.start && i < k.start + k.count) {
        if (isAir) byKind[k.name].airborne++;
        if (vis > 0.05) byKind[k.name].visible++;
        break;
      }
    }
  }

  return {
    backend: backendName,
    count: gpuSnow.count,
    airborne,
    settled,
    estimatedAirborne: gpuSnow.airborne,
    visibleCount: visibleSnow,
    fadingCount,
    shake: Number(gpuSnow.shake.toFixed(3)),
    maxRadius: Number(maxR.toFixed(5)),
    minGroundMargin: Number(minGroundMargin.toFixed(5)),
    meanAirborneY: airborne > 0 ? Number((sumYAir / airborne).toFixed(4)) : null,
    meanAirborneSpeed: airborne > 0 ? Number((sumSpeedAir / airborne).toFixed(4)) : null,
    nanCount,
    byKind
  };
}

// Measure pure GPU compute dispatch + queue completion latency
async function measureComputeMs(iterations = 60) {
  if (!renderer.backend.isWebGPUBackend) return { backend: backendName, avgComputeMs: null };
  const device = renderer.backend.device;
  // Warm up 5 frames
  for (let i = 0; i < 5; i++) gpuSnow.update(1 / 60, gLocal, accLocal);
  await device.queue.onSubmittedWorkDone();

  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) {
    gpuSnow.update(1 / 60, gLocal, accLocal);
  }
  await device.queue.onSubmittedWorkDone();
  const elapsed = performance.now() - t0;
  return {
    backend: backendName,
    iterations,
    totalMs: Number(elapsed.toFixed(3)),
    avgComputeMs: Number((elapsed / iterations).toFixed(4))
  };
}

// Scripted camera helper
function setCameraView(preset) {
  if (preset === 'closeup') {
    camera.position.set(0.12, -0.05, 1.75);
    controls.target.set(0, -0.14, 0);
  } else if (preset === 'ground') {
    camera.position.set(0.05, -0.18, 1.35);
    controls.target.set(0, -0.40, 0);
  } else {
    camera.position.set(0.25, 0.25, 4.4);
    controls.target.set(0, -0.02, 0);
  }
  controls.update();
}

// Main animation loop (paused if ?manual=1 for deterministic frame-by-frame testing)
let lastNow = performance.now();
let frameNo = 0;

if (!manualMode) {
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min((now - lastNow) / 1000, 1 / 20);
    lastNow = now;
    stepOnce(dt);
    controls.update();
    pipeline.render();
    if ((frameNo++ & 7) === 0) {
      if (hudAirborne) hudAirborne.textContent = String(gpuSnow.airborne);
      if (hudShake) hudShake.textContent = gpuSnow.shake.toFixed(2);
    }
  });
} else {
  pipeline.render();
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  uAspect.value = camera.aspect;
  renderer.setSize(window.innerWidth, window.innerHeight);
});

window.__gpuSnowTest = {
  backend: backendName,
  gpuSnow,
  rig,
  renderOnce: () => { controls.update(); pipeline.render(); },
  stepFrames: (n, dt = 1 / 60, accArr = null) => {
    const v = accArr ? new THREE.Vector3(...accArr) : null;
    for (let i = 0; i < n; i++) stepOnce(dt, v);
    controls.update();
    pipeline.render();
  },
  runRigTug: (strength = 1.0, frames = 90, dt = 1 / 60) => {
    rig.tug(strength);
    for (let i = 0; i < frames; i++) {
      rig.step(dt);
      accLocal.fromArray(rig.a);
      gpuSnow.update(dt, gLocal, accLocal);
    }
    controls.update();
    pipeline.render();
  },
  setCameraView,
  readbackStats,
  measureComputeMs,
  dispose: () => gpuSnow.dispose()
};

app.dataset.ready = 'true';
