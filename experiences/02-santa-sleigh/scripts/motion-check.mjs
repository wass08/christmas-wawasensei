// Motion smoothness check (headed Chrome, real time). Samples every body of the team every
// frame and reports spikes: position jumps (per-frame step vs. expected airspeed*dt) and
// orientation snaps (per-frame rotation). Usage:
//   node scripts/motion-check.mjs "<url>" [seconds] [--follow]
// --follow drives the mouse in a figure-eight for the first 60% of the run, then idles.
import { chromium } from 'playwright';
const args = process.argv.slice(2);
const url = args[0], secs = +(args[1] ?? 30), follow = args.includes('--follow');
const b = await chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu'] });
const p = await b.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
await p.goto(url);
await p.waitForFunction(() => document.body.classList.contains('ready') && window.__sleigh, null, { timeout: 60000 });
await p.evaluate(() => {
  const s = window.__sleigh, T = s.THREE;
  const bodies = [['rudolph', s.team.rudolph.root], ...s.team.pairs.flatMap((pr, k) => [[`p${k + 1}L`, pr[0].root], [`p${k + 1}R`, pr[1].root]]), ['sleigh', s.team.sleigh.root]];
  const prev = new Map(), stats = {};
  for (const [n] of bodies) stats[n] = { frames: 0, maxRatio: 0, spikes: 0, maxRotDeg: 0, rotSpikes: 0, worst: null };
  let last = performance.now();
  const ndc = new T.Vector3();
  const tick = () => {
    const now = performance.now(), dt = (now - last) / 1000; last = now;
    for (const [n, o] of bodies) {
      const pos = o.getWorldPosition(new T.Vector3()), q = o.getWorldQuaternion(new T.Quaternion());
      ndc.copy(pos).project(s.camera);
      const visible = ndc.z < 1 && Math.abs(ndc.x) < 1.05 && Math.abs(ndc.y) < 1.05;
      const pr = prev.get(n);
      if (pr && dt > 0 && dt < 0.05 && visible) {
        const st = stats[n]; st.frames++;
        const step = pos.distanceTo(pr.pos);
        const expect = Math.max(s.chaser && s.state.mode === 'follow' ? s.chaser.speed : 7.5, 1) * dt;
        const ratio = step / expect;
        if (ratio > st.maxRatio) { st.maxRatio = ratio; st.worst = { t: +(now / 1000).toFixed(2), step: +step.toFixed(3), expect: +expect.toFixed(3), mode: s.state.mode, pass: document.getElementById('app').dataset.pass }; }
        if (ratio > 2.2 || ratio < 0.25) st.spikes++;
        const rot = THREE_angle(q, pr.q) * 180 / Math.PI;
        const rotRate = rot / dt;                        // deg/s
        if (rot > st.maxRotDeg) st.maxRotDeg = +rot.toFixed(2);
        if (rotRate > 200) st.rotSpikes++;
      }
      prev.set(n, { pos, q });
    }
    requestAnimationFrame(tick);
  };
  function THREE_angle(a, b) { return 2 * Math.acos(Math.min(1, Math.abs(a.dot(b)))); }
  window.__motion = stats;
  requestAnimationFrame(tick);
});
if (follow) {
  const t0 = Date.now(), dur = secs * 600;
  while (Date.now() - t0 < dur) {
    const a = (Date.now() - t0) / 1000 * 0.75;
    await p.mouse.move(800 + 520 * Math.sin(a), 330 + 150 * Math.sin(a * 2));
    await p.waitForTimeout(16);
  }
  await p.waitForTimeout(secs * 400);
} else await p.waitForTimeout(secs * 1000);
const stats = await p.evaluate(() => window.__motion);
const fps = await p.evaluate(() => new Promise((r) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else r(n); }; requestAnimationFrame(f); }));
console.log(JSON.stringify({ url, follow, fps, stats }, null, 1));
await b.close();
