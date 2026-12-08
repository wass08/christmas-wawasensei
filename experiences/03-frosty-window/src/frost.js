// GPU frost on a window pane: anisotropic phase-field solidification (Kobayashi 1993)
// with sweeping large-domain hexagonal crystal orientation fields, organic clustered edge
// nucleation, and coupled breath condensation / finger-wipe water film dynamics.
import * as THREE from 'three/webgpu';
import {
  Fn, If, instancedArray, instanceIndex, uniform, float, int, vec2, vec4,
  hash, uint, atan, cos, sin, clamp, max, min, mix, smoothstep, textureStore, uvec2,
  exp, abs, length, dot, fract, floor, select,
} from 'three/tsl';

export const FROST_DEFAULTS = {
  dx: 0.027, dt: 1.25e-4, tau: 2.6e-4, epsBar: 0.0068, delta: 0.052, K: 2.85,
  alpha: 0.9, gamma: 10.0, noise: 0.24, cool: 0.64,
  teqDry: 1.36, teqFog: 1.46, teqWater: 1.30,
  grain: 115, // wide sweeping botanical crystal domains
};

const h21 = (p) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
const h22 = (p) => fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))).mul(43758.5453123));

export function createFrost(renderer, { W, H, seed = 1, params = {} }) {
  const P = { ...FROST_DEFAULTS, ...params };
  const N = W * H;
  const bufA = instancedArray(N, 'vec4');
  const bufB = instancedArray(N, 'vec4');
  const aux = instancedArray(N, 'vec4');
  const orient = instancedArray(N, 'float');
  const meta = instancedArray(N, 'vec4'); // thickness, growth direction (x, y), piecewise-constant crystal angle

  const mkTex = () => {
    const t = new THREE.StorageTexture(W, H);
    t.type = THREE.HalfFloatType;
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    return t;
  };
  const tex = mkTex();
  const tex2 = mkTex();

  const u = {
    dt: uniform(P.dt), tau: uniform(P.tau), epsBar: uniform(P.epsBar), delta: uniform(P.delta), K: uniform(P.K),
    alpha: uniform(P.alpha), gamma: uniform(P.gamma), noise: uniform(P.noise), cool: uniform(P.cool), dx: uniform(P.dx),
    teqDry: uniform(P.teqDry), teqFog: uniform(P.teqFog), teqWater: uniform(P.teqWater),
    teqGrad: uniform(params.teqGrad ?? 0.26),
    seed: uniform(seed), stepSalt: uniform(0),
    frameDt: uniform(1 / 60), time: uniform(0),
    breathPos: uniform(new THREE.Vector2(-9, -9)), breathAmt: uniform(0), breathR: uniform(0.115),
    wipeA: uniform(new THREE.Vector2(-9, -9)), wipeB: uniform(new THREE.Vector2(-9, -9)), wipeR: uniform(0.024), wipeOn: uniform(0),
    thickRate: uniform(0.08), dryGate: uniform(1), nucleate: uniform(1), fogDecay: uniform(0.11), aspect: uniform(W / H),
    edgeSeeds: uniform(params.edgeSeeds ?? 1), interiorSeeds: uniform(params.interiorSeeds ?? 0.0), centerSeed: uniform(params.centerSeed ?? 0),
    barU0: uniform(params.barU0 ?? 2), barU1: uniform(params.barU1 ?? 2),
  };

  const Wi = int(W), Hi = int(H);
  const cellXY = () => { const i = int(instanceIndex); return [i.mod(Wi), i.div(Wi)]; };
  const at = (x, y) => clamp(y, int(0), Hi.sub(1)).mul(Wi).add(clamp(x, int(0), Wi.sub(1)));
  const uvOf = (x, y) => vec2(float(x).add(0.5).div(W), float(y).add(0.5).div(H));

  // ---- init: sweeping Voronoi crystal domains + organic clustered edge nucleation ----
  const initK = Fn(() => {
    const [x, y] = cellXY();
    const p = vec2(float(x), float(y)).div(P.grain);
    const cell = floor(p);
    const best = float(1e9).toVar(), ang = float(0).toVar();
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const c = cell.add(vec2(i, j));
      const fp = c.add(h22(c.add(u.seed)).mul(0.85).add(0.075));
      const d = length(fp.sub(p));
      If(d.lessThan(best), () => { best.assign(d); ang.assign(h21(c.add(u.seed.mul(3.1))).mul(Math.PI / 3)); });
    }
    orient.element(instanceIndex).assign(ang);

    // Organic scalloped nucleation along the cold edges (creates graceful sweeping fern fans
    // radiating from cold spots instead of uniform parallel picket fences!)
    const edge = min(min(float(x), float(Wi.sub(1).sub(x))), min(float(y), float(Hi.sub(1).sub(y))));
    const sc = float(x).add(float(y).mul(1.37));
    const scallop = sin(sc.mul(0.032).add(u.seed)).mul(0.5).add(0.5)
      .mul(sin(sc.mul(0.087).sub(1.4)).mul(0.4).add(0.6));
    const rag = scallop.mul(6.5).add(sin(sc.mul(0.29)).mul(1.2)).add(1.8);
    const isEdge = edge.lessThan(rag.mul(u.edgeSeeds));

    // Optional edge-hugging dust seeds (never dead center)
    const sp = vec2(float(x), float(y)).div(68.0);
    const sc2 = floor(sp);
    const sfp = sc2.add(h22(sc2.add(u.seed.mul(5.7))).mul(0.8).add(0.1));
    const ux = float(x).add(0.5).div(W);
    const uy = float(y).add(0.5).div(H);
    const edgeZone = smoothstep(0.28, 0.05, min(min(ux, float(1).sub(ux)), min(uy, float(1).sub(uy))));
    const isDust = length(sfp.sub(sp)).mul(68.0).lessThan(4.2)
      .and(h21(sc2.add(u.seed.mul(9.1))).lessThan(u.interiorSeeds.mul(edgeZone)));
    const isCenter = length(vec2(float(x).sub(W / 2), float(y).sub(H / 2))).lessThan(5.0).and(u.centerSeed.greaterThan(0.5));

    const isBar = ux.greaterThan(u.barU0).and(ux.lessThan(u.barU1));
    const phi = select(isEdge.or(isDust).or(isCenter).or(isBar), float(1), float(0));
    bufA.element(instanceIndex).assign(vec4(phi, 0, 0, 0));
    bufB.element(instanceIndex).assign(vec4(phi, 0, 0, 0));
    meta.element(instanceIndex).assign(vec4(0, 0, 0, ang));
  })().compute(N);

  const makeAux = (src) => Fn(() => {
    const [x, y] = cellXY();
    const pL = src.element(at(x.sub(1), y)).x, pR = src.element(at(x.add(1), y)).x;
    const pD = src.element(at(x, y.sub(1))).x, pU = src.element(at(x, y.add(1))).x;
    const inv2dx = float(0.5).div(u.dx);
    const gx = pR.sub(pL).mul(inv2dx), gy = pU.sub(pD).mul(inv2dx);
    // Gentle macro curl added to crystal axis so fern plumes sweep in graceful botanical arcs!
    const curl = sin(float(x).mul(0.0045).add(float(y).mul(0.0032))).mul(0.26);
    const th = atan(gy, select(abs(gx).lessThan(1e-7), float(1e-7), gx)).sub(orient.element(instanceIndex).add(curl));
    const eps = u.epsBar.mul(float(1).add(u.delta.mul(cos(th.mul(6)))));
    const epsD = u.epsBar.mul(u.delta).mul(-6).mul(sin(th.mul(6)));
    aux.element(instanceIndex).assign(vec4(eps.mul(epsD).mul(gx), eps.mul(epsD).mul(gy), eps.mul(eps), 0));
  })().compute(N);

  const makeStep = (src, dst, parity) => Fn(() => {
    const [x, y] = cellXY();
    const c = src.element(instanceIndex);
    const phi = c.x, T = c.y, fog = c.z, water = c.w;
    const L = src.element(at(x.sub(1), y)), R = src.element(at(x.add(1), y));
    const D = src.element(at(x, y.sub(1))), U = src.element(at(x, y.add(1)));
    const LD = src.element(at(x.sub(1), y.sub(1))), RD = src.element(at(x.add(1), y.sub(1)));
    const LU = src.element(at(x.sub(1), y.add(1))), RU = src.element(at(x.add(1), y.add(1)));
    const idx2 = float(1).div(u.dx.mul(u.dx));
    const lap = (k) => L[k].add(R[k]).add(D[k]).add(U[k]).mul(4)
      .add(LD[k].add(RD[k]).add(LU[k]).add(RU[k]))
      .sub(c[k].mul(20)).mul(idx2).div(6);
    const lapPhi = lap('x'), lapT = lap('y');
    const inv2dx = float(0.5).div(u.dx);
    const dAdy = aux.element(at(x, y.add(1))).x.sub(aux.element(at(x, y.sub(1))).x).mul(inv2dx);
    const dBdx = aux.element(at(x.add(1), y)).y.sub(aux.element(at(x.sub(1), y)).y).mul(inv2dx);
    const E2 = aux.element(instanceIndex).z;

    // Asymmetric natural cold-window temperature map:
    // Coldest in the bottom-left corner, lower rail, left stile, and along the vertical muntin;
    // organic draft waves let sweeping fern fans reach far across the pane while keeping a warm breathing center.
    const uvx = float(x).add(0.5).div(W);
    const uvy = float(y).add(0.5).div(H);
    const barMid = u.barU0.add(u.barU1).mul(0.5);
    const nearLeft = smoothstep(0.54, 0.0, uvx);
    const nearBot = smoothstep(0.58, 0.0, uvy);
    const nearTop = smoothstep(0.74, 1.0, uvy).mul(0.58);
    const nearBar = smoothstep(0.32, 0.0, abs(uvx.sub(barMid))).mul(0.92);
    const cornerCold = smoothstep(0.58, 0.0, length(vec2(uvx, uvy))).mul(0.38);
    const draft = sin(uvx.mul(6.8).add(uvy.mul(4.5))).mul(0.068)
      .add(cos(uvx.mul(3.9).sub(uvy.mul(7.9))).mul(0.055));
    const coldBoost = max(max(nearLeft, nearBot), max(nearTop, nearBar)).add(cornerCold);
    const pVec = vec2(uvx.sub(0.34).mul(2.7), uvy.sub(0.60).mul(2.7));
    const pocket = exp(dot(pVec, pVec).negate());
    const dry = u.teqDry
      .add(u.teqGrad.mul(coldBoost.sub(0.22)))
      .sub(pocket.mul(u.teqGrad).mul(0.76))
      .add(draft);

    const teq = mix(dry, u.teqFog, clamp(fog.mul(1.5), 0, 1)).max(mix(dry, u.teqWater, clamp(water.mul(2.2), 0, 1)));
    const m = u.alpha.div(Math.PI).mul(atan(u.gamma.mul(teq.sub(T))));
    const rnd = hash(
      instanceIndex.add(uint(u.stepSalt).mul(2654435761 >>> 0))
        .add(uint(parity * 1013904223))
        .add(uint(u.seed).mul(97)),
    ).sub(0.5);
    const g = phi.mul(float(1).sub(phi));
    const gate = mix(u.dryGate, 1.0, clamp(fog.mul(2.2).add(water.mul(2.0)), 0, 1));
    const dphi = gate.mul(u.dt).div(u.tau).mul(
      dAdy.sub(dBdx).add(E2.mul(lapPhi)).add(g.mul(phi.sub(0.5).add(m))).add(g.mul(rnd).mul(u.noise).mul(2)),
    );
    const phiN = clamp(phi.add(dphi), 0, 1);
    const TN = T.add(u.dt.mul(lapT)).add(u.K.mul(phiN.sub(phi))).sub(u.dt.mul(u.cool).mul(T));
    dst.element(instanceIndex).assign(vec4(phiN, TN, fog, water));
  })().compute(N);

  const auxA = makeAux(bufA), auxB = makeAux(bufB);
  const stepAB = makeStep(bufA, bufB, 0), stepBA = makeStep(bufB, bufA, 1);
  const iteration = [auxA, stepAB, auxB, stepBA];

  const envK = Fn(() => {
    const [x, y] = cellXY();
    const s = bufA.element(instanceIndex);
    const phi = s.x.toVar(), T = s.y.toVar(), fog = s.z.toVar(), water = s.w.toVar();
    const uv = uvOf(x, y);
    const asp = vec2(u.aspect, 1);

    const dB = uv.sub(u.breathPos).mul(asp);
    const ang = atan(dB.y, dB.x);
    const wob = sin(ang.mul(3).add(u.time.mul(0.75))).mul(0.14)
      .add(sin(ang.mul(6).sub(u.time.mul(1.1))).mul(0.07))
      .add(cos(ang.mul(11).add(u.time.mul(0.4))).mul(0.035))
      .add(1.0);
    const rb = length(dB).div(u.breathR.mul(wob));
    const breath = exp(rb.mul(rb).mul(-2.1)).mul(u.breathAmt).mul(u.frameDt);
    fog.assign(clamp(fog.add(breath.mul(float(1).sub(fog)).mul(float(1).sub(phi.mul(0.55))).mul(2.8)), 0, 1));
    const melt = clamp(breath.mul(0.85), 0, 1).mul(phi);
    phi.assign(phi.sub(melt));
    water.assign(clamp(water.add(melt.mul(0.45)), 0, 1));
    T.assign(T.add(breath.mul(0.85)));

    If(u.wipeOn.greaterThan(0.5), () => {
      const pa = uv.sub(u.wipeA).mul(asp), ba = u.wipeB.sub(u.wipeA).mul(asp);
      const tRaw = dot(pa, ba).div(max(dot(ba, ba), 1e-8));
      const hseg = clamp(tRaw, 0, 1);
      const d = length(pa.sub(ba.mul(hseg))).div(u.wipeR);
      const core = smoothstep(1.0, 0.42, d);
      // Deposit water meniscus ONLY on the left/right lateral sides of the finger stroke (never stamping cap arcs across the trail!)
      const sideMask = smoothstep(-0.02, 0.06, tRaw).mul(smoothstep(1.02, 0.94, tRaw));
      const rim = smoothstep(0.80, 1.06, d).mul(smoothstep(1.48, 1.06, d)).mul(sideMask);
      const wipedW = mix(water, float(0.08), core);
      water.assign(clamp(max(wipedW, rim.mul(0.24)), 0, 1));
      phi.assign(phi.mul(float(1).sub(core)));
      fog.assign(fog.mul(float(1).sub(core)));
      T.assign(T.mul(float(1).sub(core)));
    });

    fog.assign(fog.mul(exp(u.fogDecay.negate().mul(u.frameDt))));
    water.assign(water.mul(exp(float(-0.022).mul(u.frameDt))));

    const ng = vec2(float(x), float(y)).div(24.0), nc = floor(ng);
    const tq = floor(u.time.mul(30.0));
    const nfp = nc.add(h22(nc.add(tq.mul(0.37)).add(u.seed)).mul(0.8).add(0.1));
    const nfog = smoothstep(0.32, 0.85, fog);
    const fire = h21(nc.mul(1.37).add(tq.mul(0.113)).add(u.seed.mul(2.0))).lessThan(u.nucleate.mul(0.0042));
    If(fire.and(length(nfp.sub(ng)).mul(24.0).lessThan(4.0)).and(nfog.greaterThan(0.5)), () => {
      phi.assign(1);
      T.assign(0);
    });

    If(uv.x.greaterThan(u.barU0).and(uv.x.lessThan(u.barU1)), () => { phi.assign(1); });
    bufA.element(instanceIndex).assign(vec4(phi, T, fog, water));

    const md = meta.element(instanceIndex);
    const th = md.x, dir = md.yz;
    const thN = select(
      phi.greaterThan(0.5),
      th.add(u.frameDt.mul(u.thickRate).mul(float(1).sub(th))),
      th.mul(phi.mul(2.0).min(1.0)),
    );
    const gxx = bufA.element(at(x.add(1), y)).x.sub(bufA.element(at(x.sub(1), y)).x);
    const gyy = bufA.element(at(x, y.add(1))).x.sub(bufA.element(at(x, y.sub(1))).x);
    const g2 = vec2(gxx, gyy).negate();
    const unset = dot(dir, dir).lessThan(0.25);
    const newDir = select(
      unset.and(phi.greaterThan(0.35)).and(dot(g2, g2).greaterThan(1e-4)),
      g2.div(length(g2).max(1e-6)),
      dir,
    );
    const dirN = select(phi.lessThan(0.15), vec2(0), newDir);
    md.assign(vec4(thN, dirN, orient.element(instanceIndex)));
  })().compute(N);

  const outK = Fn(() => {
    const [x, y] = cellXY();
    const s = bufA.element(instanceIndex);
    const md = meta.element(instanceIndex);
    textureStore(tex, uvec2(x, y), vec4(s.x, s.z, s.w, md.x)).toWriteOnly();
    textureStore(tex2, uvec2(x, y), vec4(md.y, md.z, s.y, md.w)).toWriteOnly();
  })().compute(N);

  let salt = 0;
  return {
    W, H, tex, tex2, u, P, bufA, bufB, nodes: { stepAB, stepBA, auxA, auxB, envK, initK, iteration },
    init() { renderer.compute(initK); renderer.compute(outK); },
    step(n = 1) {
      for (let k = 0; k < n; k++) {
        u.stepSalt.value = (salt = (salt + 1) % 4096);
        renderer.compute(iteration);
      }
    },
    env(dt, t) { u.frameDt.value = dt; u.time.value = t; renderer.compute(envK); },
    output() { renderer.compute(outK); },
  };
}
