// Sky, moon, layered fog and falling snow (TSL).
import * as THREE from 'three/webgpu';
import {
  uniform, vec2, vec3, vec4, float, mix, smoothstep, length, exp, positionWorld, positionLocal,
  mx_noise_float, uv, attribute, fract, sin, clamp, max, pow, hash, Fn,
} from 'three/tsl';

const fbm = (p) => {
  let v = mx_noise_float(p).mul(0.5);
  v = v.add(mx_noise_float(p.mul(2.03).add(vec3(17.1, 3.3, 1.7))).mul(0.25));
  v = v.add(mx_noise_float(p.mul(4.11).add(vec3(-5.2, 9.1, 4.4))).mul(0.125));
  v = v.add(mx_noise_float(p.mul(8.27).add(vec3(2.9, -7.7, 8.8))).mul(0.0625));
  return v; // ~[-0.9, 0.9]
};

export function createAtmosphere({ uTime, uHalf, uMoon, order }) {
  const unlit = (o = {}) => new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, ...o });
  const quad = new THREE.PlaneGeometry(1, 1);

  // world coords normalised by half height (round moon, aspect-independent noise scale)
  const P = positionWorld.xy;
  const ny = P.y.div(uHalf.y);                   // -1 bottom .. 1 top
  const toMoon = length(P.sub(uMoon.xy));
  const R = uMoon.z;

  // moonlight factor shared by fog layers
  const moonGlow = exp(toMoon.div(R).mul(-0.55)).mul(0.9).add(exp(toMoon.div(R).mul(-1.6)).mul(0.6));
  const village = exp(ny.add(1.0).mul(-2.6));    // warm uplight from the village
  const fogTint = (bright) => vec3(0.36, 0.42, 0.54).mul(bright)
    .add(vec3(0.95, 0.9, 0.78).mul(moonGlow).mul(0.55))
    .add(vec3(1.0, 0.5, 0.22).mul(village).mul(0.5));

  // ------------------------------------------------------------------ sky
  // everything is in the transparent list so renderOrder alone sets the layering
  const sky = unlit({ transparent: true });
  {
    const t = clamp(ny.mul(0.5).add(0.5), 0, 1);
    let col = mix(vec3(0.16, 0.19, 0.26), vec3(0.055, 0.085, 0.15), smoothstep(0.0, 0.55, t));
    col = mix(col, vec3(0.018, 0.03, 0.065), smoothstep(0.45, 1.0, t));
    col = col.add(vec3(0.85, 0.42, 0.18).mul(village).mul(0.38));
    // stars (fade toward the horizon, hidden by fog)
    const cell = P.mul(9.0).floor();
    const h = hash(cell.x.add(cell.y.mul(157.0)));
    const sp = fract(P.mul(9.0)).sub(0.5);
    const star = smoothstep(0.08, 0.0, length(sp)).mul(smoothstep(0.985, 1.0, h)).mul(smoothstep(-0.1, 0.6, ny));
    col = col.add(vec3(0.8, 0.85, 1.0).mul(star).mul(sin(uTime.mul(h.mul(5.0).add(1.0)).add(h.mul(90.0))).mul(0.3).add(0.7)));
    // moon disc with soft maria, and a big halo
    const d = toMoon.div(R);
    const maria = fbm(vec3(P.sub(uMoon.xy).mul(2.2), 3.0)).mul(0.5).add(0.5);
    const disc = smoothstep(1.0, 0.985, d);
    const moonCol = mix(vec3(1.0, 0.97, 0.88), vec3(0.78, 0.76, 0.72), smoothstep(0.45, 0.75, maria)).mul(1.15);
    col = mix(col, moonCol, disc);
    col = col.add(vec3(0.75, 0.78, 0.85).mul(exp(d.mul(-1.2)).mul(0.28).add(exp(d.mul(-4.0)).mul(0.25))).mul(float(1).sub(disc)));
    // far fog bands (slow), thicker toward the horizon; they veil the moon a little
    const q = vec3(P.x.mul(0.22).add(uTime.mul(0.012)), P.y.mul(0.55), uTime.mul(0.01));
    const f = smoothstep(-0.15, 0.55, fbm(q.mul(1.0)));
    const dens = mix(0.85, 0.35, smoothstep(-0.8, 0.8, ny));
    col = mix(col, fogTint(0.55), f.mul(dens).mul(0.75));
    sky.colorNode = col;
  }
  const skyMesh = new THREE.Mesh(quad, sky);
  skyMesh.renderOrder = order.sky; skyMesh.frustumCulled = false;

  // ------------------------------------------------------------------ fog sheets
  // Transparent wisp layers at different parallax speeds, used between village layers
  // and in front of the sleigh (so the team flies through cloud).
  const sheet = ({ scale, speed, lo, hi, alpha, yFade, ro, seed }) => {
    const m = unlit({ transparent: true });
    const q = vec3(P.x.mul(scale.x).add(uTime.mul(speed)), P.y.mul(scale.y), uTime.mul(0.02).add(seed));
    const n = fbm(q);
    const a = smoothstep(lo, hi, n).mul(alpha).mul(yFade(ny));
    m.colorNode = fogTint(0.7);
    m.opacityNode = clamp(a, 0, 1);
    const mesh = new THREE.Mesh(quad, m);
    mesh.renderOrder = ro; mesh.frustumCulled = false;
    return mesh;
  };
  const sheets = [
    // ground mist hugging the far village
    sheet({ scale: { x: 0.35, y: 1.6 }, speed: 0.03, lo: -0.35, hi: 0.4, alpha: 0.55, yFade: (y) => smoothstep(0.05, -0.55, y).mul(smoothstep(-1.1, -0.75, y)), ro: order.mistFar, seed: 1.3 }),
    // mist in front of the mid village
    sheet({ scale: { x: 0.45, y: 2.0 }, speed: 0.05, lo: -0.1, hi: 0.6, alpha: 0.28, yFade: (y) => smoothstep(-0.45, -0.85, y), ro: order.mistMid, seed: 7.1 }),
    // sky wisps in front of the team
    sheet({ scale: { x: 0.28, y: 0.9 }, speed: 0.09, lo: 0.22, hi: 0.75, alpha: 0.34, yFade: (y) => smoothstep(-0.9, -0.3, y), ro: order.fogFront, seed: 4.2 }),
  ];

  // ------------------------------------------------------------------ snow
  const N = 520;
  const snowGeo = new THREE.PlaneGeometry(1, 1);
  const seeds = new Float32Array(N * 4);
  for (let i = 0; i < N * 4; i++) seeds[i] = Math.random();
  snowGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  const snowMat = unlit({ transparent: true });
  const sd = attribute('aSeed', 'vec4');
  const depth = sd.z;                               // 0 far .. 1 near
  const size = mix(0.012, 0.055, pow(depth, 2.2));
  const fall = mix(0.18, 0.7, depth);
  const span = uHalf.add(0.3);
  const sx = fract(sd.x.add(uTime.mul(mix(0.004, 0.018, depth))).add(sin(uTime.mul(0.6).add(sd.w.mul(40.0))).mul(0.006))).mul(2.0).sub(1.0).mul(span.x);
  const sy = fract(sd.y.sub(uTime.mul(fall).div(span.y.mul(2.0)))).mul(2.0).sub(1.0).mul(span.y);
  snowMat.positionNode = positionLocal.mul(size).add(vec3(sx, sy, 0));
  const r = length(uv().sub(0.5));
  snowMat.colorNode = vec3(0.85, 0.88, 0.95).mul(mix(0.6, 1.1, depth));
  snowMat.opacityNode = smoothstep(0.5, 0.1, r).mul(mix(0.35, 0.8, depth));
  const snow = new THREE.InstancedMesh(snowGeo, snowMat, N);
  snow.renderOrder = order.snow; snow.frustumCulled = false;

  const meshes = [skyMesh, ...sheets];
  const resize = (halfW, halfH) => meshes.forEach((m) => m.scale.set(halfW * 2 + 0.2, halfH * 2 + 0.2, 1));
  return { group: [skyMesh, ...sheets, snow], resize };
}
