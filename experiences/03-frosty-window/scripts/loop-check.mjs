// Verifies seamless ?loop=T wrap by comparing exact t=0 and t=T rendered pixels
// (where seek(T) honestly simulates the full breath -> write -> drips -> regrow -> blend period).
// Usage: node scripts/loop-check.mjs [url] [outDir] [w] [h]
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [
  url = 'http://127.0.0.1:5194/?loop=14',
  outDir = 'review/agy-m',
  wArg = '1600',
  hArg = '900',
] = process.argv.slice(2);
const W = +wArg;
const H = +hArg;

mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  channel: 'chrome',
  headless: false,
  args: ['--enable-unsafe-webgpu', `--window-size=${W + 20},${H + 140}`],
});
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });

const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(e.message));

await page.goto(url);
await page.waitForFunction(() => document.body.classList.contains('ready') && Boolean(window.__loop), null, { timeout: 60000 });

const T = await page.evaluate(() => {
  window.__loop.pause();
  return window.__loop.T;
});

const f0Path = join(outDir, `loop-check-${W}x${H}-t0.png`);
const fMidPath = join(outDir, `loop-check-${W}x${H}-write.png`);
const fRegrowPath = join(outDir, `loop-check-${W}x${H}-regrow.png`);
const fTPath = join(outDir, `loop-check-${W}x${H}-tT.png`);

await page.evaluate(async () => { await window.__loop.seek(0); });
await page.screenshot({ path: f0Path });

await page.evaluate(async (t) => { await window.__loop.seek(t); }, T * 0.65);
await page.screenshot({ path: fMidPath });

await page.evaluate(async (t) => { await window.__loop.seek(t); }, T * 0.78);
await page.screenshot({ path: fRegrowPath });

await page.evaluate(async (t) => { await window.__loop.seek(t); }, T);
await page.screenshot({ path: fTPath });

// Decode both PNGs via an in-browser 2D canvas (zero extra npm dependencies) and measure exact pixel diffs
const b0 = readFileSync(f0Path).toString('base64');
const bT = readFileSync(fTPath).toString('base64');

const metrics = await page.evaluate(async ({ b0, bT, W, H }) => {
  const loadImg = (b64) => new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = `data:image/png;base64,${b64}`;
  });
  const [i0, iT] = await Promise.all([loadImg(b0), loadImg(bT)]);
  const c0 = document.createElement('canvas');
  c0.width = W; c0.height = H;
  const ctx0 = c0.getContext('2d');
  ctx0.drawImage(i0, 0, 0);
  const d0 = ctx0.getImageData(0, 0, W, H).data;

  const cT = document.createElement('canvas');
  cT.width = W; cT.height = H;
  const ctxT = cT.getContext('2d');
  ctxT.drawImage(iT, 0, 0);
  const dT = ctxT.getImageData(0, 0, W, H).data;

  // Main glass pane region (covers full frosted window interior)
  const px0 = Math.round(W * (W >= H ? 0.21 : 0.08));
  const px1 = Math.round(W * (W >= H ? 0.80 : 0.92));
  const py0 = Math.round(H * 0.05);
  const py1 = Math.round(H * 0.86);

  let sumAll = 0, cntAll = 0, maxAll = 0;
  let sumPane = 0, cntPane = 0, maxPane = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      const diff = (
        Math.abs(d0[idx] - dT[idx]) +
        Math.abs(d0[idx + 1] - dT[idx + 1]) +
        Math.abs(d0[idx + 2] - dT[idx + 2])
      ) / 3;
      sumAll += diff;
      cntAll++;
      if (diff > maxAll) maxAll = diff;
      if (x >= px0 && x < px1 && y >= py0 && y < py1) {
        sumPane += diff;
        cntPane++;
        if (diff > maxPane) maxPane = diff;
      }
    }
  }
  return {
    meanAbsDiffAll255: +(sumAll / cntAll).toFixed(4),
    meanAbsDiffPane255: +(sumPane / cntPane).toFixed(4),
    meanAbsDiffPaneNorm: +((sumPane / cntPane) / 255).toFixed(6),
    maxPixelDiffAll255: +maxAll.toFixed(2),
    maxPixelDiffPane255: +maxPane.toFixed(2),
  };
}, { b0, bT, W, H });

const report = {
  url,
  viewport: `${W}x${H}`,
  T,
  ...metrics,
  pass: metrics.meanAbsDiffPane255 < 1.0 && errors.length === 0,
  errors,
  shots: { t0: f0Path, write: fMidPath, regrow: fRegrowPath, tT: fTPath },
};
writeFileSync(join(outDir, `loop-check-${W}x${H}.json`), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

await browser.close();
if (!report.pass) process.exit(1);
