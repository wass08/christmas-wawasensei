// GPU frost on a window pane: anisotropic phase-field solidification (Kobayashi 1993)
// with a per-grain crystal orientation field, coupled to a condensation (fog) / water layer.
//
// State per cell (vec4): phi (ice fraction 0..1), T (dimensionless temperature, latent heat
// raises it, the cold glass pulls it back to 0), fog (fine condensation 0..1), water (wet film 0..1).
//
// One solver step = 2 compute passes (aux fluxes, then the update), ping-ponged A<->B.
// Once per frame: an "env" pass (breath, finger wipe, evaporation, nucleation in fog) and an
// output pass that writes an rgba16f StorageTexture (phi, fog, water, T) for the glass shader.
import * as THREE from 'three/webgpu';
import {
  Fn, If, instancedArray, instanceIndex, uniform, float, int, vec2, vec4,
  hash, uint, atan, cos, sin, clamp, max, min, mix, smoothstep, textureStore, uvec2, exp, abs, length, dot, fract, sqrt, floor, select,
} from 'three/tsl';

export const FROST_DEFAULTS = {
  dx: 0.03, dt: 1.6e-4, tau: 3e-4, epsBar: 0.0105, delta: 0.035, K: 1.75,
  alpha: 0.9, gamma: 10.0, noise: 0.012, cool: 0.6,
  // humidity -> equilibrium temperature: dry glass grows slowly/weakly, fog drives fast growth
  teqDry: 0.62, teqFog: 1.0, teqWater: 0.92,
  grain: 46,                // orientation-grain size (cells)
};

// cheap integer-free hash on vec2 -> [0,1)
const h21 = (p) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
const h22 = (p) => fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))).mul(43758.5453123));

export function createFrost(renderer, { W, H, seed = 1, params = {} }) {
  const P = { ...FROST_DEFAULTS, ...params };
  const N = W * H;
  const bufA = instancedArray(N, 'vec4');
  const bufB = instancedArray(N, 'vec4');
  const aux = instancedArray(N, 'vec4');      // A = eps*eps'*phi_x, B = eps*eps'*phi_y, E2 = eps^2
  const orient = instancedArray(N, 'float');  // crystal axis angle per cell
  const meta = instancedArray(N, 'vec4');     // thickness, growth direction at freeze time (x, y), -

  const mkTex = () => {
    const t = new THREE.StorageTexture(W, H);
    t.type = THREE.HalfFloatType;
    t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    return t;
  };
  const tex = mkTex(), tex2 = mkTex();

  const u = {
    dt: uniform(P.dt), tau: uniform(P.tau), epsBar: uniform(P.epsBar), delta: uniform(P.delta), K: uniform(P.K),
    alpha: uniform(P.alpha), gamma: uniform(P.gamma), noise: uniform(P.noise), cool: uniform(P.cool), dx: uniform(P.dx),
    teqDry: uniform(P.teqDry), teqFog: uniform(P.teqFog), teqWater: uniform(P.teqWater), teqGrad: uniform(params.teqGrad ?? 0.1),
    seed: uniform(seed), stepSalt: uniform(0),
    // env (per frame)
    frameDt: uniform(1 / 60), time: uniform(0),
    breathPos: uniform(new THREE.Vector2(-9, -9)), breathAmt: uniform(0), breathR: uniform(0.12),
    wipeA: uniform(new THREE.Vector2(-9, -9)), wipeB: uniform(new THREE.Vector2(-9, -9)), wipeR: uniform(0.026), wipeOn: uniform(0),
    thickRate: uniform(0.09), dryGate: uniform(1), nucleate: uniform(1), fogDecay: uniform(0.12), aspect: uniform(W / H),
    // init
    edgeSeeds: uniform(params.edgeSeeds ?? 1), interiorSeeds: uniform(params.interiorSeeds ?? 0.3), centerSeed: uniform(params.centerSeed ?? 0),
    barU0: uniform(params.barU0 ?? 2), barU1: uniform(params.barU1 ?? 2),
  };

  const Wi = int(W), Hi = int(H);
  const cellXY = () => { const i = int(instanceIndex); return [i.mod(Wi), i.div(Wi)]; };
  const at = (x, y) => clamp(y, int(0), Hi.sub(1)).mul(Wi).add(clamp(x, int(0), Wi.sub(1)));
  // pane uv (0..1) of a cell centre
  const uvOf = (x, y) => vec2(float(x).add(0.5).div(W), float(y).add(0.5).div(H));

  // ---- init: orientation grains (jittered Voronoi), seeds along the edges + sparse dust ----
  const initK = Fn(() => {
    const [x, y] = cellXY();
    const p = vec2(float(x), float(y)).div(P.grain);
    const cell = floor(p);
    const best = float(1e9).toVar(), ang = float(0).toVar();
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const c = cell.add(vec2(i, j));
      const fp = c.add(h22(c.add(u.seed)).mul(0.9).add(0.05));
      const d = length(fp.sub(p));
      If(d.lessThan(best), () => { best.assign(d); ang.assign(h21(c.add(u.seed.mul(3.1))).mul(Math.PI / 3)); });
    }
    orient.element(instanceIndex).assign(ang);

    const r = h21(vec2(float(x), float(y)).add(u.seed.mul(17.0)));
    const edge = min(min(float(x), float(Wi.sub(1).sub(x))), min(float(y), float(Hi.sub(1).sub(y))));
    // edge nucleation: a ragged solid strip along the border (frost starts at the frame)
    const rag = sin(float(x).add(float(y)).mul(0.37)).mul(1.2).add(sin(float(x).sub(float(y)).mul(0.13)).mul(1.5)).add(3.0);
    const isEdge = edge.lessThan(rag.mul(u.edgeSeeds));
    // dust: discs (radius ~4 cells; smaller seeds melt from curvature) on a jittered grid
    const sp = vec2(float(x), float(y)).div(64.0);
    const sc = floor(sp);
    const sfp = sc.add(h22(sc.add(u.seed.mul(5.7))).mul(0.8).add(0.1));
    const isDust = length(sfp.sub(sp)).mul(64.0).lessThan(4.5).and(h21(sc.add(u.seed.mul(9.1))).lessThan(u.interiorSeeds));
    const isCenter = length(vec2(float(x).sub(W / 2), float(y).sub(H / 2))).lessThan(5.0).and(u.centerSeed.greaterThan(0.5));
    const ux = float(x).add(0.5).div(W);
    const isBar = ux.greaterThan(u.barU0).and(ux.lessThan(u.barU1));
    const phi = select(isEdge.or(isDust).or(isCenter).or(isBar), float(1), float(0));
    bufA.element(instanceIndex).assign(vec4(phi, 0, 0, 0));
    bufB.element(instanceIndex).assign(vec4(phi, 0, 0, 0));
  })().compute(N);

  // ---- solver pass 1: anisotropic fluxes ----
  const makeAux = (src) => Fn(() => {
    const [x, y] = cellXY();
    const pL = src.element(at(x.sub(1), y)).x, pR = src.element(at(x.add(1), y)).x;
    const pD = src.element(at(x, y.sub(1))).x, pU = src.element(at(x, y.add(1))).x;
    const inv2dx = float(0.5).div(u.dx);
    const gx = pR.sub(pL).mul(inv2dx), gy = pU.sub(pD).mul(inv2dx);
    // atan2(0,0) is NaN on some GPUs (Metal): nudge x off zero
    const th = atan(gy, select(abs(gx).lessThan(1e-7), float(1e-7), gx)).sub(orient.element(instanceIndex));
    const eps = u.epsBar.mul(float(1).add(u.delta.mul(cos(th.mul(6)))));
    const epsD = u.epsBar.mul(u.delta).mul(-6).mul(sin(th.mul(6)));
    aux.element(instanceIndex).assign(vec4(eps.mul(epsD).mul(gx), eps.mul(epsD).mul(gy), eps.mul(eps), 0));
  })().compute(N);

  // ---- solver pass 2: phase + heat update ----
  const makeStep = (src, dst, parity) => Fn(() => {
    const [x, y] = cellXY();
    const c = src.element(instanceIndex);
    const phi = c.x, T = c.y, fog = c.z, water = c.w;
    const L = src.element(at(x.sub(1), y)), R = src.element(at(x.add(1), y));
    const D = src.element(at(x, y.sub(1))), U = src.element(at(x, y.add(1)));
    const LD = src.element(at(x.sub(1), y.sub(1))), RD = src.element(at(x.add(1), y.sub(1)));
    const LU = src.element(at(x.sub(1), y.add(1))), RU = src.element(at(x.add(1), y.add(1)));
    const idx2 = float(1).div(u.dx.mul(u.dx));
    // 9-point isotropic Laplacian (kills the square-grid bias in the dendrite directions)
    const lap = (k) => L[k].add(R[k]).add(D[k]).add(U[k]).mul(4).add(LD[k].add(RD[k]).add(LU[k]).add(RU[k])).sub(c[k].mul(20)).mul(idx2).div(6);
    const lapPhi = lap('x'), lapT = lap('y');
    const inv2dx = float(0.5).div(u.dx);
    const dAdy = aux.element(at(x, y.add(1))).x.sub(aux.element(at(x, y.sub(1))).x).mul(inv2dx);
    const dBdx = aux.element(at(x.add(1), y)).y.sub(aux.element(at(x.sub(1), y)).y).mul(inv2dx);
    const E2 = aux.element(instanceIndex).z;
    // humidity sets how far below equilibrium the glass is: fog/wet -> strong driving force
    const uvy = float(y).add(0.5).div(H), uvx = float(x).add(0.5).div(W);
    const dry = u.teqDry.add(u.teqGrad.mul(float(0.5).sub(uvy))).add(u.teqGrad.mul(0.5).mul(smoothstep(0.25, 0.0, min(uvx, uvy))));
    const teq = mix(dry, u.teqFog, clamp(fog.mul(1.4), 0, 1)).max(mix(dry, u.teqWater, clamp(water.mul(2), 0, 1)));
    const m = u.alpha.div(Math.PI).mul(atan(u.gamma.mul(teq.sub(T))));
    // integer PCG hash (sin-hashes show column artefacts at large arguments)
    const rnd = hash(instanceIndex.add(uint(u.stepSalt).mul(2654435761 >>> 0)).add(uint(parity * 1013904223)).add(uint(u.seed).mul(97))).sub(0.5);
    const g = phi.mul(float(1).sub(phi));
    const gate = mix(u.dryGate, 1.0, clamp(fog.mul(2.0).add(water.mul(3.0)), 0, 1));
    const dphi = gate.mul(u.dt).div(u.tau).mul(dAdy.sub(dBdx).add(E2.mul(lapPhi)).add(g.mul(phi.sub(0.5).add(m))).add(g.mul(rnd).mul(u.noise).mul(2)));
    const phiN = clamp(phi.add(dphi), 0, 1);
    const TN = T.add(u.dt.mul(lapT)).add(u.K.mul(phiN.sub(phi))).sub(u.dt.mul(u.cool).mul(T));
    dst.element(instanceIndex).assign(vec4(phiN, TN, fog, water));
  })().compute(N);

  const auxA = makeAux(bufA), auxB = makeAux(bufB);
  const stepAB = makeStep(bufA, bufB, 0), stepBA = makeStep(bufB, bufA, 1);
  const iteration = [auxA, stepAB, auxB, stepBA];   // 2 solver steps, ends in A

  // ---- per-frame environment: breath, wipe, evaporation, nucleation in fog ----
  const envK = Fn(() => {
    const [x, y] = cellXY();
    const s = bufA.element(instanceIndex);
    const phi = s.x.toVar(), T = s.y.toVar(), fog = s.z.toVar(), water = s.w.toVar();
    const uv = uvOf(x, y);
    const asp = vec2(u.aspect, 1);
    // breath: an irregular soft blob (noise-modulated radius)
    const dB = uv.sub(u.breathPos).mul(asp);
    const ang = atan(dB.y, dB.x);
    const wob = sin(ang.mul(3).add(u.time.mul(0.7))).mul(0.12).add(sin(ang.mul(7).sub(u.time)).mul(0.06)).add(1);
    const rb = length(dB).div(u.breathR.mul(wob));
    const breath = exp(rb.mul(rb).mul(-2.2)).mul(u.breathAmt).mul(u.frameDt);
    // on clear glass breath condenses (fog); on frost the warm breath melts ice into water
    fog.assign(fog.add(breath.mul(float(1).sub(fog)).mul(float(1).sub(phi.mul(0.7))).mul(2.4)));
    const melt = clamp(breath.mul(0.9), 0, 1).mul(phi);
    phi.assign(phi.sub(melt));
    water.assign(clamp(water.add(melt.mul(0.6)), 0, 1));
    T.assign(T.add(breath.mul(0.8)));
    // finger wipe along a segment (capsule distance)
    If(u.wipeOn.greaterThan(0.5), () => {
      const pa = uv.sub(u.wipeA).mul(asp), ba = u.wipeB.sub(u.wipeA).mul(asp);
      const hseg = clamp(dot(pa, ba).div(max(dot(ba, ba), 1e-8)), 0, 1);
      const d = length(pa.sub(ba.mul(hseg))).div(u.wipeR);
      const core = smoothstep(1.0, 0.55, d);               // soft finger edge
      const rim = smoothstep(0.8, 1.05, d).mul(smoothstep(1.6, 1.05, d));
      const removed = phi.add(fog).mul(core);
      water.assign(clamp(mix(water, float(0.22), core).add(rim.mul(0.5)).add(removed.mul(0.05)), 0, 1));
      phi.assign(phi.mul(float(1).sub(core)));
      fog.assign(fog.mul(float(1).sub(core)));
      T.assign(T.mul(float(1).sub(core)));
    });
    // fog slowly evaporates; water slowly freezes/evaporates
    fog.assign(fog.mul(exp(u.fogDecay.negate().mul(u.frameDt))));
    water.assign(water.mul(exp(float(-0.02).mul(u.frameDt))));
    // spontaneous nucleation inside dense fog (frost grows out of the breath)
    // (disc seeds on a jittered grid: single-cell nuclei would melt from curvature)
    const ng = vec2(float(x), float(y)).div(22.0), nc = floor(ng);
    const tq = floor(u.time.mul(30.0));
    const nfp = nc.add(h22(nc.add(tq.mul(0.37)).add(u.seed)).mul(0.8).add(0.1));
    const nfog = smoothstep(0.3, 0.85, fog);
    const fire = h21(nc.mul(1.37).add(tq.mul(0.113)).add(u.seed.mul(2.0))).lessThan(u.nucleate.mul(0.0045));
    If(fire.and(length(nfp.sub(ng)).mul(22.0).lessThan(4.2)).and(nfog.greaterThan(0.5)), () => { phi.assign(1); T.assign(0); });
    // under the glazing bar the glass stays frozen (frost keeps growing out from it)
    If(uv.x.greaterThan(u.barU0).and(uv.x.lessThan(u.barU1)), () => { phi.assign(1); });
    bufA.element(instanceIndex).assign(vec4(phi, T, fog, water));
    // thickness: deposition thickens ice over time; wiped/melted ice loses it
    const md = meta.element(instanceIndex);
    const th = md.x, dir = md.yz;
    const thN = select(phi.greaterThan(0.5), th.add(u.frameDt.mul(u.thickRate).mul(float(1).sub(th))), th.mul(phi.mul(2.0).min(1.0)));
    // growth direction, recorded once when the cell freezes (-grad phi = outward normal)
    const gxx = bufA.element(at(x.add(1), y)).x.sub(bufA.element(at(x.sub(1), y)).x);
    const gyy = bufA.element(at(x, y.add(1))).x.sub(bufA.element(at(x, y.sub(1))).x);
    const g2 = vec2(gxx, gyy).negate();
    const unset = dot(dir, dir).lessThan(0.25);
    const newDir = select(unset.and(phi.greaterThan(0.35)).and(dot(g2, g2).greaterThan(1e-4)), g2.div(length(g2).max(1e-6)), dir);
    const dirN = select(phi.lessThan(0.15), vec2(0), newDir);
    md.assign(vec4(thN, dirN, 0));
  })().compute(N);

  const outK = Fn(() => {
    const [x, y] = cellXY();
    const s = bufA.element(instanceIndex);
    const md = meta.element(instanceIndex);
    textureStore(tex, uvec2(x, y), vec4(s.x, s.z, s.w, md.x)).toWriteOnly();
    textureStore(tex2, uvec2(x, y), vec4(md.y, md.z, s.y, 0)).toWriteOnly();
  })().compute(N);

  let salt = 0;
  return {
    W, H, tex, tex2, u, P, bufA, bufB, nodes: { stepAB, stepBA, auxA, auxB, envK, initK, iteration },
    init() { renderer.compute(initK); renderer.compute(outK); },
    /** run n solver iterations (2 steps each) */
    step(n = 1) { for (let k = 0; k < n; k++) { u.stepSalt.value = (salt = (salt + 1) % 4096); renderer.compute(iteration); } },
    env(dt, t) { u.frameDt.value = dt; u.time.value = t; renderer.compute(envK); },
    output() { renderer.compute(outK); },
  };
}
