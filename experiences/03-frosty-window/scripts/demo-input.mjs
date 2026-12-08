// Scripted input for previews: breathe at the centre, then draw a heart with a finger.
export default async function (p) {
  const vw = p.viewportSize().width, vh = p.viewportSize().height;
  const cx = vw * 0.55, cy = vh * 0.45, s = vh * 0.22;
  await p.waitForTimeout(1500);
  await p.mouse.move(cx, cy); await p.mouse.down();
  await p.waitForTimeout(2600);                 // hold = breathe
  await p.mouse.up();
  await p.waitForTimeout(700);
  // heart curve (parametric), drawn in ~2.2 s
  const pts = [];
  for (let i = 0; i <= 120; i++) {
    const t = (i / 120) * Math.PI * 2;
    const x = 16 * Math.sin(t) ** 3, y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    pts.push([cx + (x / 17) * s, cy - (y / 17) * s - s * 0.1]);
  }
  await p.mouse.move(...pts[0]); await p.mouse.down();
  for (const pt of pts) { await p.mouse.move(...pt); await p.waitForTimeout(18); }
  await p.mouse.up();
  await p.mouse.move(vw * 0.5, vh * 0.5);
  await p.waitForTimeout(+(process.env.TAIL ?? 6000));
}
