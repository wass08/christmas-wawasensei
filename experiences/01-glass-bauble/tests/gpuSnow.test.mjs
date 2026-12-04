import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { createGpuSnow, GPU_SNOW_CONFIG } from '../src/gpuSnow.js';

const ground = (x, z) => -0.455 + 0.085 * Math.max(0, Math.hypot(x, z) / 0.87 - 0.45) ** 2;

test('createGpuSnow exposes exact required API and degrades gracefully without WebGPU compute', async () => {
  const mockWebGLRenderer = { backend: { isWebGPUBackend: false } };
  const gs = createGpuSnow({
    renderer: mockWebGLRenderer,
    snowHeight: ground,
    envMap: null,
    radius: 0.9,
    count: 20000,
    seed: 3
  });

  assert.ok(gs.group instanceof THREE.Group, 'group should be a THREE.Group');
  assert.equal(gs.group.children.length, 5, 'should create 5 InstancedMesh populations');
  assert.equal(gs.isWebGPU, false);
  assert.equal(gs.count, 20000);
  assert.equal(gs.kinds.reduce((s, k) => s + k.count, 0), 20000, 'population counts must sum to count');

  // init() should be a safe no-op on WebGL2
  await gs.init();

  // Calm initial state
  assert.equal(gs.shake, 0);
  assert.ok(gs.airborne >= 1000 && gs.airborne <= 2200, `calm airborne estimate ${gs.airborne} should be ~1-2k`);

  // Verify initial seeded positions stay strictly inside sphere & above ground
  const posArr = gs.buffers.posLife.value.array;
  for (let i = 0; i < gs.count; i++) {
    const o = i * 4;
    const x = posArr[o], y = posArr[o + 1], z = posArr[o + 2];
    const r = Math.hypot(x, y, z);
    assert.ok(r <= 0.9001, `particle ${i} escaped radius: ${r}`);
    assert.ok(y >= ground(x, z) - 1e-4, `particle ${i} below ground: ${y} < ${ground(x, z)}`);
  }

  // Shake impulse builds shake energy & boosts airborne estimate (accepts both Vector3 and arrays)
  const gVec = new THREE.Vector3(0, -9.8, 0);
  const accVec = new THREE.Vector3(12, 32, -8);
  for (let i = 0; i < 30; i++) gs.update(1 / 60, gVec, accVec);
  assert.ok(gs.shake > 2.0 && gs.shake <= GPU_SNOW_CONFIG.shakeMax, `shake should rise: ${gs.shake}`);
  assert.ok(gs.airborne > 14000, `hard shake should launch most particles: ${gs.airborne}`);

  // Calm decay over 25s
  for (let i = 0; i < 60 * 25; i++) gs.update(1 / 60, [0, -9.8, 0], [0, 0, 0]);
  assert.ok(gs.shake < 0.05, `shake should decay: ${gs.shake}`);
  assert.ok(gs.airborne < 4000, `airborne should resettle: ${gs.airborne}`);

  // Dispose cleans up safely and prevents further updates from crashing
  gs.dispose();
  gs.update(1 / 60, gVec, accVec);
});

test('createGpuSnow computes dispatches when WebGPU backend is active', async () => {
  let computeCalls = 0;
  let computeAsyncCalls = 0;
  const mockWebGPURenderer = {
    backend: { isWebGPUBackend: true },
    compute: () => { computeCalls++; },
    computeAsync: async () => { computeAsyncCalls++; }
  };

  const gs = createGpuSnow({
    renderer: mockWebGPURenderer,
    snowHeight: ground,
    radius: 0.9,
    count: 2000,
    seed: 7
  });

  assert.equal(gs.isWebGPU, true);
  await gs.init();
  assert.equal(computeAsyncCalls, 1, 'init should run one async compute warm-up');

  gs.update(1 / 60, new THREE.Vector3(0, -9.8, 0), new THREE.Vector3(0, 0, 0));
  gs.update(1 / 60, new THREE.Vector3(0, -9.8, 0), new THREE.Vector3(0, 20, 0));
  assert.equal(computeCalls, 2, 'update should dispatch compute once per frame');

  gs.dispose();
  gs.update(1 / 60, new THREE.Vector3(0, -9.8, 0), new THREE.Vector3(0, 0, 0));
  assert.equal(computeCalls, 2, 'update after dispose should be a no-op');
});
