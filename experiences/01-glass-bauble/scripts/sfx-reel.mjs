// Render the SFX reel with the page's own sfx.js -> WAV + per-moment levels
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const b = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu'] });
const p = await b.newPage(); await p.goto('http://127.0.0.1:5191/?sfx=0');
const r = await p.evaluate(async () => {
  const { createSfx } = await import('/src/sfx.js?v=' + Date.now());
  const sr = 48000, ctx = new OfflineAudioContext(2, sr * 20, sr), f = createSfx(ctx);
  f.grab({ seed: 1, at: 0.4 }); f.release(1, { seed: 2, at: 1.6 }); f.yank({ seed: 3, at: 9.5 }); f.grab({ seed: 4, at: 12 }); f.release(0.45, { seed: 5, at: 13 });
  const buf = await ctx.startRendering(), L = buf.getChannelData(0), R = buf.getChannelData(1);
  const w = (s, e) => { let pk = 0, ss = 0, n = 0; for (const d of [L, R]) for (let i = s * sr | 0; i < e * sr; i++) { pk = Math.max(pk, Math.abs(d[i])); ss += d[i] * d[i]; n++; } return `peak ${pk.toFixed(3)} rms ${(10 * Math.log10(ss / n + 1e-12)).toFixed(1)} dB`; };
  return { stats: { grab: w(0.4, 1.2), release: w(1.6, 3.0), releaseTail: w(3, 6), yank: w(9.5, 11) }, L: Array.from(L), R: Array.from(R) };
});
console.log(JSON.stringify(r.stats, null, 1));
const n = r.L.length, o = Buffer.alloc(44 + n * 4);
o.write('RIFF', 0); o.writeUInt32LE(36 + n * 4, 4); o.write('WAVEfmt ', 8); o.writeUInt32LE(16, 16); o.writeUInt16LE(1, 20); o.writeUInt16LE(2, 22); o.writeUInt32LE(48000, 24); o.writeUInt32LE(192000, 28); o.writeUInt16LE(4, 32); o.writeUInt16LE(16, 34); o.write('data', 36); o.writeUInt32LE(n * 4, 40);
for (let i = 0; i < n; i++) { o.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r.L[i])) * 32767), 44 + i * 4); o.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r.R[i])) * 32767), 46 + i * 4); }
writeFileSync(process.argv[2], o);
await b.close();
