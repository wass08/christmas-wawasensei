// Foreground prop on the wooden windowsill: an artisan stoneware mug of hot chocolate
// with mini marshmallows, cocoa drips, grounded contact shadow/condensation ring, and
// multi-layered volumetric curling steam (WebGPU + TSL).
import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import {
  MUG,
  createMugBodyGeometry,
  createMugHandleGeometry,
  createCocoaSurfaceGeometry,
  createMarshmallowGeometry,
  createCocoaDripGeometry,
} from './cup/geometry.js';
import {
  createCeramicMaterial,
  createCocoaMaterial,
  createMarshmallowMaterial,
  createCocoaDripMaterial,
} from './cup/materials.js';
import { createGrounding } from './cup/grounding.js';
import { createSteam } from './cup/steam.js';

// Exact top-surface Y and forward slope of the deep interior windowsill in src/frame.js:
//   sashW = 0.066, ySillTop = layout.yR - 0.066
//   sillProfile(0.026, 0.215, 0, 0.032) -> at zBack=0.026, localY=+0.001; at zFront-r=0.2035, localY=-0.003
//   sill mesh worldY offset = ySillTop + 0.001
function getSillSurface(layout, z) {
  const ySillTop = layout.yR - 0.066;
  const zBack = 0.026;
  const zFlatEnd = 0.215 - 0.0115; // 0.2035
  const t = THREE.MathUtils.clamp((z - zBack) / (zFlatEnd - zBack), 0, 1);
  const localY = THREE.MathUtils.lerp(0.001, -0.003, t);
  const worldY = ySillTop + 0.001 + localY;
  // Forward downward slope around +X axis (+angle tilts +Z down toward -Y)
  const slopeX = Math.atan2(0.004, zFlatEnd - zBack);
  return { worldY, slopeX };
}

/** @returns {Promise<{ group: THREE.Group, update(t: number, dt: number): void }>} */
export async function createCup({ layout, scene, camera, renderer, isMobile, frame, loopT = 0 }) {
  const group = new THREE.Group();
  group.name = 'hot-chocolate-cup';

  // Placement on the deep windowsill in the lower-left foreground:
  // - Clearly visible & well-composed in both 1600x900 landscape and 540x960 portrait
  // - Leaves the entire center of the frosted pane free for breathing & drawing
  // - Clears the bottom wooden sash rail (z = 0.0372) cleanly (~1.4 cm clearance)
  const cupX = -0.230;
  const cupZ = 0.087;
  const { worldY: cupY, slopeX } = getSillSurface(layout, cupZ);

  group.position.set(cupX, cupY, cupZ);
  // Seat the ceramic foot ring & grounding plane 100% flush on the slightly sloped wooden sill
  group.rotation.x = slopeX;

  const uTime = uniform(0);

  // Rotate mug so the ergonomic handle angles naturally to the right-front (~-0.38 rad = 22° forward-right),
  // giving an unmistakable classic silhouette in both desktop and portrait framing!
  const handleYaw = -0.34;

  // ---- 1. Artisan Ceramic Mug Body + Lofted Handle ----
  const mugRoot = new THREE.Group();
  mugRoot.rotation.y = handleYaw;
  group.add(mugRoot);

  const ceramicMat = createCeramicMaterial(isMobile);
  const bodyGeo = createMugBodyGeometry(isMobile ? 44 : 84);
  const bodyMesh = new THREE.Mesh(bodyGeo, ceramicMat);
  bodyMesh.name = 'mug-body';
  mugRoot.add(bodyMesh);

  const handleGeo = createMugHandleGeometry(isMobile ? 22 : 40, isMobile ? 12 : 18);
  const handleMesh = new THREE.Mesh(handleGeo, ceramicMat);
  handleMesh.name = 'mug-handle';
  mugRoot.add(handleMesh);

  // ---- 2. Glossy Warm-Chocolate Rim Drip (subtle, continuous, flush-seated) ----
  const dripMat = createCocoaDripMaterial();
  const dripConfigs = [
    { angle: 0.78, dropLen: 0.0135, width: 0.00175, wiggle: 0.00085 },
    { angle: 0.94, dropLen: 0.0068, width: 0.00135, wiggle: 0.00045 },
  ];
  for (const cfg of dripConfigs) {
    const dripMesh = new THREE.Mesh(createCocoaDripGeometry(cfg), dripMat);
    mugRoot.add(dripMesh);
  }

  // ---- 3. Hot Chocolate Liquid Surface with Upward Capillary Meniscus & Swirling Foam ----
  const cocoaGeo = createCocoaSurfaceGeometry(isMobile ? 32 : 56, isMobile ? 10 : 18);
  const cocoaMat = createCocoaMaterial(uTime, isMobile, loopT);
  const cocoaMesh = new THREE.Mesh(cocoaGeo, cocoaMat);
  cocoaMesh.name = 'cocoa-surface';
  mugRoot.add(cocoaMesh);

  // ---- 4. Soft Partially-Melted Mini Marshmallows Floating in the Hot Chocolate ----
  // Naturally clumped via liquid surface tension (Cheerios effect): cozy cluster of 3 + 2 strays,
  // varied cut-cylinder orientations (on side, tilted, partially slumped into the warm cocoa)
  const marshMat = createMarshmallowMaterial(isMobile);
  const marshSpecs = [
    // Cozy central-left trio huddled together by surface tension
    { x: -0.0075, z: 0.0065, yOff: 0.00035, rx: 0.22, ry: 0.65, rz: -0.28, s: 1.06, phase: 0.4 },
    { x: 0.0018, z: 0.0095, yOff: 0.00015, rx: -0.42, ry: 2.05, rz: 0.16, s: 0.94, phase: 1.8 },
    { x: -0.0015, z: -0.0018, yOff: 0.00050, rx: 0.15, ry: -0.95, rz: 0.34, s: 1.00, phase: 3.1 },
    // Pair of strays drifting softly toward the warm far/right meniscus rim
    { x: 0.0135, z: -0.0055, yOff: 0.00025, rx: 0.35, ry: 1.25, rz: -0.22, s: 0.90, phase: 4.5 },
    { x: -0.0175, z: -0.0075, yOff: 0.00040, rx: -0.28, ry: 2.75, rz: 0.20, s: 0.86, phase: 5.6 },
  ];
  const marshmallows = [];
  for (let i = 0; i < marshSpecs.length; i++) {
    const sp = marshSpecs[i];
    const geo = createMarshmallowGeometry(i + 1);
    const mesh = new THREE.Mesh(geo, marshMat);
    mesh.position.set(sp.x, MUG.liquidY + sp.yOff, sp.z);
    mesh.rotation.set(sp.rx, sp.ry, sp.rz);
    mesh.scale.setScalar(sp.s);
    mugRoot.add(mesh);
    marshmallows.push({ mesh, sp });
  }

  // ---- 5. Grounding on the Wooden Windowsill (Contact AO, Dual-Light Shadows, Bounce, Damp Ring) ----
  const grounding = createGrounding({ handleYaw });
  group.add(grounding);

  // ---- 6. Volumetric Curling Steam Rising Vertically from the Hot Chocolate ----
  // Counter-tilt by -slopeX so steam rises strictly along world +Y against gravity!
  const steamAnchor = new THREE.Group();
  steamAnchor.position.set(0, MUG.liquidY + 0.001, 0);
  steamAnchor.rotation.x = -slopeX;
  group.add(steamAnchor);

  // Oblique camera looks from (+0.185, +0.078, +0.495) toward the mug at (-0.228, -0.09, +0.092):
  // Vector from mug to camera in XZ is (+0.413, +0.403) -> yaw ≈ atan2(0.413, 0.403) ≈ 0.79 rad!
  const baseCameraYaw = Math.atan2(0.185 - cupX, 0.495 - cupZ);
  const steam = createSteam({ layout, isMobile, baseCameraYaw, loopT });
  steamAnchor.add(steam.group);

  // ---- 7. Subtle Pointer / Hand Breeze Interaction ----
  let lastPtrX = 0;
  let lastPtrY = 0;
  let hasPtr = false;
  const steamWorldPos = new THREE.Vector3();
  const steamScreenPos = new THREE.Vector3();

  if (!isMobile && !(loopT > 0)) {
    window.addEventListener('pointermove', (e) => {
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = -(e.clientY / window.innerHeight) * 2 + 1;
      if (hasPtr && camera) {
        const vx = nx - lastPtrX;
        const vy = ny - lastPtrY;
        // Project mid-steam plume (~11 cm above cocoa) into NDC to sense nearby hand/pointer motion
        steamWorldPos.set(cupX, cupY + MUG.liquidY + 0.11, cupZ);
        steamScreenPos.copy(steamWorldPos).project(camera);
        const dist = Math.hypot(nx - steamScreenPos.x, ny - steamScreenPos.y);
        if (dist < 0.48) {
          const prox = Math.pow(1 - dist / 0.48, 1.5);
          steam.setPointerImpulse(vx * 24.0 * prox, -vy * 14.0 * prox);
        }
      }
      lastPtrX = nx;
      lastPtrY = ny;
      hasPtr = true;
    }, { passive: true });
  }

  const snapRad = (w) => (loopT > 0 ? (Math.max(1, Math.round((w * loopT) / (Math.PI * 2))) * Math.PI * 2) / loopT : w);
  const fBob = snapRad(0.85);
  const fRock = snapRad(0.62);
  const fRz = snapRad(0.54);

  function update(t, dt) {
    uTime.value = t;
    steam.update(t, dt);

    // Subtle tranquil thermal bobbing & micro-rocking of the floating mini marshmallows
    for (let i = 0; i < marshmallows.length; i++) {
      const { mesh, sp } = marshmallows[i];
      const bob = Math.sin(t * fBob + sp.phase) * 0.00028;
      const rock = Math.cos(t * fRock + sp.phase * 1.3) * 0.028;
      mesh.position.y = MUG.liquidY + sp.yOff + bob;
      mesh.rotation.x = sp.rx + rock;
      mesh.rotation.z = sp.rz + Math.sin(t * fRz + sp.phase) * 0.022;
    }
  }

  return { group, update };
}
