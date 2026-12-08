// Photographic f/1.4-f/1.8 lens out-of-focus rendering for the winter night street:
//  - discBlur(): golden-angle disc gather with highlight-preserving energy weighting
//  - bokeh sprites: physically varied CoC by depth & bulb size, spherical-aberration bright rim,
//    concentric onion-ring bokeh texture, swirly cat's-eye optical vignetting toward frame corners,
//    and longitudinal chromatic edge fringe.
import * as THREE from 'three/webgpu';
import {
  Fn, Loop, vec2, vec3, vec4, float, uv, texture, cos, sin, sqrt, length, smoothstep,
  mix, max, clamp, fract, instancedBufferAttribute, cameraProjectionMatrix, cameraViewMatrix,
  positionGeometry, varying, time, dot, select, pow,
} from 'three/tsl';

export const FOCUS_M = 0.55; // focus plane sits on the frosted window pane (~0.55 m)

/** Golden-angle disc gather of `tex` (THREE.Texture) with radius `rad` (vec2 uv units). */
export function discBlur(tex, rad, taps = 64) {
  return Fn(() => {
    const acc = vec3(0).toVar();
    const st = uv();
    Loop(taps, ({ i }) => {
      const fi = float(i).add(0.5);
      const a = fi.mul(2.39996323);
      const r = sqrt(fi.div(taps));
      acc.addAssign(texture(tex, st.add(vec2(cos(a), sin(a)).mul(r).mul(rad))).rgb);
    });
    return vec4(acc.div(taps), 1);
  })();
}

// Thin-lens circle of confusion as a function of view-space depth d (focus at FOCUS_M).
// Smoothly grows from tiny near the glass (d ~ 0.8m) to large at mid/far distance,
// while slight depth-size decay keeps very distant town lights smaller and atmospheric.
const cocAt = (d) => {
  const defocus = clamp(float(1 / FOCUS_M).sub(float(1).div(max(d, 0.65))).mul(FOCUS_M), 0.10, 1.0);
  const farSoft = mix(float(1.0), float(0.62), smoothstep(10.0, 36.0, d));
  return defocus.mul(farSoft);
};

/**
 * Photographic Bokeh sprites.
 * lights: [{ p:[x,y,z], c:[r,g,b], i:intensity, s?:sizeScale, tw?:phase (<0 steady) }]
 * u: { coc (fraction of screen height, radius), aspect, gain }
 */
export function createBokeh(lights, u, { snow = false } = {}) {
  const n = lights.length;
  const pa = new Float32Array(n * 4);
  const ca = new Float32Array(n * 4);
  const sa = new Float32Array(n * 2); // x = sizeScale, y = random seed
  lights.forEach((l, k) => {
    pa.set([...l.p, l.tw ?? -1], k * 4);
    ca.set([...l.c, l.i], k * 4);
    sa.set([l.s ?? 1.0, ((k * 0.6180339) % 1)], k * 2);
  });

  const iP = instancedBufferAttribute(new THREE.InstancedBufferAttribute(pa, 4));
  const iC = instancedBufferAttribute(new THREE.InstancedBufferAttribute(ca, 4));
  const iS = instancedBufferAttribute(new THREE.InstancedBufferAttribute(sa, 2));
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const worldPos = Fn(() => {
    if (!snow) return iP.xyz;
    // Layered falling snow drifting gently in winter air
    const ph = iP.w;
    const speed = float(0.032).add(ph.mul(0.026));
    const y = fract(ph.mul(7.31).sub(time.mul(speed))).mul(7.5).sub(2.4);
    const sway = sin(time.mul(float(0.35).add(ph.mul(0.3))).add(ph.mul(41.0))).mul(0.28);
    const x = iP.x.add(sway);
    return vec3(x, y, iP.z);
  });

  const vCenter = varying(vec2(0), 'vBokehCenter');
  const vScale = varying(float(1), 'vBokehScale');
  const vDepth = varying(float(1), 'vBokehDepth');

  mat.vertexNode = Fn(() => {
    const wp = worldPos();
    const clip = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(wp, 1));
    const coc = cocAt(clip.w).mul(u.coc).mul(iS.x);
    vCenter.assign(clip.xy.div(max(clip.w, 0.001)));
    vScale.assign(coc);
    vDepth.assign(clip.w);
    const off = positionGeometry.xy.mul(2).mul(vec2(float(1).div(u.aspect), 1)).mul(coc).mul(2);
    return vec4(clip.xy.add(off.mul(clip.w)), clip.z, clip.w);
  })();

  mat.colorNode = Fn(() => {
    const q = uv().mul(2).sub(1);
    const r = length(q);

    // Authentic cat's-eye / swirly mechanical vignetting toward frame corners
    const sc = vCenter.mul(vec2(u.aspect.mul(0.78), 1.0));
    const radLen = length(sc);
    const shift = sc.mul(radLen).mul(0.44);
    const r2 = length(q.add(shift));

    // Screen-space aware silky-smooth optical edge (no harsh sticker rim or pixel stepping)
    const minAA = float(snow ? 0.32 : 0.135);
    const aa = max(minAA, float(0.0036).div(max(vScale, 0.002)));
    const disc = smoothstep(1.0, float(1).sub(aa), r).mul(smoothstep(1.0, float(1).sub(aa), r2));

    // Spherical aberration bright outer ring + soft luminous center (reads as real glowing glass bulbs)
    const rim = float(0.80).add(smoothstep(0.55, 0.92, r).mul(0.38)).sub(smoothstep(0.92, 1.0, r).mul(0.28));
    const coreGlow = float(1.0).add(smoothstep(0.55, 0.0, r).mul(snow ? 0.0 : 0.18));
    const seed = iS.y.add(iC.x.mul(2.7));
    const onion = float(1.0).add(sin(r.mul(26.0).add(seed.mul(19.0))).mul(snow ? 0.0 : 0.032));

    const tw = select(
      iP.w.lessThan(0),
      float(1),
      sin(time.mul(float(1.2).add(iP.w.mul(1.8))).add(iP.w.mul(37.0))).mul(0.16).add(0.88),
    );

    const spread = float(1.0).div(vScale.mul(vScale).mul(240.0).add(0.45));
    const col = iC.rgb.mul(iC.w).mul(u.gain).mul(snow ? 1.0 : tw).mul(spread);

    // Subtle longitudinal chromatic aberration fringe at disc boundary
    const fr = smoothstep(0.82, 0.99, r).mul(snow ? 0.02 : 0.10);
    const caTint = vec3(float(1).add(fr.mul(1.0)), float(1).sub(fr.mul(0.75)), float(1).add(fr.mul(0.85)));

    const out = col.mul(disc).mul(rim).mul(coreGlow).mul(onion).mul(caTint);
    return vec4(out, disc);
  })();

  const geo = new THREE.PlaneGeometry(1, 1);
  const mesh = new THREE.InstancedMesh(geo, mat, n);
  mesh.frustumCulled = false;
  return mesh;
}

/** Multi-depth falling snow outside: near crisp flakes near the pane + mid/far lamp-lit bokeh snow. */
export function snowLights(n = 280, seed = 5) {
  let a = seed;
  const r = () => ((a = (a * 1664525 + 1013904223) >>> 0) / 4294967296);
  const out = [];
  for (let k = 0; k < n; k++) {
    // 25% close to the window (z = -0.8..-2.2m, smaller crisp flakes), 75% mid-distance drifting snow
    const near = k < n * 0.22;
    const z = near ? (-0.9 - r() * 1.6) : (-2.5 - Math.pow(r(), 1.5) * 11.5);
    // Center X distribution along the oblique camera sightline (x ≈ -0.45 * -z)
    const xCenter = z * 0.45;
    const spreadX = 2.8 + (-z) * 1.4;
    const x = xCenter + (r() - 0.5) * spreadX;
    const warmCatch = r() < 0.30; // some flakes drift through a warm streetlamp pool!
    const c = warmCatch ? [0.95, 0.76, 0.52] : [0.64, 0.76, 0.96];
    const i = near ? (0.028 + r() * 0.032) : (0.008 + r() * 0.018);
    const s = near ? (0.34 + r() * 0.28) : (0.38 + r() * 0.44);
    out.push({ p: [x, 0, z], c, i, s, tw: r() });
  }
  return out;
}
