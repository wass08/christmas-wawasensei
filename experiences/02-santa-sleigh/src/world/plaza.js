// Plaza centrepiece: lush multi-tiered Big Christmas Tree with lights & garlands
// draped directly ON the boughs, metallic baubles, a proper bevelled 3D star,
// snow-dusted timber planter & wrapped gifts, plus a charming low plaza fence
// with glowing wrought-iron lanterns.
import * as THREE from 'three/webgpu';
import {
  vec3, float, mix, sin, pow, smoothstep, step, floor, fract, abs,
  attribute, positionLocal, positionWorld, normalWorld, mx_noise_float,
} from 'three/tsl';
import {
  MAT_TIMBER, MAT_SNOW, MAT_ACCENT, MAT_STONE,
  makeBox, tagGeo, mergeTagged, buildFirGeometry, buildStarGeometry,
} from './geometry.js';
import { createPineMaterial } from './pines.js';
import { rad as lrad, cyc as lcyc } from '../loopNodes.js';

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
  const bulbInfo = []; // [normY, normAngle, seed, tierNorm]
  const bulbSizes = [];

  // Rich festive palette: luminance-balanced so ruby red, emerald, gold & sapphire read vividly at 60m!
  const festivePal = [
    [1.0, 0.78, 0.36], // champagne gold
    [1.36, 0.16, 0.10], // Christmas ruby red
    [1.0, 0.62, 0.20], // warm amber
    [0.15, 1.08, 0.30], // festive emerald green
    [1.0, 0.84, 0.50], // warm ivory-white
    [1.12, 0.76, 0.22], // burnished gold
    [0.28, 0.62, 1.35], // subtle winter sapphire
  ];

  const baublePositions = [];
  const baubleColors = [];
  const baublePal = [
    [0.78, 0.06, 0.05], // glossy crimson
    [0.88, 0.64, 0.18], // burnished gold
    [0.08, 0.44, 0.18], // glossy emerald
    [0.75, 0.12, 0.08], // ruby
    [0.90, 0.74, 0.36], // champagne
  ];

  const minBulbY = tierInfo[0].yBot * H;
  const maxBulbY = H * 2.04;
  const normYOf = (py) => Math.max(0, Math.min(1, (py - minBulbY) / Math.max(0.1, maxBulbY - minBulbY)));
  const normAngOf = (px, pz) => ((Math.atan2(pz, px) / (Math.PI * 2)) + 1) % 1;

  for (let ti = 0; ti < tierInfo.length; ti++) {
    const tier = tierInfo[ti];
    const tips = tier.boughTips;
    const nTips = tips.length;
    const tierNorm = ti / Math.max(1, tierInfo.length - 1);

    for (let i = 0; i < nTips; i++) {
      const a = tips[i];
      const b = tips[(i + 1) % nTips];

      const ax = a.x * scaleXZ, ay = a.y * H, az = a.z * scaleXZ;
      const bx = b.x * scaleXZ, by = b.y * H, bz = b.z * scaleXZ;

      // Jewel light nestled on outer bough tip (sized cleanly to read from 50-68m default view!)
      const tipX = ax * 0.99, tipY = ay + 0.06, tipZ = az * 0.99;
      bulbPositions.push([tipX, tipY, tipZ]);
      const tipCol = festivePal[(ti * 2 + i) % festivePal.length];
      bulbColors.push(tipCol);
      bulbInfo.push([normYOf(tipY), normAngOf(tipX, tipZ), r(), tierNorm]);
      bulbSizes.push(0.122 + r() * 0.026);

      // Draped catenary fairy-light swag connecting tip a -> tip b along the tier!
      const swagCount = ti < 5 ? 5 : 4;
      for (let s = 1; s < swagCount; s++) {
        const u = s / swagCount;
        const angA = Math.atan2(az, ax);
        let angB = Math.atan2(bz, bx);
        let dAng = angB - angA;
        while (dAng > Math.PI) dAng -= Math.PI * 2;
        while (dAng < -Math.PI) dAng += Math.PI * 2;
        const ang = angA + dAng * u;
        const radA = Math.hypot(ax, az), radB = Math.hypot(bx, bz);
        const valleyDip = Math.sin(u * Math.PI);
        const rad = (radA * (1 - u) + radB * u) * (1 - valleyDip * 0.11);
        const sagY = valleyDip * (0.34 - ti * 0.025);
        const py = (ay * (1 - u) + by * u) - sagY + 0.05;
        const px = Math.cos(ang) * rad;
        const pz = Math.sin(ang) * rad;

        bulbPositions.push([px, py, pz]);
        // Mostly warm champagne/gold with festive red, emerald, and rare sapphire accents
        const pick = (s === 2 && (ti + i) % 3 === 0)
          ? festivePal[1]
          : (s === 3 && (ti + i) % 4 === 0)
            ? festivePal[3]
            : (s === 1 && (ti + i) % 7 === 0)
              ? festivePal[6]
              : festivePal[(i + s) % 3 === 0 ? 0 : ((i + s) % 3 === 1 ? 2 : 4)];
        bulbColors.push(pick);
        bulbInfo.push([normYOf(py), normAngOf(px, pz), r(), tierNorm]);
        bulbSizes.push(0.098 + r() * 0.022);
      }

      // Glossy metallic Christmas bauble hanging beneath bough arch
      if (ti < 8 && (i + ti) % 2 === 0) {
        const bRad = Math.hypot(ax, az) * 0.90;
        const ang = Math.atan2(az, ax) + 0.14;
        baublePositions.push([Math.cos(ang) * bRad, ay + 0.16, Math.sin(ang) * bRad]);
        baubleColors.push(baublePal[(ti + i) % baublePal.length]);
      }
    }
  }

  // Instanced animated fairy-light bulbs: 4 elegant GPU light programs cycling every 10s with smooth cross-fades:
  //   0: Slow spiral wave rising up the tree
  //   1: Gentle colour cascade top -> bottom
  //   2: Soft sparkle shimmer
  //   3: Warm steady breathing
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), Sc = new THREE.Vector3();
  {
    const N = bulbPositions.length;
    const bGeo = new THREE.SphereGeometry(1, 7, 5);
    const cols = new Float32Array(N * 3);
    const info = new Float32Array(N * 4);
    const bMat = new THREE.MeshBasicNodeMaterial();
    const bMesh = new THREE.InstancedMesh(bGeo, bMat, N);
    for (let i = 0; i < N; i++) {
      const [x, y, z] = bulbPositions[i];
      const sz = bulbSizes[i];
      M.compose(P.set(x, y, z), Q.identity(), Sc.set(sz, sz, sz));
      bMesh.setMatrixAt(i, M);
      cols.set(bulbColors[i], i * 3);
      info.set(bulbInfo[i], i * 4);
    }
    bGeo.setAttribute('aCol', new THREE.InstancedBufferAttribute(cols, 3));
    bGeo.setAttribute('aTreeInfo', new THREE.InstancedBufferAttribute(info, 4));

    const aCol = attribute('aCol', 'vec3');
    const aInfo = attribute('aTreeInfo', 'vec4');
    const normY = aInfo.x;
    const normAng = aInfo.y;
    const sd = aInfo.z;

    // 40s full cycle = 4 programs x 10s each, with smooth 1.8s cross-fade at the end of each slot
    const cyclePhase = fract(uTime.mul(lcyc(1 / 40))).mul(4.0);
    const seg = floor(cyclePhase);
    const segF = fract(cyclePhase);
    const fade = smoothstep(0.82, 1.0, segF);
    const oneMinusFade = float(1.0).sub(fade);

    const s0 = step(seg, 0.5);
    const s1 = step(0.5, seg).mul(step(seg, 1.5));
    const s2 = step(1.5, seg).mul(step(seg, 2.5));
    const s3 = step(2.5, seg);

    const w0 = s0.mul(oneMinusFade).add(s3.mul(fade));
    const w1 = s1.mul(oneMinusFade).add(s0.mul(fade));
    const w2 = s2.mul(oneMinusFade).add(s1.mul(fade));
    const w3 = s3.mul(oneMinusFade).add(s2.mul(fade));

    // Program 0: Slow spiral wave rising up the tree (rich warm gold wave preserving jewel bulb hues)
    const helix = fract(normY.mul(2.1).sub(normAng).sub(uTime.mul(lcyc(0.28))));
    const helixDist = abs(helix.sub(0.5));
    const spiralBand = smoothstep(0.27, 0.0, helixDist);
    const spiralCol = mix(aCol.mul(0.52), mix(aCol, vec3(1.0, 0.80, 0.34), 0.38).mul(1.78), spiralBand);

    // Program 1: Gentle festive colour cascade top -> bottom (gold -> ruby -> emerald -> sapphire -> gold)
    const cascPhase = fract(normY.mul(1.15).add(uTime.mul(lcyc(0.22))));
    const cGold = vec3(1.12, 0.76, 0.22);
    const cRuby = vec3(1.36, 0.15, 0.09);
    const cEmerald = vec3(0.14, 1.08, 0.30);
    const cSapphire = vec3(0.28, 0.62, 1.35);
    let cascHue = mix(cGold, cRuby, smoothstep(0.08, 0.26, cascPhase));
    cascHue = mix(cascHue, cEmerald, smoothstep(0.34, 0.52, cascPhase));
    cascHue = mix(cascHue, cSapphire, smoothstep(0.60, 0.76, cascPhase));
    cascHue = mix(cascHue, cGold, smoothstep(0.84, 0.98, cascPhase));
    const cascPulse = sin(cascPhase.mul(12.566)).mul(0.22).add(1.06);
    const cascadeCol = mix(aCol, cascHue, 0.82).mul(cascPulse);

    // Program 2: Soft sparkle shimmer (champagne starlight glints dancing over warm jewel base)
    const sp1 = pow(sin(uTime.mul(lrad(3.1)).add(sd.mul(97.3))).mul(0.5).add(0.5), 8.0);
    const sp2 = pow(sin(uTime.mul(lrad(2.0)).add(sd.mul(53.1)).add(normY.mul(8.0))).mul(0.5).add(0.5), 10.0);
    const shimmerCol = aCol.mul(0.55).add(mix(aCol, vec3(1.0, 0.92, 0.68), 0.68).mul(sp1.add(sp2).mul(1.85)));

    // Program 3: Warm steady breathing (classic cozy golden-champagne & ruby tide)
    const breath = sin(uTime.mul(lrad(0.9)).sub(normY.mul(1.5))).mul(0.22).add(0.96);
    const warmCol = mix(aCol, vec3(1.0, 0.72, 0.30), 0.34).mul(breath).mul(1.12);

    const blended = spiralCol.mul(w0)
      .add(cascadeCol.mul(w1))
      .add(shimmerCol.mul(w2))
      .add(warmCol.mul(w3));

    // Balanced emissive multiplier so colours stay saturated and bloom softly without clipping to white
    bMat.colorNode = blended.mul(2.15);
    bigTree.add(bMesh);
  }

  // Instanced glossy red, gold & emerald bauble ornaments catching the warm tree light
  {
    const N = baublePositions.length;
    const oGeo = new THREE.SphereGeometry(0.18, 10, 8);
    const cols = new Float32Array(N * 3);
    const oMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.20, metalness: 0.74 });
    const oMesh = new THREE.InstancedMesh(oGeo, oMat, N);
    for (let i = 0; i < N; i++) {
      const [x, y, z] = baublePositions[i];
      M.compose(P.set(x, y, z), Q.identity(), Sc.set(1, 1, 1));
      oMesh.setMatrixAt(i, M);
      cols.set(baubleColors[i], i * 3);
    }
    oGeo.setAttribute('aCol', new THREE.InstancedBufferAttribute(cols, 3));
    oMat.colorNode = attribute('aCol', 'vec3');
    oMat.emissiveNode = attribute('aCol', 'vec3').mul(0.28);
    bigTree.add(oMesh);
  }

  // ---- 3. Proper 3D Bevelled 5-Pointed Glowing Star at the crown + soft bloom-driven starlight rays
  {
    const starY = H * 2.08 + 0.38;
    const starGeo = buildStarGeometry(0.84, 0.33, 0.25);
    const starMat = new THREE.MeshBasicNodeMaterial();
    // Bright warm gold core tapering slightly toward tips so it blooms gracefully without turning into a giant blob
    const radial = smoothstep(0.80, 0.0, positionLocal.length());
    const pulse = sin(uTime.mul(lrad(1.15))).mul(0.14).add(0.96);
    starMat.colorNode = mix(vec3(1.0, 0.68, 0.18), vec3(1.0, 0.92, 0.62), radial).mul(pulse).mul(3.35);
    const star = new THREE.Mesh(starGeo, starMat);
    star.position.y = starY;

    // Delicate 3D starlight rays (bloom-driven, soft taper to zero at tips — no big flares!)
    const rayParts = [];
    const addRay = (dirVec, len, width) => {
      const d = dirVec.clone().normalize();
      const cone = new THREE.ConeGeometry(width, len, 4);
      cone.translate(0, len * 0.5, 0);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
      const m = new THREE.Matrix4().makeRotationFromQuaternion(q);
      cone.applyMatrix4(m);
      rayParts.push(tagGeo(cone, [1, 1, 1], MAT_ACCENT));
    };
    // 6 cardinal + 8 subtle diagonal rays in 3D so soft starlight rays read from any angle
    const mainLen = 2.65, diagLen = 1.78;
    addRay(new THREE.Vector3(0, 1, 0), mainLen, 0.105);
    addRay(new THREE.Vector3(0, -1, 0), mainLen * 0.82, 0.09);
    addRay(new THREE.Vector3(1, 0, 0), mainLen, 0.105);
    addRay(new THREE.Vector3(-1, 0, 0), mainLen, 0.105);
    addRay(new THREE.Vector3(0, 0, 1), mainLen * 0.85, 0.09);
    addRay(new THREE.Vector3(0, 0, -1), mainLen * 0.85, 0.09);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        addRay(new THREE.Vector3(sx, sy, 0.2), diagLen, 0.068);
        addRay(new THREE.Vector3(sx * 0.25, sy, sx), diagLen * 0.85, 0.06);
      }
    }
    const rayGeo = mergeTagged(rayParts);
    const rayMat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const rDist = positionLocal.length();
    const rFade = pow(smoothstep(mainLen, 0.18, rDist), 2.1);
    const rayPulse = sin(uTime.mul(lrad(1.15)).sub(0.35)).mul(0.20).add(0.88);
    rayMat.colorNode = vec3(1.0, 0.82, 0.36).mul(rFade).mul(rayPulse).mul(2.15);
    rayMat.opacityNode = rFade.mul(0.62);
    const starRays = new THREE.Mesh(rayGeo, rayMat);
    starRays.position.y = starY;

    // Slight dark gold mounting finial rod
    const rod = new THREE.Mesh(
      new THREE.CylinderGeometry(0.04, 0.06, 0.65, 6),
      new THREE.MeshStandardNodeMaterial({ color: 0x3a2a14, roughness: 0.5, metalness: 0.6 }),
    );
    rod.position.y = starY - 0.52;
    bigTree.add(star, starRays, rod);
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
    const flick = sin(uTime.mul(lrad(2.1)).add(positionWorld.x.mul(1.7))).mul(0.06).add(0.96);
    lMat.colorNode = vec3(1.0, 0.62, 0.24).mul(flick).mul(3.6);
    bigTree.add(new THREE.Mesh(lGeo, lMat));
  }

  // Hero warm point light positioned clear of the boughs over the plaza entrance to softly wash the tree, gifts & snow
  const treeLight = new THREE.PointLight(0xffa448, 17, 26, 2);
  treeLight.position.set(0, 2.4, 9.5);
  bigTree.add(treeLight);

  // Rich golden glow pool baked onto the snow around the entire plaza!
  lightSpills.push({ x: tx, z: tz, radius: 13.5, intensity: 1.35, color: [1.0, 0.60, 0.22] });

  scene.add(bigTree);
  const update = (t) => {
    // Gentle synchronized breathing of the plaza tree fill light
    treeLight.intensity = 16.5 + Math.sin(t * lrad(0.9)) * 3.0;
  };
  return { bigTree, lightSpills, update };
}
