// Plaza centrepiece: lush multi-tiered Big Christmas Tree with lights & garlands
// draped directly ON the boughs, metallic baubles, a proper bevelled 3D star,
// snow-dusted timber planter & wrapped gifts, plus a charming low plaza fence
// with glowing wrought-iron lanterns.
import * as THREE from 'three/webgpu';
import {
  vec3, float, mix, sin, pow, smoothstep, attribute, positionLocal, positionWorld,
  normalWorld, mx_noise_float,
} from 'three/tsl';
import {
  MAT_TIMBER, MAT_SNOW, MAT_ACCENT, MAT_STONE,
  makeBox, tagGeo, mergeTagged, buildFirGeometry, buildStarGeometry,
} from './geometry.js';
import { createPineMaterial } from './pines.js';

export function buildPlaza({ scene, uTime, moonDir, r, groundY, plazaPos }) {
  const [tx, tz] = plazaPos;
  const gy = groundY(tx, tz) - 0.25;
  const bigTree = new THREE.Group();
  bigTree.position.set(tx, gy, tz);

  // ---- 1. Lush bespoke 10-tier smooth drooping Alpine fir (height ~17.5 m)
  const H = 8.4; // fir unit height is 2.08 -> ~17.5 m tall
  const scaleXZ = H * 0.63;
  const firGeo = buildFirGeometry({
    tiers: 10,
    baseRadius: 0.78,
    height: 2.08,
    trunkHeight: 0.30,
    lobesBase: 9,
    droopStrength: 0.12,
    jagged: 0.14,
    seed: 101,
  });
  const tierInfo = firGeo.userData.tierInfo;
  const firMat = createPineMaterial({ uTime, moonDir, enableSway: false, isHero: true });
  const firMesh = new THREE.Mesh(firGeo, firMat);
  firMesh.scale.set(scaleXZ, H, scaleXZ);
  bigTree.add(firMesh);

  // ---- 2. Fairy lights & draped catenary garlands sitting RIGHT ON the boughs!
  // Compute exact world/local positions from `tierInfo.boughTips` scaled by (scaleXZ, H, scaleXZ)
  const bulbPositions = [];
  const bulbColors = [];
  const bulbSeeds = [];
  const bulbSizes = [];

  // Refined festive palette: mostly warm champagne-gold & amber, accented with ruby red & rich gold
  const warmPal = [
    [1.0, 0.76, 0.36], // champagne gold
    [1.0, 0.62, 0.22], // warm amber
    [1.0, 0.84, 0.52], // warm ivory-white
    [1.0, 0.70, 0.28], // honey gold
    [0.95, 0.16, 0.09], // deep ruby red accent
  ];

  const baublePositions = [];
  const baubleColors = [];
  const baublePal = [
    [0.68, 0.06, 0.05], // glossy crimson
    [0.82, 0.58, 0.18], // burnished gold
    [0.75, 0.12, 0.08], // ruby
    [0.88, 0.72, 0.34], // champagne
  ];

  const garlandPoints = []; // thin catenary wire beads between bough tips

  for (let ti = 0; ti < tierInfo.length; ti++) {
    const tier = tierInfo[ti];
    const tips = tier.boughTips;
    const nTips = tips.length;

    for (let i = 0; i < nTips; i++) {
      const a = tips[i];
      const b = tips[(i + 1) % nTips];

      const ax = a.x * scaleXZ, ay = a.y * H, az = a.z * scaleXZ;
      const bx = b.x * scaleXZ, by = b.y * H, bz = b.z * scaleXZ;

      // Place a jewel light nestled right on the outer bough tip (pushed slightly onto the foliage)
      bulbPositions.push([ax * 0.99, ay + 0.06, az * 0.99]);
      const tipCol = warmPal[(ti * 3 + i) % warmPal.length];
      bulbColors.push(tipCol);
      bulbSeeds.push(r());
      bulbSizes.push(0.095 + r() * 0.03);

      // Draped catenary fairy-light swag connecting tip a -> tip b along the tier!
      const swagCount = ti < 5 ? 4 : 3;
      for (let s = 1; s < swagCount; s++) {
        const u = s / swagCount;
        // Blend along the outer arc rather than cutting inside the tree
        const angA = Math.atan2(az, ax);
        let angB = Math.atan2(bz, bx);
        let dAng = angB - angA;
        while (dAng > Math.PI) dAng -= Math.PI * 2;
        while (dAng < -Math.PI) dAng += Math.PI * 2;
        const ang = angA + dAng * u;
        const radA = Math.hypot(ax, az), radB = Math.hypot(bx, bz);
        // Slightly inward in the valley between boughs so the garland hugs the tree silhouette!
        const valleyDip = Math.sin(u * Math.PI);
        const rad = (radA * (1 - u) + radB * u) * (1 - valleyDip * 0.12);
        const sagY = valleyDip * (0.34 - ti * 0.025);
        const py = (ay * (1 - u) + by * u) - sagY + 0.04;
        const px = Math.cos(ang) * rad;
        const pz = Math.sin(ang) * rad;

        bulbPositions.push([px, py, pz]);
        // Garlands are mostly warm champagne/gold with occasional ruby
        const c = (s === 2 && (ti + i) % 3 === 0) ? warmPal[4] : warmPal[(i + s) % 4];
        bulbColors.push(c);
        bulbSeeds.push(r());
        bulbSizes.push(0.072 + r() * 0.02);

        garlandPoints.push([px, py + 0.02, pz]);
      }

      // Glossy non-emissive Christmas bauble hanging just beneath the bough arch!
      if (ti < 8 && (i + ti) % 2 === 0) {
        const bRad = Math.hypot(ax, az) * 0.89;
        const ang = Math.atan2(az, ax) + 0.14;
        baublePositions.push([Math.cos(ang) * bRad, ay + 0.16, Math.sin(ang) * bRad]);
        baubleColors.push(baublePal[(ti + i) % baublePal.length]);
      }
    }
  }

  // Instanced fairy-light bulbs (elegant slow breathing twinkle, controlled intensity -> no white blowout!)
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), Sc = new THREE.Vector3();
  {
    const N = bulbPositions.length;
    const bGeo = new THREE.SphereGeometry(1, 7, 5);
    const cols = new Float32Array(N * 3);
    const seeds = new Float32Array(N);
    const bMat = new THREE.MeshBasicNodeMaterial();
    const bMesh = new THREE.InstancedMesh(bGeo, bMat, N);
    for (let i = 0; i < N; i++) {
      const [x, y, z] = bulbPositions[i];
      const sz = bulbSizes[i];
      M.compose(P.set(x, y, z), Q.identity(), Sc.set(sz, sz, sz));
      bMesh.setMatrixAt(i, M);
      cols.set(bulbColors[i], i * 3);
      seeds[i] = bulbSeeds[i];
    }
    bGeo.setAttribute('aCol', new THREE.InstancedBufferAttribute(cols, 3));
    bGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    const sd = attribute('aSeed', 'float');
    // Graceful slow breathing + rare soft sparkle crest (never frantic disco!)
    const breathe = sin(uTime.mul(sd.mul(0.9).add(0.55)).add(sd.mul(62.8))).mul(0.28).add(0.76);
    const sparkle = pow(sin(uTime.mul(1.7).add(sd.mul(91.3))).mul(0.5).add(0.5), 10.0).mul(0.65);
    bMat.colorNode = attribute('aCol', 'vec3').mul(breathe.add(sparkle)).mul(2.85);
    bigTree.add(bMesh);
  }

  // Instanced glossy red & gold bauble ornaments catching the warm tree light
  {
    const N = baublePositions.length;
    const oGeo = new THREE.SphereGeometry(0.16, 10, 8);
    const cols = new Float32Array(N * 3);
    const oMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.22, metalness: 0.72 });
    const oMesh = new THREE.InstancedMesh(oGeo, oMat, N);
    for (let i = 0; i < N; i++) {
      const [x, y, z] = baublePositions[i];
      M.compose(P.set(x, y, z), Q.identity(), Sc.set(1, 1, 1));
      oMesh.setMatrixAt(i, M);
      cols.set(baubleColors[i], i * 3);
    }
    oGeo.setAttribute('aCol', new THREE.InstancedBufferAttribute(cols, 3));
    oMat.colorNode = attribute('aCol', 'vec3');
    // Subtle warm bounce so baubles read as rich jewel accents even in shadow
    oMat.emissiveNode = attribute('aCol', 'vec3').mul(0.22);
    bigTree.add(oMesh);
  }

  // ---- 3. Proper 3D Bevelled 5-Pointed Glowing Star at the crown
  {
    const starY = H * 2.08 + 0.36;
    const starGeo = buildStarGeometry(0.78, 0.31, 0.24);
    const starMat = new THREE.MeshBasicNodeMaterial();
    // Bright warm gold core tapering slightly toward tips so it blooms gracefully without turning into a giant blob
    const radial = smoothstep(0.75, 0.0, positionLocal.length());
    const pulse = sin(uTime.mul(1.2)).mul(0.1).add(0.95);
    starMat.colorNode = mix(vec3(1.0, 0.72, 0.24), vec3(1.0, 0.94, 0.72), radial).mul(pulse).mul(4.6);
    const star = new THREE.Mesh(starGeo, starMat);
    star.position.y = starY;
    // Slight dark gold mounting finial rod
    const rod = new THREE.Mesh(
      new THREE.CylinderGeometry(0.04, 0.06, 0.65, 6),
      new THREE.MeshStandardNodeMaterial({ color: 0x3a2a14, roughness: 0.5, metalness: 0.6 }),
    );
    rod.position.y = starY - 0.52;
    bigTree.add(star, rod);
  }

  // ---- 4. Plaza Architecture: octagonal timber planter, wrapped gifts, low snow-capped
  //         perimeter fence posts & rails, and 6 warm wrought-iron plaza lanterns!
  const plazaStructParts = [];
  const lanternGlassParts = [];
  const lightSpills = [];

  const TIMBER = [0.11, 0.075, 0.055];
  const IRON = [0.05, 0.055, 0.065];
  const SNOW = [0.76, 0.82, 0.91];
  const STONE = [0.18, 0.18, 0.20];

  // Octagonal stone & timber planter base around the tree trunk
  const planter = new THREE.CylinderGeometry(2.15, 2.35, 0.65, 8);
  planter.translate(0, 0.32, 0);
  plazaStructParts.push(tagGeo(planter, STONE, MAT_STONE));
  const planterSnow = new THREE.CylinderGeometry(2.05, 2.18, 0.22, 8);
  planterSnow.translate(0, 0.68, 0);
  plazaStructParts.push(tagGeo(planterSnow, SNOW, MAT_SNOW));

  // Cozy festive wrapped gift boxes nestled around the tree base
  const giftSpecs = [
    [2.6, 0.45, 0.8, 0.85, 0.72, 0.85, [0.55, 0.08, 0.07], 0.3],
    [2.1, 0.35, 1.85, 0.7, 0.55, 0.65, [0.12, 0.26, 0.16], -0.4],
    [-2.4, 0.42, 1.4, 0.82, 0.68, 0.78, [0.72, 0.52, 0.18], 0.6],
    [-1.8, 0.32, 2.3, 0.62, 0.5, 0.62, [0.48, 0.08, 0.12], -0.2],
    [0.9, 0.38, 2.6, 0.76, 0.62, 0.7, [0.16, 0.22, 0.38], 0.15],
    [-2.6, 0.36, -1.2, 0.72, 0.58, 0.72, [0.62, 0.12, 0.08], 0.8],
  ];
  for (const [gx, gyBox, gz, gw, gh, gd, col, rot] of giftSpecs) {
    plazaStructParts.push(makeBox(gw, gh, gd, gx, gyBox, gz, col, MAT_ACCENT, rot));
    // Gold ribbon cross bands
    plazaStructParts.push(makeBox(gw + 0.04, gh + 0.03, 0.1, gx, gyBox, gz, [0.85, 0.68, 0.26], MAT_ACCENT, rot));
    plazaStructParts.push(makeBox(0.1, gh + 0.03, gd + 0.04, gx, gyBox, gz, [0.85, 0.68, 0.26], MAT_ACCENT, rot));
    // Light snow dusting on top
    plazaStructParts.push(makeBox(gw * 0.9, 0.06, gd * 0.9, gx, gyBox + gh * 0.5 + 0.03, gz, SNOW, MAT_SNOW, rot));
  }

  // Low decorative snow-capped wooden fence & 6 wrought-iron lantern posts around the plaza ring (radius ~6.2m)
  // Leave front entrance gap facing camera (+Z) so the plaza feels welcoming!
  const RING_R = 6.2;
  const N_POSTS = 12;
  const postPts = [];
  for (let i = 0; i < N_POSTS; i++) {
    const a = (i / N_POSTS) * Math.PI * 2;
    const px = Math.cos(a) * RING_R;
    const pz = Math.sin(a) * RING_R;
    // Local y offset matching ground slope relative to plaza center
    const py = groundY(tx + px, tz + pz) - gy - 0.15;
    postPts.push({ x: px, y: py, z: pz, a });
  }

  for (let i = 0; i < N_POSTS; i++) {
    // Omit post 3 cleanly to form a symmetrical lantern-flanked entrance facing the camera (+Z)
    if (i === 3) continue;
    const p = postPts[i];
    const next = postPts[(i + 1) % N_POSTS];
    // Open entrance spans between lantern post 2 and lantern post 4, plus narrow back gap at 8
    const isGap = (i === 2 || i === 3 || i === 8);
    const isLantern = (i % 2 === 0);

    // Timber fence post + snow cap
    plazaStructParts.push(makeBox(0.18, 1.05, 0.18, p.x, p.y + 0.52, p.z, TIMBER, MAT_TIMBER, -p.a));
    if (!isLantern) {
      plazaStructParts.push(makeBox(0.24, 0.09, 0.24, p.x, p.y + 1.08, p.z, SNOW, MAT_SNOW, -p.a));
    }

    // Horizontal rails connecting to next post (unless opening gap)
    if (!isGap) {
      const mx = (p.x + next.x) * 0.5;
      const my = (p.y + next.y) * 0.5;
      const mz = (p.z + next.z) * 0.5;
      const len = Math.hypot(next.x - p.x, next.z - p.z);
      const yaw = Math.atan2(next.x - p.x, next.z - p.z);
      plazaStructParts.push(makeBox(0.09, 0.1, len, mx, my + 0.82, mz, TIMBER, MAT_TIMBER, yaw));
      plazaStructParts.push(makeBox(0.09, 0.09, len, mx, my + 0.42, mz, TIMBER, MAT_TIMBER, yaw));
      // Snow ribbon along the top rail!
      plazaStructParts.push(makeBox(0.13, 0.075, len * 0.96, mx, my + 0.9, mz, SNOW, MAT_SNOW, yaw));
    }

    // Wrought-iron lantern post every other post (6 warm lanterns encircling the plaza!)
    if (isLantern) {
      const lh = 2.65;
      plazaStructParts.push(makeBox(0.11, lh, 0.11, p.x, p.y + lh * 0.5, p.z, IRON, MAT_TIMBER));
      // Decorative lantern base & snow-dusted peaked cap
      plazaStructParts.push(makeBox(0.32, 0.07, 0.32, p.x, p.y + lh, p.z, IRON, MAT_TIMBER));
      const cap = new THREE.ConeGeometry(0.28, 0.24, 4);
      cap.rotateY(Math.PI / 4);
      cap.translate(p.x, p.y + lh + 0.48, p.z);
      plazaStructParts.push(tagGeo(cap, IRON, MAT_TIMBER));
      const capSnow = new THREE.ConeGeometry(0.26, 0.14, 4);
      capSnow.rotateY(Math.PI / 4);
      capSnow.translate(p.x, p.y + lh + 0.54, p.z);
      plazaStructParts.push(tagGeo(capSnow, SNOW, MAT_SNOW));

      // Glowing lantern glass core
      const lg = new THREE.BoxGeometry(0.22, 0.34, 0.22);
      lg.translate(p.x, p.y + lh + 0.2, p.z);
      lanternGlassParts.push(lg.toNonIndexed());

      // Warm snow light pool under every plaza lantern!
      lightSpills.push({ x: tx + p.x, z: tz + p.z, radius: 5.5, intensity: 0.85, color: [1.0, 0.58, 0.2] });
    }
  }

  // Merge plaza structure into 1 draw call
  const plazaGeo = mergeTagged(plazaStructParts);
  const plazaMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0.05 });
  {
    const vCol = attribute('color', 'vec3');
    const aMat = attribute('aMat', 'float');
    const isSnow = smoothstep(1.5, 2.0, aMat).mul(smoothstep(2.5, 2.0, aMat));
    const n = mx_noise_float(positionWorld.mul(1.5)).mul(0.16).add(0.92);
    const up = smoothstep(0.1, 0.85, normalWorld.y);
    const snowCol = mix(vec3(0.42, 0.48, 0.62), vec3(0.66, 0.72, 0.84), up);
    plazaMat.colorNode = mix(vCol.mul(n), snowCol, isSnow);
  }
  bigTree.add(new THREE.Mesh(plazaGeo, plazaMat));

  // Merge plaza lantern glass into 1 draw call
  if (lanternGlassParts.length) {
    const lGeo = mergeTagged(lanternGlassParts.map((g) => tagGeo(g, [1, 0.64, 0.24], MAT_ACCENT)));
    const lMat = new THREE.MeshBasicNodeMaterial();
    const flick = sin(uTime.mul(2.1).add(positionWorld.x.mul(1.7))).mul(0.06).add(0.96);
    lMat.colorNode = vec3(1.0, 0.62, 0.24).mul(flick).mul(3.6);
    bigTree.add(new THREE.Mesh(lGeo, lMat));
  }

  // Hero warm point light positioned clear of the boughs over the plaza entrance to softly wash the tree, gifts & snow
  const treeLight = new THREE.PointLight(0xffa448, 16, 26, 2);
  treeLight.position.set(0, 2.2, 9.5);
  bigTree.add(treeLight);

  // Rich golden glow pool baked onto the snow around the entire plaza!
  lightSpills.push({ x: tx, z: tz, radius: 13.5, intensity: 1.35, color: [1.0, 0.60, 0.22] });

  scene.add(bigTree);
  return { bigTree, lightSpills };
}
