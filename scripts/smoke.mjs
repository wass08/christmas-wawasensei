// Production-build smoke test: listing -> click card -> experience runs (WebGPU, no errors, no 404s)
import { chromium } from 'playwright';
const base = process.argv[2] ?? 'http://127.0.0.1:5200';
const out = process.argv[3] ?? '/Users/wawa/outputs/generated/christmas-wawasensei/review';
const b = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'] });
const problems = [];
import { readFileSync } from 'node:fs';
const EXPS = JSON.parse(readFileSync(new URL('../site/experiences.json', import.meta.url)));
const SLUGS = EXPS.map((e) => e.slug);
const OG = Object.fromEntries(EXPS.map((e) => [e.slug, e.og ?? 'og/christmas-1.jpg']));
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
  for (const slug of SLUGS) {
  if (slug !== SLUGS[0]) { await p.goto(base + '/'); await p.waitForLoadState('networkidle'); }
  await p.click(`[data-testid="experience-${slug}"]`);
  await p.waitForURL(`**/${slug}/`);
  await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
  await p.waitForTimeout(3500);
  console.log(name, slug, 'experience', JSON.stringify(await p.evaluate(() => ({ url: location.pathname, backend: document.querySelector('#app')?.dataset.backend, title: document.querySelector('[data-testid="title"]')?.innerText }))));
  await p.screenshot({ path: `${out}/exp${slug}-${name}.png` });
  // back button: visible top-left, clear of title/logo, returns to the listing
  const back = await p.evaluate(() => {
    const r = (s) => { const b = document.querySelector(s)?.getBoundingClientRect(); return b && { x: b.x, y: b.y, r: b.right, b: b.bottom }; };
    const el = document.querySelector('[data-testid="back-button"]');
    return { box: r('[data-testid="back-button"]'), title: r('[data-testid="title"]'), logo: r('[data-testid="brand-logo"]'),
      opacity: el && getComputedStyle(el).opacity, font: el && getComputedStyle(el).fontFamily, href: el?.getAttribute('href'),
      hit: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.tagName,
      og: Object.fromEntries([...document.querySelectorAll('meta[property^="og:"],meta[name^="twitter:"]')].map((m) => [m.getAttribute('property') ?? m.name, m.content])) };
  });
  console.log(name, 'back', JSON.stringify({ ...back, og: undefined }));
  const overlap = (a, b) => a && b && a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b;
  if (!back.box || back.box.x > 60 || back.box.y > 60) problems.push(`${name} back button not top-left ${JSON.stringify(back.box)}`);
  if (overlap(back.box, back.title) || overlap(back.box, back.logo)) problems.push(`${name} back button overlaps title/logo`);
  if (Number(back.opacity) < 0.5) problems.push(`${name} back button not visible (opacity ${back.opacity})`);
  if (back.hit !== 'CANVAS') problems.push(`${name} centre of the screen is ${back.hit}, not the canvas`);
  if (back.og['og:url'] !== `https://christmas.wawasensei.dev/${slug}/` || back.og['og:image'] !== `https://christmas.wawasensei.dev/${OG[slug]}` || back.og['twitter:card'] !== 'summary_large_image' || back.og['twitter:image'] !== back.og['og:image'])
    problems.push(`${name} /${slug}/ bad og/twitter tags ${JSON.stringify(back.og)}`);
  if (name === 'desktop') console.log(slug, 'og', JSON.stringify(back.og));
  await p.click('[data-testid="back-button"]');
  await p.waitForURL((u) => new URL(u).pathname === '/');
  if (!(await p.$('[data-testid="experience-list"]'))) problems.push(`${name} back button did not return to the listing`);
  // hide flags for recordings
  for (const q of ['?loop', '?loop=20', '?ui=0']) {
    await p.goto(`${base}/${slug}/${q}`);
    const shown = await p.evaluate(() => { const el = document.querySelector('[data-testid="back-button"]'); return !!el && getComputedStyle(el).display !== 'none'; });
    if (shown) problems.push(`${name} /${slug}/ back button still shown with ${q}`);
  }
  }
  await p.close();
}
console.log('problems', JSON.stringify(problems));
await b.close();
