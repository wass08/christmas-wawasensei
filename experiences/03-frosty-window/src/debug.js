// Dev-only: visualize the frost solver (phi / fog / T) to tune parameters.
import * as THREE from 'three/webgpu';
import { texture, uv, vec4, vec3 } from 'three/tsl';
import { createFrost } from './frost.js';

const q = new URLSearchParams(location.search);
const renderer = new THREE.WebGPURenderer({ antialias: false });
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);
await renderer.init();
const W = +(q.get('w') ?? 768), H = Math.round(W * innerHeight / innerWidth);
const params = {};
for (const k of ['dt', 'tau', 'epsBar', 'delta', 'K', 'noise', 'cool', 'teqDry', 'gamma', 'edgeSeeds', 'interiorSeeds', 'centerSeed', 'dx']) if (q.has(k)) params[k] = +q.get(k);
const frost = createFrost(renderer, { W, H, params });
frost.init();
const scene = new THREE.Scene();
const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const mat = new THREE.MeshBasicNodeMaterial();
const s = texture(frost.tex, uv());
mat.colorNode = vec4(vec3(s.x).add(vec3(0, 0, s.y.mul(0.5))).add(vec3(s.w.mul(0.15), 0, 0)), 1);
scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
const SPF = +(q.get('spf') ?? 10);
let t = 0, iters = 0;
window.__dbg = {
  frost, renderer, get iters() { return iters; },
  async stats() {
    const a = new Float32Array(await renderer.getArrayBufferAsync(frost.bufA.value));
    const st = [0, 1, 2, 3].map((k) => { let mn = 1e9, mx = -1e9, sum = 0, nan = 0; for (let i = k; i < a.length; i += 4) { const v = a[i]; if (!Number.isFinite(v)) { nan++; continue; } mn = Math.min(mn, v); mx = Math.max(mx, v); sum += v; } return { mn: +mn.toFixed(3), mx: +mx.toFixed(3), mean: +(sum / (a.length / 4)).toFixed(4), nan }; });
    return st;
  },
};
const pre = +(q.get('pre') ?? 0);
for (let k = 0; k < pre; k += 50) { frost.step(50); await renderer.device?.queue?.onSubmittedWorkDone?.(); }
iters += pre;
document.body.classList.add('ready');
const MAXIT = +(q.get('maxit') ?? 1e9);
renderer.setAnimationLoop(() => {
  if (iters >= MAXIT) { renderer.render(scene, cam); return; }
  t += 1 / 60;
  frost.env(1 / 60, t);
  frost.step(SPF); iters += SPF;
  frost.output();
  renderer.render(scene, cam);
});
