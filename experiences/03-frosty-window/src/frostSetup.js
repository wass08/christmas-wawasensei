// Frost solver resolution + parameters (kept out of main.js so the frost look can be tuned alone).
export function frostSetup({ isMobile, layout, regionW, regionH, full = false }) {
  // High grid resolution on desktop (1600x933) and portrait/mobile (1088x635) so primary fern
  // stems stay razor-fine even in 540x960 portrait close-ups. Live idle frames skip compute
  // dispatches in frost.js, keeping GPU cost minimal.
  const maxSide = isMobile ? 1088 : 1600;
  const cellsPerM = maxSide / Math.max(regionW, regionH);
  const GW = Math.round(regionW * cellsPerM);
  const GH = Math.round(regionH * cellsPerM);

  // Delicate dendritic Kobayashi regime (teq/K ~ 0.39..0.48):
  // - High latent heat K (3.25) + gentle cooling (0.46) preserves open lacy dark-glass spaces
  //   between sweeping primary stems and 60° branches
  // - Small epsBar (0.0038) -> razor-thin stems & fine branching tips
  // - Strong 6-fold anisotropy (delta 0.066) + noise (0.58) -> graceful sweeping plumes of varied sizes
  const params = {
    dx: 0.0265,
    dt: 1.42e-4,
    tau: 1.32e-4,
    epsBar: 0.0038,
    delta: 0.066,
    K: 3.25,
    noise: 0.58,
    cool: 0.46,
    grain: isMobile ? 96 : 144,
    teqDry: 1.38,
    teqFog: 1.52,
    teqWater: 1.26,
    teqGrad: 0.36,
    interiorSeeds: 0.045,
    // full: crystals nucleate all over the pane (dust/scratches) so the whole glass frosts over
    fullSeeds: full ? 0.55 : 0,
    liveStepScale: isMobile ? 0.45 : 0.55,
    barU0: (layout.xB - layout.barHalf - layout.rx0) / regionW,
    barU1: (layout.xB + layout.barHalf - layout.rx0) / regionW,
  };
  return { GW, GH, params };
}
