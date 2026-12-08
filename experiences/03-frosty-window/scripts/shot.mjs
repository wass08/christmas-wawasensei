// Headed Chrome screenshot helper: node scripts/shot.mjs "<url>" out.png [w] [h] [waitMs] [evalJS]
import { chromium } from 'playwright';
const [url, out = 'shot.png', w = '1600', h = '900', wait = '3000', ev] = process.argv.slice(2);
const b = await chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu', `--window-size=${+w + 20},${+h + 140}`] });
const p = await b.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: 1 });
const logs = [];
p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) logs.push(`${m.type()}: ${m.text()}`.slice(0, 400)); });
p.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
await p.goto(url);
try { await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 }); } catch (e) { logs.push('not ready'); }
if (ev) console.log('eval:', JSON.stringify(await p.evaluate(ev)));
await p.waitForTimeout(+wait);
await p.screenshot({ path: out });
if (process.env.EV2) console.log('eval2:', JSON.stringify(await p.evaluate(process.env.EV2)));
console.log(out, logs.slice(0, 15).join('\n'));
await b.close();
