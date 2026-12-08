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
  // - Edge mode (?frost=edge): warm center pocket keeps a clear viewing window framed by sweeping ferns
  // - Full mode (default): finer, lacier micro-dendrites concentrated near the cold frame edges,
  //   corners, and muntin — tapering out naturally into the thin frozen-condensation veil toward
  //   the center of the pane. Higher latent heat (K=3.72) and thinner interface (epsBar=0.0031)
  //   keep arms ultra-delicate rather than fat opaque fronds, and shorter pre-roll keeps load < 1.1s.
  const params = {
    dx: 0.0265,
    dt: 1.42e-4,
    tau: full ? 1.10e-4 : 1.32e-4,
    epsBar: full ? 0.0030 : 0.0038,
    delta: full ? 0.076 : 0.066,
    K: full ? 3.76 : 3.25,
    noise: full ? 0.68 : 0.58,
    cool: full ? 0.28 : 0.46,
    grain: full ? (isMobile ? 128 : 186) : (isMobile ? 96 : 144),
    teqDry: full ? 1.40 : 1.38,
    teqFog: 1.52,
    teqWater: 1.26,
    teqGrad: full ? 0.44 : 0.36,
    interiorSeeds: full ? 0.012 : 0.045,
    fullMode: full ? 1 : 0,
    liveStepScale: isMobile ? 0.45 : 0.55,
    barU0: (layout.xB - layout.barHalf - layout.rx0) / regionW,
    barU1: (layout.xB + layout.barHalf - layout.rx0) / regionW,
  };
  return { GW, GH, params };
}
