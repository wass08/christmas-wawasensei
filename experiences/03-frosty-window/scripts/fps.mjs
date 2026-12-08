// Measure real fps in headed Chrome (WebGPU). Usage: node scripts/fps.mjs <url> [w] [h]
import { chromium } from 'playwright';
const [url, w = '1600', h = '900'] = process.argv.slice(2);
const b = await chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu', `--window-size=${+w + 20},${+h + 140}`] });
const ctx = await b.newContext({ viewport: { width: +w, height: +h }, deviceScaleFactor: 1, ...(process.env.REC ? { recordVideo: { dir: '/tmp/fpsrec', size: { width: +w, height: +h } } } : {}) });
const p = await ctx.newPage();
await p.goto(url);
await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
await p.waitForTimeout(2500);
const fps = await p.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 4000) requestAnimationFrame(f); else res(n / 4); }; requestAnimationFrame(f); }));
console.log(JSON.stringify({ url, fps }));
await b.close();
