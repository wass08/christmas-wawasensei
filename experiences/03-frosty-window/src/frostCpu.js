// CPU reference of the frost solver step (same equations as src/frost.js), for tests/tuning.
export function cpuFrost(W, H, P) {
  const phi = new Float32Array(W * H), T = new Float32Array(W * H);
  const A = new Float32Array(W * H), B = new Float32Array(W * H), E2 = new Float32Array(W * H);
  const th0 = new Float32Array(W * H).fill(P.theta0 ?? 0);
  const id = (x, y) => Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x));
  let rng = 12345; const rnd = () => ((rng = (rng * 1664525 + 1013904223) >>> 0) / 4294967296);
  function step() {
    const i2 = 0.5 / P.dx;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const gx = (phi[id(x + 1, y)] - phi[id(x - 1, y)]) * i2, gy = (phi[id(x, y + 1)] - phi[id(x, y - 1)]) * i2;
      const th = Math.atan2(gy, gx) - th0[id(x, y)];
      const eps = P.epsBar * (1 + P.delta * Math.cos(6 * th)), epsD = -P.epsBar * 6 * P.delta * Math.sin(6 * th);
      const k = id(x, y); A[k] = eps * epsD * gx; B[k] = eps * epsD * gy; E2[k] = eps * eps;
    }
    const nphi = new Float32Array(W * H), nT = new Float32Array(W * H);
    const idx2 = 1 / (P.dx * P.dx);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = id(x, y);
      const lap = (f) => ((f[id(x - 1, y)] + f[id(x + 1, y)] + f[id(x, y - 1)] + f[id(x, y + 1)]) * 4 + f[id(x - 1, y - 1)] + f[id(x + 1, y - 1)] + f[id(x - 1, y + 1)] + f[id(x + 1, y + 1)] - 20 * f[k]) * idx2 / 6;
      const dAdy = (A[id(x, y + 1)] - A[id(x, y - 1)]) * i2, dBdx = (B[id(x + 1, y)] - B[id(x - 1, y)]) * i2;
      const p = phi[k];
      const m = P.alpha / Math.PI * Math.atan(P.gamma * (P.teq - T[k]));
      const g = p * (1 - p);
      const d = P.dt / P.tau * (dAdy - dBdx + E2[k] * lap(phi) + g * (p - 0.5 + m) + g * (rnd() - 0.5) * P.noise * 2);
      nphi[k] = Math.min(1, Math.max(0, p + d));
      nT[k] = T[k] + P.dt * lap(T) + P.K * (nphi[k] - p) - P.dt * P.cool * T[k];
    }
    phi.set(nphi); T.set(nT);
  }
  const i2 = 0;
  return { phi, T, step, id };
}
