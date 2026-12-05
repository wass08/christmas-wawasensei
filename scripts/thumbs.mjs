// Thumbnails from the running dev server of each experience (scene only: overlays hidden).
// Usage: node scripts/thumbs.mjs <slug-dir> <url>   e.g. 01-glass-bauble http://127.0.0.1:5191/?loop=10
import { chromium } from 'playwright';
import { resolve } from 'node:path';
const [dir, url] = process.argv.slice(2);
const out = resolve(import.meta.dirname, '../site/thumbs', `${dir}.jpg`);
const b = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu'] });
const p = await b.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
await p.goto(url);
await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
await p.addStyleTag({ content: '.brand,.title,.xmas-back,[data-testid="title"],[data-testid="brand-logo"]{display:none!important}' });
await p.waitForTimeout(4000);
await p.screenshot({ path: out, type: 'jpeg', quality: 86 });
await b.close();
console.log(out);
