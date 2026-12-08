// Frost solver resolution + parameters (kept out of main.js so the frost look can be tuned alone).
export function frostSetup({ isMobile, layout, regionW, regionH }) {
  const maxSide = isMobile ? 640 : 1152;
  const cellsPerM = maxSide / Math.max(regionW, regionH);
  const GW = Math.round(regionW * cellsPerM);
  const GH = Math.round(regionH * cellsPerM);
  const params = {
    K: 2.85,
    delta: 0.052,
    noise: 0.24,
    epsBar: 0.0068,
    grain: isMobile ? 60 : 96,
    teqDry: 1.38,
    teqFog: 1.44,
    teqWater: 1.12,
    teqGrad: 0.24,
    interiorSeeds: 0.0,
    barU0: (layout.xB - layout.barHalf - layout.rx0) / regionW,
    barU1: (layout.xB + layout.barHalf - layout.rx0) / regionW,
  };
  return { GW, GH, params };
}
