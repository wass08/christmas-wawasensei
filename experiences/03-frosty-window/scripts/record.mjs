// Records the live page (real time, headed Chrome) to an mp4 via CDP screencast, starting at
// the moment the page is ready (so the clip opens on the scene, not on load).
// Usage: node scripts/record.mjs <url> <seconds> <out.mp4> [w] [h]
//   SCRIPT=<module.mjs> drives the page instead of waiting (default export (page) => Promise).
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const [url, secs = '20', out = 'preview.mp4', w = '1280', h = '720'] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), 'rec-'));
const b = await chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu', `--window-size=${+w + 20},${+h + 140}`] });
const p = await b.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: 1 });
await p.goto(url);
await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
const cdp = await p.context().newCDPSession(p);
const frames = [];
cdp.on('Page.screencastFrame', (f) => {
  const file = join(dir, `f${String(frames.length).padStart(5, '0')}.jpg`);
  writeFileSync(file, Buffer.from(f.data, 'base64'));
  frames.push({ file, t: f.metadata.timestamp });
  cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: +w, maxHeight: +h, everyNthFrame: 1 });
if (process.env.SCRIPT) await (await import(process.env.SCRIPT)).default(p);
else await p.waitForTimeout(+secs * 1000);
await cdp.send('Page.stopScreencast');
await b.close();
// concat list with the real frame durations -> constant 30 fps output
const lines = [];
for (let i = 0; i < frames.length; i++) {
  const dur = i < frames.length - 1 ? frames[i + 1].t - frames[i].t : 1 / 30;
  lines.push(`file '${frames[i].file}'`, `duration ${Math.max(dur, 0.001).toFixed(4)}`);
}
lines.push(`file '${frames.at(-1).file}'`);
writeFileSync(join(dir, 'list.txt'), lines.join('\n'));
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-vf', `scale=${w}:${h}:flags=lanczos,fps=30`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', out]);
console.log(out, `${frames.length} frames over ${(frames.at(-1).t - frames[0].t).toFixed(1)}s`);
