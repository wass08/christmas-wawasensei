// Procedural world-space village snow map (256x256 RGBA8 DataTexture):
//   RGB = soft warm light spill onto the snow from every lit cottage facade,
//         porch sconce, plaza lantern, church stained glass, and the big Christmas tree.
//   A   = faint trodden snow path / street & plaza footprint mask.
// Computed once at startup in ~3 ms; sampled with 1 texture fetch in terrain TSL shader!
import * as THREE from 'three/webgpu';

export const MAP_BOUNDS = {
  minX: -76,
  maxX: 76,
  minZ: -116,
  maxZ: 20,
};

export function createGroundMap({ streets, plazaPos, churchPos, lightSpills }) {
  const SIZE = 256;
  const data = new Uint8Array(SIZE * SIZE * 4);
  const { minX, maxX, minZ, maxZ } = MAP_BOUNDS;
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;

  // Pre-sample street curves into dense polylines for fast distance queries
  const streetPts = [];
  for (const st of streets) {
    const segs = 48;
    for (let i = 0; i <= segs; i++) {
      const [sx, sz] = st(i / segs);
      streetPts.push(sx, sz);
    }
  }

  // Accumulate RGB in float buffers first for smooth clamping/tonemapping
  const rBuf = new Float32Array(SIZE * SIZE);
  const gBuf = new Float32Array(SIZE * SIZE);
  const bBuf = new Float32Array(SIZE * SIZE);
  const aBuf = new Float32Array(SIZE * SIZE);

  // 1. Splat every warm light spill onto the snow buffer (fast bounded-box splat!)
  for (const sp of lightSpills) {
    const rad = sp.radius;
    const ix0 = Math.max(0, Math.floor(((sp.x - rad - minX) / spanX) * SIZE));
    const ix1 = Math.min(SIZE - 1, Math.ceil(((sp.x + rad - minX) / spanX) * SIZE));
    const iz0 = Math.max(0, Math.floor(((sp.z - rad - minZ) / spanZ) * SIZE));
    const iz1 = Math.min(SIZE - 1, Math.ceil(((sp.z + rad - minZ) / spanZ) * SIZE));
    const invR2 = 1 / (rad * rad);
    const [cr, cg, cb] = sp.color;
    const inten = sp.intensity;

    for (let iz = iz0; iz <= iz1; iz++) {
      const wz = minZ + ((iz + 0.5) / SIZE) * spanZ;
      const dz = wz - sp.z;
      const dz2 = dz * dz;
      const row = iz * SIZE;
      for (let ix = ix0; ix <= ix1; ix++) {
        const wx = minX + ((ix + 0.5) / SIZE) * spanX;
        const dx = wx - sp.x;
        const d2 = (dx * dx + dz2) * invR2;
        if (d2 >= 1) continue;
        // Smooth physical-feeling quadratic falloff
        const fall = (1 - d2) * (1 - d2) * inten;
        const idx = row + ix;
        rBuf[idx] += cr * fall;
        gBuf[idx] += cg * fall;
        bBuf[idx] += cb * fall;
      }
    }
  }

  // 2. Splat trodden streets & plaza circle into Alpha channel
  const splatPath = (px, pz, rad, strength = 1.0) => {
    const ix0 = Math.max(0, Math.floor(((px - rad - minX) / spanX) * SIZE));
    const ix1 = Math.min(SIZE - 1, Math.ceil(((px + rad - minX) / spanX) * SIZE));
    const iz0 = Math.max(0, Math.floor(((pz - rad - minZ) / spanZ) * SIZE));
    const iz1 = Math.min(SIZE - 1, Math.ceil(((pz + rad - minZ) / spanZ) * SIZE));
    const invR = 1 / rad;
    for (let iz = iz0; iz <= iz1; iz++) {
      const wz = minZ + ((iz + 0.5) / SIZE) * spanZ;
      const dz = wz - pz;
      const row = iz * SIZE;
      for (let ix = ix0; ix <= ix1; ix++) {
        const wx = minX + ((ix + 0.5) / SIZE) * spanX;
        const dx = wx - px;
        const t = Math.hypot(dx, dz) * invR;
        if (t >= 1) continue;
        const s = (1 - t * t) * (1 - t * t) * strength;
        const idx = row + ix;
        if (s > aBuf[idx]) aBuf[idx] = s;
      }
    }
  };

  for (let i = 0; i < streetPts.length; i += 2) {
    splatPath(streetPts[i], streetPts[i + 1], 2.55, 0.78);
  }
  // Plaza gathering circle around the big Christmas tree
  splatPath(plazaPos[0], plazaPos[1], 7.4, 0.92);
  // Church forecourt apron
  splatPath(churchPos[0] + 1.8, churchPos[1] + 8.5, 4.6, 0.75);

  // 3. Soft-compress RGB with Reinhard curve so overlapping glows stay rich amber, never clipped
  for (let i = 0; i < SIZE * SIZE; i++) {
    const r = rBuf[i] / (1 + rBuf[i] * 0.55);
    const g = gBuf[i] / (1 + gBuf[i] * 0.55);
    const b = bBuf[i] / (1 + bBuf[i] * 0.55);
    data[i * 4] = Math.min(255, Math.round(r * 255));
    data[i * 4 + 1] = Math.min(255, Math.round(g * 255));
    data[i * 4 + 2] = Math.min(255, Math.round(b * 255));
    data[i * 4 + 3] = Math.min(255, Math.round(Math.min(1, aBuf[i]) * 255));
  }

  const tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
