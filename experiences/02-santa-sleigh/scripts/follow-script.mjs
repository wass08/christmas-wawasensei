// Scripted pointer for record.mjs: glide the cursor in a lazy figure-eight, then go idle
// so the team flies off and the cinematic passes resume.
export default async function (p) {
  const { width: W, height: H } = p.viewportSize();
  await p.mouse.move(W * 0.5, H * 0.4);
  await p.waitForTimeout(800);
  const t0 = Date.now();
  while (Date.now() - t0 < 13000) {
    const a = (Date.now() - t0) / 1000 * 0.75;
    await p.mouse.move(W * (0.5 + 0.32 * Math.sin(a)), H * (0.38 + 0.16 * Math.sin(a * 2)));
    await p.waitForTimeout(16);
  }
  await p.waitForTimeout(9000);
}
