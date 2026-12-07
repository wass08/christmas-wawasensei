# Christmas Experience #2: Santa's sleigh

Santa's sleigh and nine reindeer (Rudolph leading, 4 pairs) flying through a foggy moonlit sky
over a lit 3D Christmas village. Three.js r187, WebGPU + TSL.

```sh
npm run dev      # http://127.0.0.1:5192/
npm test         # node tests + loop browser tests (Chrome/WebGPU)
node scripts/loop-audio.mjs out.wav --size 540x675   # seamless 20 s loop soundtrack (see below)
node scripts/record.mjs "<url>" <seconds> out.mp4 1920 1080   # real-time preview (CDP screencast)
node scripts/fps.mjs "<url>" 1920 1080                          # headed fps check
```

## What's in it
- **Team:** CC0 Quaternius stag (real `Gallop` clip, cadence follows airspeed) x9, CC0 wooden sleigh
  (mint.gg), procedural Santa and sack. Mostly dark with a cool moon rim (fresnel emissive), warm
  accents: red/gold sleigh, two lanterns (point lights), Rudolph's glowing nose (red light), gold bells.
- **Chain:** only Rudolph is driven. Every body samples his 3D trail at a fixed arc distance
  (`src/flight.js`), oriented by the chord over its body length and banked into turns from the
  trail curvature (like a real coordinated turn).
- **World (`src/world.js`):** sky dome (gradient, stars, moon with maria, high cloud bands) sharing one
  colour model with a height fog (TSL `scene.fogNode`, noise-modulated, moon in-scattering, warm
  village uplight); terrain with hills; ~190 instanced houses with procedural windows (per-cell lit
  state, flicker, mullions), snowy gable roofs and chimneys; ~650 instanced pines with snow; church
  with a lit steeple; the big tree with 220 twinkling bulbs and a star; chimney smoke, cloud banks
  and snow as instanced sprites.
- **Post:** MSAA, bloom, vignette, gentle S-curve grade, film grain.

## Modes
- **Cinematic** (default): passes enter, cross and leave: moon crossing, fly-by out of the fog,
  village swoop, and away-into-the-distance. Off-screen stretches are fast-forwarded (no dead air).
- **Follow**: the leader chases the pointer (target on a plane ~35 m from the camera) with a
  minimum airspeed and a turn-rate limit, so it carves arcs and circles. Moving the mouse switches
  to Follow; after 4.5 s idle the team flies off and the passes resume.

## URL params / keys (for recording)
- `?mode=auto` locks Cinematic (mouse ignored), `?mode=follow` locks Follow.
- `?pass=N` first pass (0 moon, 1 flyby, 2 swoop, 3 away), `?only=N` repeat one pass, `?speed=0.5..2`.
- `?ui=0` hides the mode switch (and the back link on the deployed site).
- `&zoom=Z` tightens (Z > 1) or widens the lens on every shot (0.5–3, default 1), e.g. `&zoom=1.35`
  makes the team bigger in a 9:16 crop.
- `?sfx=0` no sound; `M` mutes.
- Keys: `C` Cinematic, `F` Follow.
- Test ids: `scene-root`, `scene-canvas`, `mode-switch`, `mode-auto`, `mode-follow` (aria-pressed),
  `#app[data-mode|data-lock|data-pass|data-ready|data-backend]`.

## Seamless loop: `?loop=20`

`http://127.0.0.1:5192/?loop=20&mode=auto&ui=0` plays a deterministic timeline that repeats
**exactly every 20 s** (bare `?loop` = 20 s; 12–120 s accepted, whole 1/60 s steps). It implies
Cinematic (mouse and C/F keys ignored) and hides the UI; the title and logo are at full opacity
from frame 0 (no intro, no establishing hold).

- **Timeline:** cut to the **flyby** (the team bursts out of the fog ~0.6 s after the cut), then
  cut to the **swoop** over the big tree (team in ~0.45 s after its cut), then the loop cuts back
  to the flyby. Both cuts happen while the whole team is out of frame (only the fading stardust is
  left), so the wrap at 20 s is the same kind of cut as the one mid-loop. Everything else (snow,
  smoke, clouds, fog, tree light programs, garlands, window flicker, pines, stars, grain) runs
  continuously through both cuts and wraps at 20 s.
- **Per aspect ratio:** the plan is calibrated at load (and on resize) for the viewport: when the
  team enters/leaves that frame, then one flight speed for both passes so they fill 20 s exactly
  (about 10.7 m/s at 16:9, 9.5 at 4:5, 8.9 at 9:16; the free-running page flies at 7.5, so
  `?loop=28` is roughly the natural pace). Record and render audio at the same viewport.
- **Exact frames:** step k shows loop time (k mod 1200)/60 and depends on nothing else. Each pass
  starts from a full reset (trail pre-filled along the path, camera at rest on its target, poses,
  gallop, Santa's pompom, seeded stardust), so any seek order gives bit-identical state.
  Time-driven shaders use whole-cycles-per-loop rates (`src/loopNodes.js`: `rad()`, `cyc()`,
  `drift()`); scrolling noise travels a closed circle; snow falls its own span once per loop with
  soft fades; cloud drift becomes one slow swing; the 40 s tree show runs its 4 programs in 20 s.
- **Seek hook** (`window.__loop`, 60 steps/s):
  - `T` (20), `steps` (1200), `k` (current step, any integer), `plan` (segments, speeds, entry times)
  - `pause()`, `resume()`
  - `await seek(k)`: shows step k (forward or backward, k mod 1200) and resolves once it is on screen
  - `telemetry()`: the sound telemetry of all 1200 steps (used by the audio script)
  - `state()`, `probe()`, `retime(n)`: test hooks
- `document.body.dataset.loopStart` is the `performance.now()` at which real-time looping began.

Frame-exact recording: `await __loop.pause()`, then for k = 0..1199 `await __loop.seek(k)` and grab
the canvas. Live tab recording also works (fixed 1/60 s steps): any 20 s window loops.

### Loop audio

```sh
node scripts/loop-audio.mjs out-4x5.wav  --size 540x675   # X 4:5 (same viewport as the video)
node scripts/loop-audio.mjs out-9x16.wav --size 540x960   # 9:16
node scripts/loop-audio.mjs out-16x9.wav --size 960x540 --check
```

Renders the same procedural soundscape as the page (`src/sfx.js`: gallop-synced sleigh bells,
spatial pan, Doppler, whoosh, wind bed, distant church bell, celesta) in an OfflineAudioContext
from the loop's real per-step telemetry, 48 kHz stereo 16-bit WAV, exactly 20.000 s. It renders
3 periods and keeps the 2nd, so tails from the end of the loop already ring at its start. In loop
mode bells sit on an even beat grid, the church bell (at the swoop cut) and celesta (near the end,
its tail wraps the seam) are at fixed loop times with seeded RNG, sustained oscillators are on the
1/T Hz grid and every event time is on a 1/4096 s grid, so each period renders identically:
`--check` reports periods 2 and 3 differing by ~6e-5 at most (−85 dBFS). Needs `npm run dev`.

The live page plays the same loop-synced sound when audio is allowed
(`--autoplay-policy=no-user-gesture-required`, no `sfx=0`).

### Loop tests

`node --test tests/` runs the node tests plus `tests/loop.browser.test.mjs` (Chrome + WebGPU via
Playwright, its own Vite server): plan per aspect (16:9, 4:5, 9:16), team out of frame at every
cut and in frame by 1 s, identical state for direct/sequential/backward seeks and k vs k + 1200,
identical pixels one period later, whole-loop time shifts that leave every pixel unchanged (a
mutation that un-snaps one garland sparkle rate fails it), real-time playback through the wrap.

## Credits (CC0)
- Stag: Quaternius, Ultimate Animated Animal Pack (https://quaternius.com).
- Wooden Santa Sleigh: mint.gg free 3D models (https://mint.gg/free-3d-models/wooden-santa-sleigh).
