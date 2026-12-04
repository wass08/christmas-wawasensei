// Build every experience under /<slug>/ and the listing page at / into dist/.
import { build } from 'vite';
import { readFileSync, writeFileSync, cpSync, rmSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dist = resolve(root, 'dist');
const list = JSON.parse(readFileSync(resolve(root, 'site/experiences.json'), 'utf8'));
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);

for (const x of list) {
  console.log(`\n> experience ${x.number} -> /${x.slug}/`);
  await build({
    root: resolve(root, 'experiences', x.dir),
    base: `/${x.slug}/`,
    logLevel: 'warn',
    build: { target: 'esnext', outDir: resolve(dist, x.slug), emptyOutDir: true },
  });
}

// listing page: static HTML, cards generated here (no JS needed to show them)
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const cards = list.map((x, i) => `
      <li>
        <a class="card" href="/${x.slug}/" data-testid="experience-${x.slug}">
          <img src="/${x.thumb}" alt="" width="1200" height="900" ${i ? 'loading="lazy"' : 'fetchpriority="high"'} />
          <span class="label"><span class="name">${esc(x.name)}</span> <span class="num">${esc(x.number)}</span></span>
          <span class="sub">${esc(x.subtitle)}</span>
        </a>
      </li>`).join('');
cpSync(resolve(root, 'site'), dist, { recursive: true, filter: (p) => !p.endsWith('index.html') && !p.endsWith('experiences.json') });
const html = readFileSync(resolve(root, 'site/index.html'), 'utf8').replace('<!--CARDS-->', cards);
writeFileSync(resolve(dist, 'index.html'), html);
console.log(`\nlisting: ${list.length} experience(s) -> dist/index.html`);
