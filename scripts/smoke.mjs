// Production-build smoke test: listing -> click card -> experience runs (WebGPU, no errors, no 404s)
import { chromium } from 'playwright';
const base = process.argv[2] ?? 'http://127.0.0.1:5200';
const out = process.argv[3] ?? '/Users/wawa/outputs/generated/christmas-wawasensei/review';
const b = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'] });
const problems = [];
for (const [name, w, h] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  p.on('pageerror', (e) => problems.push(`${name} pageerror ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && problems.push(`${name} console ${m.text()}`));
  p.on('response', (r) => r.status() >= 400 && problems.push(`${name} ${r.status()} ${r.url()}`));
  await p.goto(base + '/');
  await p.waitForLoadState('networkidle');
  await p.evaluate(() => document.fonts.ready);
  const cards = await p.$$eval('[data-testid^="experience-"]:not([data-testid="experience-list"])', (a) => a.map((x) => [x.dataset.testid, x.getAttribute('href'), x.innerText.replace(/\s+/g, ' ').trim()]));
  console.log(name, 'cards', JSON.stringify(cards));
  await p.screenshot({ path: `${out}/listing-${name}.png` });
  await p.click('[data-testid="experience-1"]');
  await p.waitForURL('**/1/');
  await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
  await p.waitForTimeout(3500);
  console.log(name, 'experience', JSON.stringify(await p.evaluate(() => ({ url: location.pathname, backend: document.querySelector('#app')?.dataset.backend, title: document.querySelector('[data-testid="title"]')?.innerText }))));
  await p.screenshot({ path: `${out}/exp1-${name}.png` });
  await p.close();
}
console.log('problems', JSON.stringify(problems));
await b.close();
