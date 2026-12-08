// Lens out-of-focus rendering for the street:
//  - discBlur(): a golden-angle disc gather (uniform circle of confusion, which is physically
//    right here: everything outside is >2 m away while focus is on the glass at 0.6 m).
//  - bokeh sprites for point lights: a hard-edged disc with a faint bright rim, onion-ring
//    texture and cat's-eye clipping toward the frame edges (mechanical vignetting).
import * as THREE from 'three/webgpu';
import {
  Fn, Loop, uniform, vec2, vec3, vec4, float, uv, texture, cos, sin, sqrt, length, smoothstep, mix, max, min, clamp, abs, fract,
  instancedBufferAttribute, cameraProjectionMatrix, cameraViewMatrix, positionGeometry, varying, time, hash, dot, normalize, exp, pow, select,
} from 'three/tsl';

export const FOCUS_M = 0.62;   // focus distance (the pane)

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

// relative circle of confusion for a point at distance d with focus on the pane
const cocAt = (d) => clamp(float(1 / FOCUS_M).sub(float(1).div(max(d, 0.7))).mul(FOCUS_M), 0.15, 1.0);

/**
 * Bokeh sprites. lights: [{p:[x,y,z], c:[r,g,b], i, tw}] (tw < 0: steady).
 * u: { coc (fraction of screen height, radius), aspect, gain }
 * snow: if set, positions animate (falling flakes) and p is the spawn box sample.
 */
export function createBokeh(lights, u, { snow = false } = {}) {
  const n = lights.length;
  const pa = new Float32Array(n * 4), ca = new Float32Array(n * 4);
  lights.forEach((l, k) => { pa.set([...l.p, l.tw ?? -1], k * 4); ca.set([...l.c, l.i], k * 4); });
  const iP = instancedBufferAttribute(new THREE.InstancedBufferAttribute(pa, 4));
  const iC = instancedBufferAttribute(new THREE.InstancedBufferAttribute(ca, 4));
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending });

  const worldPos = Fn(() => {
    if (!snow) return iP.xyz;
    // falling snow: wrap inside a box, gentle sideways drift
    const ph = iP.w;
    const y = fract(ph.mul(7.31).sub(time.mul(float(0.035).add(ph.mul(0.02))))).mul(7.0).sub(2.2);
    const x = iP.x.add(sin(time.mul(0.4).add(ph.mul(40.0))).mul(0.35));
    return vec3(x, y, iP.z);
  });
  const vCenter = varying(vec2(0), 'vBokehCenter');
  const vScale = varying(float(1), 'vBokehScale');
  mat.vertexNode = Fn(() => {
    const wp = worldPos();
    const clip = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(wp, 1));
    const coc = cocAt(clip.w).mul(u.coc);
    vCenter.assign(clip.xy.div(clip.w));
    vScale.assign(coc);
    const off = positionGeometry.xy.mul(2).mul(vec2(float(1).div(u.aspect), 1)).mul(coc).mul(2);
    return vec4(clip.xy.add(off.mul(clip.w)), clip.z, clip.w);
  })();

  mat.colorNode = Fn(() => {
    const q = uv().mul(2).sub(1);
    const r = length(q);
    // cat's eye: intersect with a second disc pulled toward the frame centre
    const sc = vCenter.mul(vec2(u.aspect, 1));
    const shift = sc.mul(length(sc)).mul(0.32);
    const r2 = length(q.add(shift.mul(vec2(1, 1))));
    const aa = float(0.06);
    const disc = smoothstep(1.0, float(1).sub(aa), r).mul(smoothstep(1.0, float(1).sub(aa), r2));
    const rim = float(1).add(smoothstep(0.55, 0.97, r).mul(0.45));
    const seed = iP.w.add(iC.x.mul(3.1));
    const onion = float(1).add(sin(r.mul(23.0).add(seed.mul(17.0))).mul(0.04));
    const tw = select(iP.w.lessThan(0), float(1), sin(time.mul(float(1.1).add(iP.w.mul(1.7))).add(iP.w.mul(31.0))).mul(0.18).add(0.86));
    // light spread over a bigger disc is dimmer (energy ~ 1/area, softened)
    const spread = float(1).div(vScale.mul(vScale).mul(1.4).add(0.3));
    const col = iC.rgb.mul(iC.w).mul(u.gain).mul(snow ? 1 : tw).mul(spread);
    // faint chromatic fringe at the disc edge (purple outside / green inside), like real lenses
    const fr = smoothstep(0.86, 1.0, r).mul(0.12);
    return vec4(col.mul(disc).mul(rim).mul(onion).mul(vec3(float(1).add(fr), float(1).sub(fr), float(1).add(fr.mul(1.2)))), disc);
  })();

  const geo = new THREE.PlaneGeometry(1, 1);
  const mesh = new THREE.InstancedMesh(geo, mat, n);
  mesh.frustumCulled = false;
  return mesh;
}

/** Falling snow outside: n flakes spread in depth, faint and cool, lit a little warmer near lamps. */
export function snowLights(n = 260, seed = 3) {
  let a = seed; const r = () => ((a = (a * 1664525 + 1013904223) >>> 0) / 4294967296);
  const out = [];
  for (let k = 0; k < n; k++) {
    const z = -1.2 - Math.pow(r(), 1.6) * 11;
    out.push({ p: [(r() - 0.5) * (4 + -z * 1.4), 0, z], c: [0.75, 0.8, 0.9], i: 0.005 + r() * 0.008, tw: r() });
  }
  return out;
}
