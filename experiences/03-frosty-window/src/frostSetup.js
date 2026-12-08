// Frost solver resolution + parameters (kept out of main.js so the frost look can be tuned alone).
export function frostSetup({ isMobile, layout, regionW, regionH, full = false }) {
  // High grid resolution on desktop (1600x933) and portrait/mobile (1088x635) so primary fern
  // stems stay razor-fine even in 540x960 portrait close-ups. Live idle frames skip compute
  // dispatches in frost.js, keeping GPU cost minimal.
  const maxSide = isMobile ? 1088 : 1600;
  const cellsPerM = maxSide / Math.max(regionW, regionH);
  const GW = Math.round(regionW * cellsPerM);
  const GH = Math.round(regionH * cellsPerM);

  // Delicate dendritic Kobayashi regime:
  // - Edge mode: warm center pocket keeps a clear viewing window framed by sweeping ferns
  // - Full mode: faster tip velocity (tau=1.08e-4, teqDry=1.56), stronger 6-fold anisotropy
  //   (delta=0.072), and lower pre-roll cooling (cool=0.22) + high latent heat (K=3.58) so giant
  //   multi-scale lacy feather fronds sweep and interlock across the entire pane in ~2500 steps
  //   (<1.5s load) without fattening into blobs!
  const params = {
    dx: 0.0265,
    dt: 1.42e-4,
    tau: full ? 1.06e-4 : 1.32e-4,
    epsBar: full ? 0.0035 : 0.0038,
    delta: full ? 0.074 : 0.066,
    K: full ? 3.62 : 3.25,
    noise: full ? 0.65 : 0.58,
    cool: full ? 0.20 : 0.46,
    grain: full ? (isMobile ? 172 : 256) : (isMobile ? 96 : 144),
    teqDry: full ? 1.58 : 1.38,
    teqFog: 1.52,
    teqWater: 1.26,
    teqGrad: full ? 0.28 : 0.36,
    interiorSeeds: 0.045,
    fullMode: full ? 1 : 0,
    liveStepScale: isMobile ? 0.45 : 0.55,
    barU0: (layout.xB - layout.barHalf - layout.rx0) / regionW,
    barU1: (layout.xB + layout.barHalf - layout.rx0) / regionW,
  };
  return { GW, GH, params };
}
