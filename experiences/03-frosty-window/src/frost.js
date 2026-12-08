// GPU frost on a window pane: fine anisotropic phase-field solidification (Kobayashi 1993)
// with sweeping curved botanical hexagonal crystal domains, discrete multi-scale edge nucleation,
// tapering feathery fronds, and coupled breath condensation / finger-wipe water film dynamics.
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, instancedArray, instanceIndex, uniform, float, int, vec2, vec4,
  hash, uint, atan, cos, sin, clamp, max, min, mix, smoothstep, textureStore, uvec2,
  exp, abs, length, dot, fract, floor, select, storage,
} from 'three/tsl';

export const FROST_DEFAULTS = {
  dx: 0.0265, dt: 1.40e-4, tau: 1.38e-4, epsBar: 0.0039, delta: 0.064, K: 3.35,
  alpha: 0.9, gamma: 10.0, noise: 0.62, cool: 0.44,
  teqDry: 1.40, teqFog: 1.52, teqWater: 1.26,
  grain: 126,
  liveStepScale: 0.55,
};

const h21 = (p) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
const h22 = (p) => fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))).mul(43758.5453123));
const vnoise = (p) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  const a = h21(i);
  const b = h21(i.add(vec2(1.0, 0.0)));
  const c = h21(i.add(vec2(0.0, 1.0)));
  const d = h21(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
};

export function createFrost(renderer, { W, H, seed = 1, params = {}, enableSnapshot = false }) {
  const P = { ...FROST_DEFAULTS, ...params };
  const N = W * H;
  const bufA = instancedArray(N, 'vec4');
  const bufB = instancedArray(N, 'vec4');
  const aux = instancedArray(N, 'vec4');
  const orient = instancedArray(N, 'float');
  const meta = instancedArray(N, 'vec4'); // thickness, growth direction (x, y), crystal lattice angle
  const veilArr = instancedArray(N, 'vec2'); // x = live hoarfrost veil (0..1), y = natural thickness map

  // Optional frost0 snapshot buffers for seamless ?loop=T playback (allocated only in loop mode)
  const snapBufA = enableSnapshot ? instancedArray(N, 'vec4') : null;
  const snapMeta = enableSnapshot ? instancedArray(N, 'vec4') : null;
  const snapVeil = enableSnapshot ? instancedArray(N, 'vec2') : null;

  // Dynamic water-drop trail carving buffers (filled only when drops are actively running!)
  const MAX_DROP_TRAILS = 32;
  const dropSegsData = new Float32Array(MAX_DROP_TRAILS * 4);
  const dropMetaData = new Float32Array(MAX_DROP_TRAILS * 4);
  const dropSegsAttr = new THREE.StorageBufferAttribute(dropSegsData, 4);
  const dropMetaAttr = new THREE.StorageBufferAttribute(dropMetaData, 4);
  const dropSegs = storage(dropSegsAttr, 'vec4', MAX_DROP_TRAILS);
  const dropMeta = storage(dropMetaAttr, 'vec4', MAX_DROP_TRAILS);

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
  const tex3 = mkTex();

  const u = {
    dt: uniform(P.dt), tau: uniform(P.tau), epsBar: uniform(P.epsBar), delta: uniform(P.delta), K: uniform(P.K),
    alpha: uniform(P.alpha), gamma: uniform(P.gamma), noise: uniform(P.noise), cool: uniform(P.cool), dx: uniform(P.dx),
    teqDry: uniform(P.teqDry), teqFog: uniform(P.teqFog), teqWater: uniform(P.teqWater),
    teqGrad: uniform(params.teqGrad ?? 0.30),
    seed: uniform(seed), stepSalt: uniform(0),
    frameDt: uniform(1 / 60), time: uniform(0),
    breathPos: uniform(new THREE.Vector2(-9, -9)), breathAmt: uniform(0), breathR: uniform(0.102),
    wipeA: uniform(new THREE.Vector2(-9, -9)), wipeB: uniform(new THREE.Vector2(-9, -9)), wipeR: uniform(0.0175), wipeOn: uniform(0),
    thickRate: uniform(0.065), dryGate: uniform(1), nucleate: uniform(1), fogDecay: uniform(0.028), aspect: uniform(W / H),
    edgeSeeds: uniform(params.edgeSeeds ?? 1), interiorSeeds: uniform(params.interiorSeeds ?? 0.04), centerSeed: uniform(params.centerSeed ?? 0), fullMode: uniform(params.fullMode ?? 0),
    barU0: uniform(params.barU0 ?? 2), barU1: uniform(params.barU1 ?? 2),
    dropTrailCount: uniform(0, 'int'),
    loopRegrow: uniform(0),
    snapBlend: uniform(0),
  };

  const Wi = int(W), Hi = int(H);
  const cellXY = () => { const i = int(instanceIndex); return [i.mod(Wi), i.div(Wi)]; };
  const at = (x, y) => clamp(y, int(0), Hi.sub(1)).mul(Wi).add(clamp(x, int(0), Wi.sub(1)));
  const uvOf = (x, y) => vec2(float(x).add(0.5).div(W), float(y).add(0.5).div(H));

  // ---- init: sweeping botanical crystal domains + organic clustered edge nucleation ----
  const initK = Fn(() => {
    const [x, y] = cellXY();
    const ux = float(x).add(0.5).div(W);
    const uy = float(y).add(0.5).div(H);

    // Sweeping Voronoi crystal orientation domains (gently domain-warped for organic curved growth)
    const warp = vec2(
      sin(uy.mul(5.2).add(ux.mul(2.1)).add(u.seed)).mul(0.32),
      cos(ux.mul(4.7).sub(uy.mul(2.6)).add(u.seed.mul(1.7))).mul(0.32),
    ).mul(u.fullMode);
    const p = vec2(float(x), float(y)).div(P.grain).add(warp);
    const cell = floor(p);
    const best = float(1e9).toVar(), ang = float(0).toVar();
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const c = cell.add(vec2(i, j));
      const fp = c.add(h22(c.add(u.seed)).mul(0.84).add(0.08));
      const d = length(fp.sub(p));
      If(d.lessThan(best), () => { best.assign(d); ang.assign(h21(c.add(u.seed.mul(3.1))).mul(Math.PI / 3)); });
    }
    orient.element(instanceIndex).assign(ang);

    const edgeL = float(x);
    const edgeR = float(Wi.sub(1).sub(x));
    const edgeB = float(y);
    const edgeT = float(Hi.sub(1).sub(y));
    const edge = min(min(edgeL, edgeR), min(edgeB, edgeT));

    // Thin cold-putty rime rim + organic spaced nucleation clusters so sweeping fans radiate at varied angles.
    // In full mode, break up the continuous edge rim into organic corner/pocket clusters so the edges
    // never look like a uniform sawtooth row of short white teeth!
    const sc = ux.mul(42.0).add(uy.mul(56.0));
    const wave = sin(sc.add(u.seed)).mul(0.5).add(0.5)
      .mul(sin(sc.mul(2.13).sub(1.1)).mul(0.45).add(0.55));
    const barMid = u.barU0.add(u.barU1).mul(0.5);
    const edgeClusterWave = sin(ux.mul(11.5).add(uy.mul(9.2)).add(u.seed)).mul(0.5).add(0.5)
      .mul(cos(ux.mul(5.3).sub(uy.mul(14.1)).add(0.8)).mul(0.45).add(0.55));
    const nearAnyCorner = smoothstep(0.24, 0.0, length(vec2(ux, uy)))
      .max(smoothstep(0.20, 0.0, length(vec2(ux.sub(barMid), uy))))
      .max(smoothstep(0.20, 0.0, length(vec2(ux, float(1.0).sub(uy)))))
      .max(smoothstep(0.18, 0.0, length(vec2(ux.sub(barMid), float(1.0).sub(uy)))));
    const fullEdgeGate = smoothstep(0.26, 0.62, edgeClusterWave.add(nearAnyCorner.mul(0.65)));
    const rimScale = mix(float(1.0), fullEdgeGate.mul(0.85), u.fullMode);
    const thinRim = edge.lessThan(wave.mul(2.4).add(1.0).mul(u.edgeSeeds).mul(rimScale));

    const seedStep = float(Math.max(18, Math.round(W * 0.018)));
    const ex = float(x).div(seedStep);
    const ey = float(y).div(seedStep);
    const cx = floor(ex), cy = floor(ey);
    const rx = h21(vec2(cx, float(1.7)).add(u.seed));
    const ry = h21(vec2(float(3.3), cy).add(u.seed));
    const seedThresh = mix(float(0.16), float(0.46), u.fullMode);
    const botSeed = edgeB.lessThan(float(3.0).add(rx.mul(4.5)))
      .and(abs(fract(ex).sub(rx.mul(0.6).add(0.2))).mul(seedStep).lessThan(2.5))
      .and(rx.greaterThan(seedThresh.sub(nearAnyCorner.mul(0.28))));
    const leftSeed = edgeL.lessThan(float(3.0).add(ry.mul(4.5)))
      .and(abs(fract(ey).sub(ry.mul(0.6).add(0.2))).mul(seedStep).lessThan(2.5))
      .and(ry.greaterThan(seedThresh.sub(nearAnyCorner.mul(0.28))));
    const rightSeed = edgeR.lessThan(float(3.0).add(ry.mul(4.2)))
      .and(abs(fract(ey).sub(ry.mul(0.6).add(0.2))).mul(seedStep).lessThan(2.4))
      .and(ry.greaterThan(mix(float(0.22), float(0.52), u.fullMode)));
    const topSeed = edgeT.lessThan(float(2.4).add(rx.mul(3.5)))
      .and(abs(fract(ex).sub(rx.mul(0.6).add(0.2))).mul(seedStep).lessThan(2.2))
      .and(rx.greaterThan(mix(float(0.26), float(0.58), u.fullMode).sub(nearAnyCorner.mul(0.25))));

    // Subtle edge-hugging secondary crystal stars very close to the cold sash/muntin
    const dustScale = float(Math.max(54, Math.round(W * 0.048)));
    const sp = vec2(float(x), float(y)).div(dustScale);
    const sc2 = floor(sp);
    const sfp = sc2.add(h22(sc2.add(u.seed.mul(5.7))).mul(0.76).add(0.12));
    const dToEdge = min(min(ux, uy), min(float(1).sub(uy).mul(1.5), abs(ux.sub(barMid)).mul(1.4)));
    const edgeZone = smoothstep(0.12, 0.025, dToEdge);
    const isDust = length(sfp.sub(sp)).mul(dustScale).lessThan(2.2)
      .and(h21(sc2.add(u.seed.mul(9.1))).lessThan(u.interiorSeeds.mul(edgeZone)));

    // Full pane: NO floating interior sticker nuclei — all crystal fronds grow organically from the
    // cold frame edges, corners, and muntin and feather out into the thin frozen-condensation veil!
    const isFull = u.fullMode.greaterThan(99.0);
    const isCenter = length(vec2(float(x).sub(W / 2), float(y).sub(H / 2))).lessThan(4.0).and(u.centerSeed.greaterThan(0.5));

    const isBar = ux.greaterThan(u.barU0).and(ux.lessThan(u.barU1))
      .and(mix(float(1.0), smoothstep(0.22, 0.58, sin(uy.mul(13.0).add(u.seed)).mul(0.5).add(0.5).add(nearAnyCorner.mul(0.6))), u.fullMode).greaterThan(0.35));
    const isEdge = thinRim.or(botSeed).or(leftSeed).or(rightSeed).or(topSeed);
    const phi = select(isEdge.or(isDust).or(isCenter).or(isBar).or(isFull), float(1), float(0));
    bufA.element(instanceIndex).assign(vec4(phi, 0, 0, 0));
    bufB.element(instanceIndex).assign(vec4(phi, 0, 0, 0));
    meta.element(instanceIndex).assign(vec4(0, 0, 0, ang));

    // Continuous frozen-condensation / hoarfrost veil field (100% coverage in full mode, 0 in edge mode):
    // Thin, luminous, finely frosted condensation across the center pane so lights glow softly
    // through it, thickening organically toward the cold bottom rail, sash edges, muntin & corners.
    const vBot = smoothstep(0.50, 0.0, uy).mul(0.42).add(smoothstep(0.15, 0.0, uy).mul(0.30));
    const vLeft = smoothstep(0.28, 0.0, ux).mul(0.24).add(smoothstep(0.08, 0.0, ux).mul(0.18));
    const vTop = smoothstep(0.78, 1.0, uy).mul(0.16);
    const vBar = smoothstep(0.13, 0.0, abs(ux.sub(barMid))).mul(0.24);
    const vCornerBL = smoothstep(0.54, 0.0, length(vec2(ux, uy))).mul(0.30);
    const vCornerBR = smoothstep(0.44, 0.0, length(vec2(ux.sub(barMid).mul(1.2), uy))).mul(0.22);
    const vEdgeCold = max(max(vBot, vLeft), max(vTop, vBar)).add(vCornerBL).add(vCornerBR);

    const wux = ux.add(sin(uy.mul(4.6).add(u.seed)).mul(0.075));
    const wuy = uy.add(cos(ux.mul(3.9).sub(u.seed)).mul(0.075));
    const cloud1 = sin(wux.mul(4.8).add(wuy.mul(2.9)).add(0.6)).mul(0.5).add(0.5);
    const cloud2 = cos(wux.mul(9.2).sub(wuy.mul(6.4)).add(1.9)).mul(0.5).add(0.5);
    const cloud3 = sin(wux.mul(18.5).add(wuy.mul(13.2)).sub(0.4)).mul(0.5).add(0.5);
    const streak = sin(ux.mul(24.0).add(sin(uy.mul(4.2)).mul(2.3)).add(u.seed)).mul(0.5).add(0.5);
    const vCloud = cloud1.mul(0.46).add(cloud2.mul(0.26).add(cloud3.mul(0.15)).add(streak.mul(0.13)));

    const veilBase = clamp(float(0.11).add(vCloud.mul(0.36)).add(vEdgeCold), 0.13, 1.0);
    const veilInit = select(u.fullMode.greaterThan(0.5), veilBase, float(0.0));
    veilArr.element(instanceIndex).assign(vec2(veilInit, veilBase));
  })().compute(N);

  const makeAux = (src) => Fn(() => {
    const [x, y] = cellXY();
    const pL = src.element(at(x.sub(1), y)).x, pR = src.element(at(x.add(1), y)).x;
    const pD = src.element(at(x, y.sub(1))).x, pU = src.element(at(x, y.add(1))).x;
    const inv2dx = float(0.5).div(u.dx);
    const gx = pR.sub(pL).mul(inv2dx), gy = pU.sub(pD).mul(inv2dx);
    // Graceful sweeping botanical arcs across the pane (matched identically in glass.js!)
    const ux = float(x).add(0.5).div(W);
    const uy = float(y).add(0.5).div(H);
    const curl = sin(ux.mul(6.8).add(uy.mul(4.9))).mul(mix(0.28, 0.38, u.fullMode))
      .add(cos(ux.mul(3.8).sub(uy.mul(6.4))).mul(mix(0.15, 0.22, u.fullMode)));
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
    // Dramatic sweeping cold plumes arching far up from the bottom-left corner, lower-left rail,
    // top-left corner, and vertical muntin — alternating tall sweeping fern plumes with shorter
    // delicate sprigs and a warm open viewing window in the upper-middle pane!
    const uvx = float(x).add(0.5).div(W);
    const uvy = float(y).add(0.5).div(H);
    const barMid = u.barU0.add(u.barU1).mul(0.5);
    const nearLeft = smoothstep(0.46, 0.0, uvx).mul(0.95);
    const nearBot = smoothstep(0.54, 0.0, uvy).mul(0.92);
    const nearTop = smoothstep(0.74, 1.0, uvy).mul(0.66);
    const nearBar = smoothstep(0.30, 0.0, abs(uvx.sub(barMid))).mul(0.96);
    // Strong asymmetric corner plumes (bottom-left sweeps high & diagonally across the pane!)
    const cornerBL = smoothstep(0.72, 0.0, length(vec2(uvx.mul(1.05), uvy.mul(1.18)))).mul(0.58);
    const cornerTL = smoothstep(0.56, 0.0, length(vec2(uvx.mul(1.15), float(1.0).sub(uvy).mul(1.15)))).mul(0.46);
    const cornerBR = smoothstep(0.52, 0.0, length(vec2(uvx.sub(barMid).mul(1.35), uvy.mul(1.20)))).mul(0.42);
    // Bold organic cold-draft fingers -> varied frond sizes (tall sweeping ferns next to tiny sprigs!)
    const draft = sin(uvx.mul(6.4).add(uvy.mul(3.8)).add(0.7)).mul(0.125)
      .add(cos(uvx.mul(4.1).sub(uvy.mul(8.3))).mul(0.095))
      .add(sin(uvx.mul(13.8).sub(uvy.mul(9.7))).mul(0.055));
    const coldBoost = max(max(nearLeft, nearBot), max(nearTop, nearBar))
      .add(cornerBL).add(cornerTL).add(cornerBR);
    const pVec = vec2(uvx.sub(0.39).mul(2.35), uvy.sub(0.59).mul(2.35));
    const pocket = exp(dot(pVec, pVec).negate());
    const dryEdge = u.teqDry
      .add(u.teqGrad.mul(coldBoost.sub(0.28)))
      .sub(pocket.mul(u.teqGrad).mul(1.05))
      .add(draft);

    // Full pane: delicate asymmetric lacy dendrites blooming from cold corners & irregular frame
    // cold-spots, tapering smoothly into the warm-tinted center of BOTH main and right panes so
    // the thin frozen-condensation veil owns the middle of the glass!
    const nearLeftF = smoothstep(0.36, 0.0, uvx).mul(0.78);
    const nearBotF = smoothstep(0.45, 0.0, uvy).mul(0.84);
    const nearTopF = smoothstep(0.76, 1.0, uvy).mul(0.50);
    const nearBarF = smoothstep(0.25, 0.0, abs(uvx.sub(barMid))).mul(0.76);
    const cornerBLF = smoothstep(0.66, 0.0, length(vec2(uvx.mul(1.00), uvy.mul(1.06)))).mul(0.70);
    const cornerTLF = smoothstep(0.54, 0.0, length(vec2(uvx.mul(1.08), float(1.0).sub(uvy).mul(1.08)))).mul(0.56);
    const cornerBRF = smoothstep(0.54, 0.0, length(vec2(uvx.sub(barMid).mul(1.20), uvy.mul(1.08)))).mul(0.56);
    const coldFull = max(max(nearBotF, nearLeftF), max(nearBarF, nearTopF))
      .add(cornerBLF).add(cornerTLF).add(cornerBRF);
    const pVecMain = vec2(uvx.sub(0.35).mul(2.10), uvy.sub(0.56).mul(2.10));
    const pVecSide = vec2(uvx.sub(0.88).mul(2.65), uvy.sub(0.54).mul(2.15));
    const pocketFull = max(exp(dot(pVecMain, pVecMain).negate()), exp(dot(pVecSide, pVecSide).negate()));
    const draftFull = sin(uvx.mul(6.8).add(uvy.mul(4.2)).add(0.5)).mul(0.135)
      .add(cos(uvx.mul(4.5).sub(uvy.mul(8.6))).mul(0.098))
      .add(sin(uvx.mul(14.2).sub(uvy.mul(10.8))).mul(0.050));
    const dryFull = u.teqDry
      .add(u.teqGrad.mul(coldFull.sub(0.34)))
      .sub(pocketFull.mul(u.teqGrad).mul(1.32))
      .add(draftFull);

    const dry = mix(dryEdge, dryFull, u.fullMode);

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

  function uy_safe(v) { return v; }

  const auxA = makeAux(bufA), auxB = makeAux(bufB);
  const stepAB = makeStep(bufA, bufB, 0), stepBA = makeStep(bufB, bufA, 1);
  const iteration = [auxA, stepAB, auxB, stepBA];

  const envK = Fn(() => {
    const [x, y] = cellXY();
    const s = bufA.element(instanceIndex);
    const phi = s.x.toVar(), T = s.y.toVar(), fog = s.z.toVar(), water = s.w.toVar();
    const vCur = veilArr.element(instanceIndex);
    const veil = vCur.x.toVar(), vBase = vCur.y;
    const uv = uvOf(x, y);
    const asp = vec2(u.aspect, 1);

    const dB = uv.sub(u.breathPos).mul(asp);
    // Organic irregular multi-scale misty breath silhouette (like real warm exhale on cold glass)
    const bWarp = vec2(
      vnoise(uv.mul(vec2(10.5, 9.0)).add(vec2(u.seed, u.time.mul(0.06)))).sub(0.5),
      vnoise(uv.mul(vec2(9.5, 11.5)).add(vec2(u.seed.mul(1.7), u.time.mul(0.05)))).sub(0.5),
    ).mul(u.breathR.mul(0.46));
    const bn1 = vnoise(uv.mul(vec2(14.0, 10.5)).add(vec2(u.seed, u.time.mul(0.07))));
    const bn2 = vnoise(uv.mul(vec2(30.0, 22.0)).sub(vec2(u.time.mul(0.09), u.seed.mul(0.7))));
    const bOval = vec2(dB.x.add(bWarp.x).mul(0.86), dB.y.add(bWarp.y).mul(1.16));
    const wob = float(0.58).add(bn1.mul(0.46)).add(bn2.mul(0.24));
    const rb = length(bOval).div(u.breathR.mul(wob));
    const cloudPatch = mix(float(0.46), float(1.18), bn1.mul(0.62).add(bn2.mul(0.38)));
    const breath = exp(rb.mul(rb).mul(-1.80)).mul(cloudPatch).mul(u.breathAmt).mul(u.frameDt);
    // Warm breath softens crystalline dendrites & frost veil into a delicate, irregular misty patch
    // (capped softly so sustained breath stays translucent & wispy instead of a bright solid disc!)
    const melt = clamp(breath.mul(0.76), 0, 1).mul(phi);
    const veilTarget = vBase.mul(0.40);
    const veilMelt = clamp(breath.mul(0.80), 0, 1).mul(max(veil.sub(veilTarget), 0.0));
    phi.assign(phi.sub(melt));
    veil.assign(veil.sub(veilMelt));
    const fogCap = clamp(float(0.18).add(bn1.mul(0.14)).add(bn2.mul(0.08)), 0.16, 0.40);
    const fogHeadroom = max(fogCap.sub(fog), float(0.0));
    fog.assign(clamp(
      fog.add(breath.mul(fogHeadroom).mul(float(1).sub(phi.mul(0.35))).mul(3.1))
        .add(veilMelt.mul(0.36))
        .add(melt.mul(0.24)),
      0, fogCap,
    ));
    water.assign(clamp(water.add(melt.mul(0.14)).add(veilMelt.mul(0.09)), 0, 1));
    T.assign(T.add(breath.mul(0.75)));

    If(u.wipeOn.greaterThan(0.5), () => {
      const pa = uv.sub(u.wipeA).mul(asp), ba = u.wipeB.sub(u.wipeA).mul(asp);
      const tRaw = dot(pa, ba).div(max(dot(ba, ba), 1e-8));
      const hseg = clamp(tRaw, 0, 1);
      const rel = pa.sub(ba.mul(hseg));
      // Isotropic 2D value-noise organic fingertip margin (ZERO diagonal zipper striping!)
      const pN = uv.mul(asp);
      const en1 = vnoise(pN.mul(22.0).add(vec2(u.seed, 1.3))).sub(0.5);
      const en2 = vnoise(pN.mul(54.0).add(vec2(4.7, u.seed))).sub(0.5);
      const edgeWob = en1.mul(0.16).add(en2.mul(0.085));
      const d = length(rel).div(u.wipeR).add(edgeWob);
      // Softly feathered fingertip wipe using min() target so slow curves stay softly feathered
      const core = smoothstep(1.16, 0.54, d);
      const keepMask = float(1.0).sub(core);
      // Smooth continuous wet-film footprint (NO sharp per-segment ridge that can scallop on slow curves!)
      // glass.js derives the meniscus normal from the continuous cleared-vs-frosted boundary where water > 0.
      const wetFootprint = smoothstep(1.32, 0.65, d).mul(0.14);
      water.assign(clamp(max(water, wetFootprint), 0, 1));
      phi.assign(min(phi, keepMask));
      veil.assign(min(veil, vBase.mul(keepMask)));
      fog.assign(min(fog, keepMask));
      T.assign(T.mul(keepMask));
    });

    // Running water droplets carve slender (1.5-2.5 mm), clear wet hairline trails through frost & fog
    If(u.dropTrailCount.greaterThan(0), () => {
      Loop(u.dropTrailCount, ({ i }) => {
        const seg = dropSegs.element(i);
        const dm = dropMeta.element(i);
        const aPt = seg.xy;
        const bPt = seg.zw;
        const pa = uv.sub(aPt).mul(asp);
        const ba = bPt.sub(aPt).mul(asp);
        const hseg = clamp(dot(pa, ba).div(max(dot(ba, ba), 1e-8)), 0.0, 1.0);
        const dist = length(pa.sub(ba.mul(hseg))).div(max(dm.x, 1e-4));
        const carve = smoothstep(1.18, 0.32, dist).mul(dm.y);
        const keepT = float(1.0).sub(carve.mul(0.96));
        const wetTrack = smoothstep(1.38, 0.45, dist).mul(dm.y).mul(0.11);
        phi.assign(min(phi, float(1.0).sub(carve.mul(0.88))));
        veil.assign(min(veil, vBase.mul(keepT)));
        fog.assign(min(fog, keepT));
        water.assign(clamp(max(water, wetTrack), 0.0, 1.0));
      });
    });

    // Live full-mode hoarfrost veil slowly re-forms ONLY where fogged/wet (after warm breath stops)
    const isLive = u.dryGate.lessThan(0.5).and(u.fullMode.greaterThan(0.5));
    If(isLive, () => {
      const wetFreeze = smoothstep(0.14, 0.52, fog.add(water.mul(0.85))).mul(smoothstep(0.10, 0.0, breath));
      veil.assign(clamp(veil.add(wetFreeze.mul(u.frameDt).mul(0.032).mul(max(vBase.sub(veil), 0.0))), 0, 1));
    });

    // Organic crystalline frost reclamation during ?loop=T regrow phase
    If(u.loopRegrow.greaterThan(0.005), () => {
      const pN = uv.mul(asp);
      const regNoise = vnoise(pN.mul(18.0).add(vec2(u.seed, 2.7))).mul(0.6)
        .add(vnoise(pN.mul(44.0).add(vec2(5.1, u.seed))).mul(0.4));
      // Frost creeps in fastest from colder margins and organic crystallization pockets
      const growSpeed = u.loopRegrow.mul(mix(0.45, 1.45, regNoise)).mul(u.frameDt);
      veil.assign(clamp(veil.add(max(vBase.sub(veil), 0.0).mul(clamp(growSpeed.mul(1.95), 0.0, 1.0))), 0, 1));
      fog.assign(fog.mul(exp(u.loopRegrow.mul(-2.1).mul(u.frameDt))));
      water.assign(water.mul(exp(u.loopRegrow.mul(-1.6).mul(u.frameDt))));
    });

    fog.assign(fog.mul(exp(u.fogDecay.negate().mul(u.frameDt))));
    water.assign(water.mul(exp(float(-0.025).mul(u.frameDt))));

    // In edge mode, spontaneous nucleation seeds delicate frost stars inside cooling breath fog;
    // in full mode, keep the breath patch clean & silky (no patchy crystal blisters inside fog!).
    const nucStep = float(Math.max(20, Math.round(W * 0.021)));
    const ng = vec2(float(x), float(y)).div(nucStep), nc = floor(ng);
    const tq = floor(u.time.mul(30.0));
    const nfp = nc.add(h22(nc.add(tq.mul(0.37)).add(u.seed)).mul(0.8).add(0.1));
    const nfog = smoothstep(0.36, 0.85, fog);
    const nucRate = mix(float(0.0042), float(0.0), u.fullMode);
    const fire = h21(nc.mul(1.37).add(tq.mul(0.113)).add(u.seed.mul(2.0))).lessThan(u.nucleate.mul(nucRate));
    If(fire.and(length(nfp.sub(ng)).mul(nucStep).lessThan(3.0)).and(nfog.greaterThan(0.5)), () => {
      phi.assign(1);
      T.assign(0);
    });

    If(uv.x.greaterThan(u.barU0).and(uv.x.lessThan(u.barU1)), () => { phi.assign(1); });
    bufA.element(instanceIndex).assign(vec4(phi, T, fog, water));
    veilArr.element(instanceIndex).assign(vec2(veil, vBase));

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

  // Precompute soft macro frond envelope (envBlur) & smoothed growth direction into tex2!
  // This feeds the two-scale feathery ±60° micro-needle prisms in glass.js with zero per-pixel blur cost.
  const outK = Fn(() => {
    const [x, y] = cellXY();
    const s = bufA.element(instanceIndex);
    const md = meta.element(instanceIndex);

    // 2-ring smooth frond envelope (radii 2 & 5 cells) so fine feathery micro-needles can extend
    // smoothly 3-5mm past the macro Kobayashi stem edges and taper to pointed crystal tips!
    const r1 = int(2), r2 = int(5);
    const a1 = bufA.element(at(x.sub(r1), y)).x.add(bufA.element(at(x.add(r1), y)).x)
      .add(bufA.element(at(x, y.sub(r1))).x).add(bufA.element(at(x, y.add(r1))).x)
      .add(bufA.element(at(x.sub(r1), y.sub(r1))).x).add(bufA.element(at(x.add(r1), y.sub(r1))).x)
      .add(bufA.element(at(x.sub(r1), y.add(r1))).x).add(bufA.element(at(x.add(r1), y.add(r1))).x)
      .div(8.0);
    const a2 = bufA.element(at(x.sub(r2), y)).x.add(bufA.element(at(x.add(r2), y)).x)
      .add(bufA.element(at(x, y.sub(r2))).x).add(bufA.element(at(x, y.add(r2))).x)
      .add(bufA.element(at(x.sub(r2), y.sub(r2))).x).add(bufA.element(at(x.add(r2), y.sub(r2))).x)
      .add(bufA.element(at(x.sub(r2), y.add(r2))).x).add(bufA.element(at(x.add(r2), y.add(r2))).x)
      .div(8.0);
    const envBlur = clamp(s.x.mul(0.45).add(a1.mul(0.35)).add(a2.mul(0.20)), 0.0, 1.0);

    // Propagate local growth direction smoothly into the immediate fringe around stems
    const dSum = md.yz.mul(2.0)
      .add(meta.element(at(x.sub(r1), y)).yz).add(meta.element(at(x.add(r1), y)).yz)
      .add(meta.element(at(x, y.sub(r1))).yz).add(meta.element(at(x, y.add(r1))).yz)
      .add(meta.element(at(x.sub(r2), y)).yz.mul(0.5)).add(meta.element(at(x.add(r2), y)).yz.mul(0.5))
      .add(meta.element(at(x, y.sub(r2))).yz.mul(0.5)).add(meta.element(at(x, y.add(r2))).yz.mul(0.5));
    const dl = length(dSum);
    const dirSmooth = select(dl.greaterThan(0.05), dSum.div(dl.max(1e-5)), vec2(0));

    const vOut = veilArr.element(instanceIndex);
    textureStore(tex, uvec2(x, y), vec4(s.x, s.z, s.w, md.x)).toWriteOnly();
    textureStore(tex2, uvec2(x, y), vec4(dirSmooth.x, dirSmooth.y, envBlur, orient.element(instanceIndex))).toWriteOnly();
    textureStore(tex3, uvec2(x, y), vec4(vOut.x, vOut.y, 0.0, 0.0)).toWriteOnly();
  })().compute(N);

  // Snapshot / restore / blend compute kernels for exact seamless ?loop=T wrapping
  const snapSaveK = enableSnapshot ? Fn(() => {
    snapBufA.element(instanceIndex).assign(bufA.element(instanceIndex));
    snapMeta.element(instanceIndex).assign(meta.element(instanceIndex));
    snapVeil.element(instanceIndex).assign(veilArr.element(instanceIndex));
  })().compute(N) : null;

  const snapRestoreK = enableSnapshot ? Fn(() => {
    const s = snapBufA.element(instanceIndex);
    bufA.element(instanceIndex).assign(s);
    bufB.element(instanceIndex).assign(s);
    meta.element(instanceIndex).assign(snapMeta.element(instanceIndex));
    veilArr.element(instanceIndex).assign(snapVeil.element(instanceIndex));
  })().compute(N) : null;

  const snapBlendK = enableSnapshot ? Fn(() => {
    const a = u.snapBlend;
    const s0 = snapBufA.element(instanceIndex);
    const m0 = snapMeta.element(instanceIndex);
    const v0 = snapVeil.element(instanceIndex);
    const sN = mix(bufA.element(instanceIndex), s0, a);
    bufA.element(instanceIndex).assign(sN);
    bufB.element(instanceIndex).assign(sN);
    meta.element(instanceIndex).assign(mix(meta.element(instanceIndex), m0, a));
    veilArr.element(instanceIndex).assign(mix(veilArr.element(instanceIndex), v0, a));
  })().compute(N) : null;

  let salt = 0;
  let activeTime = 0;
  let needsOutput = true;
  let liveAcc = 0;
  const liveStepScale = P.liveStepScale ?? 0.55;

  return {
    W, H, tex, tex2, tex3, u, P, bufA, bufB, nodes: { stepAB, stepBA, auxA, auxB, envK, initK, iteration },
    init() {
      renderer.compute(initK);
      renderer.compute(outK);
      activeTime = 0;
      needsOutput = false;
    },
    snapshot0() {
      if (!snapSaveK) return;
      renderer.compute(snapSaveK);
    },
    restore0() {
      if (!snapRestoreK) return;
      renderer.compute(snapRestoreK);
      salt = 0;
      liveAcc = 0;
      activeTime = 0;
      u.dropTrailCount.value = 0;
      u.loopRegrow.value = 0;
      u.breathAmt.value = 0;
      u.wipeOn.value = 0;
      needsOutput = true;
    },
    blendTo0(alpha) {
      if (!snapBlendK || alpha <= 0) return;
      u.snapBlend.value = Math.min(1, Math.max(0, alpha));
      renderer.compute(snapBlendK);
      needsOutput = true;
    },
    getActivity() {
      return Math.min(1, activeTime / 24.0);
    },
    step(n = 1) {
      if (n <= 0) return;
      const isLiveIdle = u.dryGate.value <= 0.001 && activeTime <= 0;
      if (isLiveIdle) return;

      let count = n;
      if (u.dryGate.value <= 0.001) {
        liveAcc += n * liveStepScale;
        count = Math.floor(liveAcc);
        liveAcc -= count;
        if (count <= 0) return;
        count = Math.min(count, 8);
      }

      for (let k = 0; k < count; k++) {
        u.stepSalt.value = (salt = (salt + 1) % 4096);
        renderer.compute(iteration);
      }
      needsOutput = true;
    },
    env(dt, t) {
      u.frameDt.value = dt;
      u.time.value = t;
      const interacting = u.breathAmt.value > 0.004 || u.wipeOn.value > 0.5 || u.dropTrailCount.value > 0 || u.loopRegrow.value > 0.005;
      if (interacting) activeTime = 36.0;

      if (u.dryGate.value > 0.001 || activeTime > 0) {
        renderer.compute(envK);
        if (u.dryGate.value <= 0.001) activeTime = Math.max(0, activeTime - dt);
        needsOutput = true;
      }
    },
    setDropTrails(segs, metas, count) {
      const n = Math.min(MAX_DROP_TRAILS, count | 0);
      u.dropTrailCount.value = n;
      if (n > 0) {
        dropSegsData.set(segs.subarray(0, n * 4));
        dropMetaData.set(metas.subarray(0, n * 4));
        dropSegsAttr.needsUpdate = true;
        dropMetaAttr.needsUpdate = true;
      }
    },
    output() {
      if (!needsOutput) return;
      renderer.compute(outK);
      needsOutput = false;
    },
  };
}
