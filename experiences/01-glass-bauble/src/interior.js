import * as THREE from 'three/webgpu';
import { createSnowHeightFn, buildSnow, uSnowShake, uSloshX, uSloshZ, uSloshR } from './interior/snow.js';
import { rad, cyc as cyc_, LIGHT_HOLD, LIGHT_CYCLE_RATE } from './loop.js';
import { buildFirTree, uLightShake, uLightTime, uTreeBend } from './interior/tree.js';
import { buildGiftsAndProps } from './interior/gifts.js';
import { getVillageLayout, buildVillage, uSmokeTime, uSmokeShake } from './interior/village.js';
import { smoothstep } from './interior/utils.js';

/**
 * Heirloom miniature winter snow-globe diorama living inside the glass bauble.
 * Coordinate frame: ornament-local, glass centre at origin, usable interior radius RI.
 * Contract used by main.js:
 *   buildInterior({ RI }) -> { group, snowHeight(x, z), update(t, dt) }
 *   snowHeight(x, z) returns the snow surface height for falling snow particles.
 */
export function buildInterior({ RI = 0.95 } = {}) {
  const interior = new THREE.Group();

  // 1. Coordinate diorama layout & snow height field
  const layout = getVillageLayout();
  const snowHeight = createSnowHeightFn({
    RI,
    cottagePos: layout.cottagePos,
    pathPoints: layout.pathPoints
  });

  // 2. Build gifts, vintage sled, candy canes & loose capped baubles
  const giftsRes = buildGiftsAndProps({ snowHeight });

  // 3. Build storybook lit alpine cottage, street lantern & rustic fence
  const villageRes = buildVillage({ snowHeight, layout });

  // 4. Resolve baby pine sapling ground heights & build hero procedural fir tree
  const resolvedSaplings = layout.saplings.map((s) => ({
    ...s,
    y: snowHeight(s.x, s.z)
  }));
  const treeBaseY = snowHeight(0, 0) - 0.025;
  const treeRes = buildFirTree({
    baseY: treeBaseY,
    treeHeight: 0.835,
    baseRadius: 0.355,
    saplings: resolvedSaplings
  });

  // 5. Collect contact AO discs, snow piles & warm light bounce pools for the snow surface
  const aoDiscs = [
    // Deep soft canopy shadow directly beneath the central fir tree
    { x: 0, z: 0, r: 0.34, strength: 0.56 },
    { x: 0, z: 0, r: 0.14, strength: 0.32 },
    ...giftsRes.footprints,
    ...villageRes.footprints,
    ...resolvedSaplings.map((s) => ({ x: s.x, z: s.z, r: s.radius * 1.15, strength: 0.42 }))
  ];

  const snowPiles = [
    ...giftsRes.snowPiles,
    ...villageRes.snowPiles,
    ...resolvedSaplings.map((s) => ({ x: s.x, z: s.z, r: s.radius * 0.55, h: 0.006, w: 0.024 }))
  ];

  const warmSpots = [
    // Soft warm glow cast onto the snow beneath the lit tree
    { x: 0.04, z: 0.10, r: 0.32, color: [0.12, 0.06, 0.01], strength: 0.24 },
    ...villageRes.warmSpots
  ];

  // 6. Build sculpted snow ground & packed frosted lower snow bowl
  const snowGroup = buildSnow({
    RI,
    snowHeight,
    aoDiscs,
    snowPiles,
    warmSpots,
    lanternPos: layout.lanternPos,
    cottagePos: layout.cottagePos
  });

  interior.add(snowGroup);
  interior.add(treeRes.group);
  interior.add(giftsRes.group);
  interior.add(villageRes.group);

  // 7. Balanced miniature interior lights (3 soft, physically motivated point lights)
  const warmTreeLight = new THREE.PointLight(0xffc682, 0.64, 1.65, 1.6);
  warmTreeLight.position.set(0.06, 0.16, 0.36);
  interior.add(warmTreeLight);

  const lanternCottageLight = new THREE.PointLight(0xff9a44, 0.48, 1.25, 2);
  lanternCottageLight.position.set(-0.46, -0.14, 0.12);
  interior.add(lanternCottageLight);

  const festiveRedLight = new THREE.PointLight(0xff2c20, 0.32, 1.25, 2);
  festiveRedLight.position.set(0.34, -0.16, 0.24);
  interior.add(festiveRedLight);

  // 8. Per-frame animation hook
  const star = treeRes.star;
  const starBaseY = treeRes.starBaseY;
  const starTipWeight = Math.pow(Math.min(1.15, (starBaseY - treeBaseY) / treeRes.treeHeight), 1.85);
  const cWarmIncand = new THREE.Color(0xffc682);
  const cWarmGold = new THREE.Color(0xffa03c);
  const cWarmRuby = new THREE.Color(0xff5228);

  // Edge slosh: damped springs chasing the "level" surface for the current effective
  // gravity (gravity minus the ornament's acceleration, in the ornament frame).
  const slosh = { x: 0, z: 0, r: 0, vx: 0, vz: 0, vr: 0 };
  const RIM_R = 0.86, MAX_TILT = 0.075, MAX_BOB = 0.03;

  // Elastic tree sway: damped 2D inertial bend driven by accLocal (tip max ~2.6 cm on hard yank)
  const treeBend = { x: 0, z: 0, vx: 0, vz: 0 };
  const MAX_BEND = 0.026;

  function stepSlosh(dt, g, a) {
    if (!g || !dt) return;
    const ex = g.x - a.x, ey = Math.min(-1, g.y - a.y), ez = g.z - a.z;   // effective gravity
    const gain = 0.6;                                                     // snow is thicker than water
    const tx = THREE.MathUtils.clamp((-ex / ey) * RIM_R * gain, -MAX_TILT, MAX_TILT);
    const tz = THREE.MathUtils.clamp((-ez / ey) * RIM_R * gain, -MAX_TILT, MAX_TILT);
    const K = 30, C = 2.4, KR = 55, CR = 3.0;
    const sub = Math.max(1, Math.ceil(dt / (1 / 240))), h = dt / sub;
    for (let i = 0; i < sub; i++) {
      slosh.vx += (K * (tx - slosh.x) - C * slosh.vx) * h;
      slosh.vz += (K * (tz - slosh.z) - C * slosh.vz) * h;
      slosh.vr += (-KR * slosh.r - CR * slosh.vr - a.y * 0.035) * h;
      slosh.x += slosh.vx * h; slosh.z += slosh.vz * h; slosh.r += slosh.vr * h;
    }
    // soft saturation (no hard stops) so big shakes still look fluid
    const sat = (v, m) => m * Math.tanh(v / m);
    uSloshX.value = sat(slosh.x, MAX_TILT * 1.3);
    uSloshZ.value = sat(slosh.z, MAX_TILT * 1.3);
    uSloshR.value = sat(slosh.r, MAX_BOB);
  }

  function stepTreeBend(dt, a) {
    if (!dt) return;
    const ax = a ? a.x : 0;
    const az = a ? a.z : 0;
    const KB = 340, CB = 9.0, GAIN = 0.32;
    const sub = Math.max(1, Math.ceil(dt / (1 / 240))), h = dt / sub;
    for (let i = 0; i < sub; i++) {
      treeBend.vx += (-KB * treeBend.x - CB * treeBend.vx - ax * GAIN) * h;
      treeBend.vz += (-KB * treeBend.z - CB * treeBend.vz - az * GAIN) * h;
      treeBend.x += treeBend.vx * h;
      treeBend.z += treeBend.vz * h;
    }
    const bx = MAX_BEND * Math.tanh(treeBend.x / MAX_BEND);
    const bz = MAX_BEND * Math.tanh(treeBend.z / MAX_BEND);
    uTreeBend.value.set(bx, bz);
  }

  // Exact JS mirror of tree.js's 4-program 28s light-show cross-fade weights
  const fractJS = (v) => v - Math.floor(v);
  function updateTreeLights(t, shake) {
    const cyc = LIGHT_HOLD === null ? fractJS(t * LIGHT_CYCLE_RATE) * 4.0 : LIGHT_HOLD;
    const wOf = (k) => {
      const d = Math.abs(fractJS((cyc - (k + 0.5) + 2.0) / 4.0) * 4.0 - 2.0);
      return smoothstep(0.62, 0.38, d);
    };
    const wA = wOf(0), wB = wOf(1), wC = wOf(2), wD = wOf(3);
    const wSum = Math.max(0.001, wA + wB + wC + wD);
    const nA = wA / wSum, nB = wB / wSum, nC = wC / wSum, nD = wD / wSum;
    const shk = THREE.MathUtils.clamp(shake / 3.0, 0.0, 1.0);

    // Program A (Chase): warm light gently orbits outside the canopy skirt following the ascending comets
    const chaseAng = t * rad(2.1);
    const chaseX = Math.cos(chaseAng) * 0.39;
    const chaseZ = Math.sin(chaseAng) * 0.39;
    const chaseY = 0.04 + Math.sin(t * rad(1.15)) * 0.14;
    const chaseI = 0.66 + 0.12 * Math.sin(t * rad(3.45));

    // Program B (Twinkle): steady cozy front-mid warm glow with gentle incandescent sparkle
    const twX = 0.06, twY = 0.12, twZ = 0.37;
    const twI = 0.62 + 0.08 * Math.sin(t * rad(4.3)) + 0.04 * Math.sin(t * rad(8.9) + 1.2);

    // Program C (Rise): light sweeps smoothly bottom -> top keeping clear of the outer needles
    const rise = fractJS(t * cyc_(0.28));
    const riseX = 0.05, riseZ = 0.42 - rise * 0.14;
    const riseY = treeBaseY + 0.09 + rise * (treeRes.treeHeight - 0.12);
    const riseI = 0.56 + 0.28 * Math.sin(rise * Math.PI);

    // Program D (Alternate): warm gold / crimson counter-phase breathing
    const breathe = 0.5 + 0.5 * Math.sin(t * rad(2.4));
    const altX = 0.06, altY = 0.11, altZ = 0.37;
    const altI = 0.52 + 0.28 * breathe;

    warmTreeLight.position.set(
      chaseX * nA + twX * nB + riseX * nC + altX * nD,
      chaseY * nA + twY * nB + riseY * nC + altY * nD,
      chaseZ * nA + twZ * nB + riseZ * nC + altZ * nD
    );

    const shakeFlash = shk * (0.22 + 0.20 * (0.5 + 0.5 * Math.sin(t * rad(25.0))));
    warmTreeLight.intensity = chaseI * nA + twI * nB + riseI * nC + altI * nD + shakeFlash;

    // Subtle warm colour shift during Alternate (gold <-> warm amber) without going disco
    warmTreeLight.color.copy(cWarmIncand).lerp(cWarmGold, nD * (0.35 + 0.45 * (1 - breathe)));
    if (shk > 0.05) warmTreeLight.color.lerp(cWarmIncand, shk * 0.35);

    // Festive red fill gently breathes in counter-phase during Alternate & pulses slightly on shake
    const redBase = 0.28 + 0.04 * Math.sin(t * rad(1.9));
    const redAlt = 0.20 + 0.26 * (1.0 - breathe);
    festiveRedLight.intensity = THREE.MathUtils.lerp(redBase, redAlt, nD) + shk * 0.14;
    festiveRedLight.color.copy(cWarmRuby).lerp(cWarmGold, nD * breathe * 0.25);
  }

  function update(t, dt, { shake = 0, gLocal = null, accLocal = null } = {}) {
    stepSlosh(dt, gLocal, accLocal);
    stepTreeBend(dt, accLocal);
    uLightTime.value = t;
    uSmokeTime.value = t;
    uSnowShake.value = shake;
    uLightShake.value = shake;
    uSmokeShake.value = shake;
    updateTreeLights(t, shake);

    if (star) {
      const bx = uTreeBend.value.x;
      const bz = uTreeBend.value.y;
      star.position.set(
        bx * starTipWeight,
        starBaseY - 0.45 * (bx * bx + bz * bz) * starTipWeight,
        bz * starTipWeight
      );
      star.rotation.y = Math.sin(t * rad(0.72)) * 0.26;
      star.rotation.z = -bx * 2.1;
      star.rotation.x = bz * 2.1;
    }
    // Gentle living candlelight breathing from cottage & street lantern
    lanternCottageLight.intensity = 0.48 + 0.04 * Math.sin(t * rad(3.6)) + 0.02 * Math.sin(t * rad(7.8) + 1.1);
  }

  return { group: interior, snowHeight, update, slosh };
}
