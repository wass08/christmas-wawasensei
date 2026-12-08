// Foreground prop on the windowsill: a mug of hot chocolate with rising steam.
// (stub: AGY task I builds the real thing)
import * as THREE from 'three/webgpu';

/** @returns {Promise<{ group: THREE.Group, update(t: number, dt: number): void }>} */
export async function createCup({ layout, scene, camera, renderer, isMobile, frame }) {
  const group = new THREE.Group();
  return { group, update() {} };
}
