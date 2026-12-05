// Records a preview of the live page (real-time, headed Chrome) to an mp4.
// Usage: node scripts/record.mjs <url> <seconds> <out.mp4> [w] [h]
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const [url, secs = '20', out = 'preview.mp4', w = '1280', h = '720'] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), 'rec-'));
const b = await chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu', `--window-size=${+w + 20},${+h + 140}`] });
const ctx = await b.newContext({ viewport: { width: +w, height: +h }, deviceScaleFactor: 1, recordVideo: { dir, size: { width: +w, height: +h } } });
const p = await ctx.newPage();
const t0 = Date.now();
await p.goto(url);
await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
const lead = (Date.now() - t0) / 1000;
if (process.env.SCRIPT) await (await import(process.env.SCRIPT)).default(p);
else await p.waitForTimeout(+secs * 1000);
await ctx.close(); await b.close();
const webm = join(dir, readdirSync(dir).find((f) => f.endsWith('.webm')));
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(lead + 0.3), '-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-r', '30', '-movflags', '+faststart', out]);
console.log(out);
