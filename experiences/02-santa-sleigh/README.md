# Christmas Experience #2: Santa's sleigh

Santa's sleigh and nine reindeer (Rudolph leading, 4 pairs) flying through a foggy moonlit sky
over a lit 3D Christmas village. Three.js r187, WebGPU + TSL.

```sh
npm run dev      # http://127.0.0.1:5192/
npm test         # node tests + loop browser tests (Chrome/WebGPU)
node scripts/loop-audio.mjs out.wav --size 540x675   # seamless 24 s loop soundtrack (see below)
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

## Seamless loop: `?loop` (24 s, one continuous shot)

`http://127.0.0.1:5192/?loop&mode=auto&ui=0` plays a deterministic shot that repeats **exactly
every 24 s** with **no cuts** (bare `?loop` = 24 s; `?loop=T` accepts 12–120 s in whole 1/60 s
steps, the same shot is retimed to T; 24 s lets the pass breathe, 20 s feels rushed). It implies
Cinematic (mouse and C/F keys ignored) and hides the UI; the title and logo are at full opacity from
frame 0 (no intro).

- **The shot** (times for 24 s): frame 0 is the empty village and the big tree, wide and high. The
  camera leans and zooms gently toward the right as the team comes out of the mist beyond the
  right edge (~1.5 s), tightens on the tree as the team dives and skims over the star (10.6 s,
  the hero beat), widens as the team turns toward the camera, banks and leaves past the left edge
  (gone by 19.5 s), then eases back to its exact start pose while the stardust fades (all of it
  gone by ~22.3 s). Frame 1439 flows into frame 0 like any other pair of frames.
- **Camera** (`src/loopShot.js`): a closed path through 5 poses on the loop phase (position,
  target, lens), interpolated by a periodic C2 cubic spline, plus a light look-at lean toward the
  team (Gaussian-smoothed team centre, C2 window that is zero near the wrap) and a tiny breathing
  sway on whole-cycles-per-loop rates. It is a pure function of loop time: position, target and FOV
  are continuous with continuous velocity and acceleration everywhere, including across the wrap.
- **Team**: one pass along `HERO_PATH` (`src/loopShot.js`); the leader's arc length is analytic
  (approach speed easing smoothly into the hero speed around the star).
- **Per aspect ratio**, calibrated at load and on resize with a CPU scan of the analytic camera and
  path: the path spreads with the frame's horizontal coverage, then the start point and two speeds
  are solved so the team enters at 1.5 s, has its middle over the star at 0.44 T and has fully left
  by T − 4.5 s. Narrow frames use a closer lens than the regular page (`loopFov`: 4:5 and 9:16
  keep √(aspect/1.6) of the 16:9 width), so the village and the team read bigger in vertical cuts.
  Approach/hero speeds: about 8.9/8.0 m/s at 16:9, 6.5/7.1 at 4:5 (540x675), 5.9/7.0 at 9:16
  (540x960). Record and render audio at the same viewport. `&zoom=Z` still tightens or widens.
- **Exact frames:** step k shows loop time (k mod 1440)/60 and depends on nothing else. The team is
  far outside the frame at k = 0, where the flight state (trail pre-filled along the path, poses,
  gallop, Santa's pompom, seeded stardust) resets, so any seek order gives bit-identical state.
  Stardust stops emitting once the team has left, so nothing is alive at the wrap.
  Time-driven shaders use whole-cycles-per-loop rates (`src/loopNodes.js`: `rad()`, `cyc()`,
  `drift()`); scrolling noise travels a closed circle; snow falls its own span once per loop with
  soft fades; cloud drift becomes one slow swing; the 40 s tree show runs its 4 programs in one loop.
- **Seek hook** (`window.__loop`, 60 steps/s):
  - `T` (24), `steps` (1440), `k` (current step, any integer), `plan` (enter / hero / leave times,
    speeds, sound events)
  - `pause()`, `resume()`
  - `await seek(k)`: shows step k (forward or backward, k mod 1440) and resolves once it is on screen
  - `cameraAt(k)`: the camera pose at step k (`{pos, look, fov}`), analytic, no seek
  - `telemetry()`: the sound telemetry of all 1440 steps (used by the audio script)
  - `state()`, `probe()`, `retime(n)`, `setTeamVisible(bool)`: test hooks
- `document.body.dataset.loopStart` is the `performance.now()` at which real-time looping began.

Frame-exact recording: `await __loop.pause()`, then for k = 0..1439 `await __loop.seek(k)` and grab
the canvas. Live tab recording also works (fixed 1/60 s steps): any 24 s window loops.

### Loop audio

```sh
node scripts/loop-audio.mjs out-4x5.wav  --size 540x675   # X 4:5 (same viewport as the video)
node scripts/loop-audio.mjs out-9x16.wav --size 540x960   # 9:16
node scripts/loop-audio.mjs out-16x9.wav --size 960x540 --check
```

Renders the same procedural soundscape as the page (`src/sfx.js`: gallop-synced sleigh bells,
spatial pan, Doppler, whoosh, wind bed, distant church bell, celesta) in an OfflineAudioContext
from the loop's real per-step telemetry, 48 kHz stereo 16-bit WAV, exactly 24.000 s (`--loop T`
for other periods). It renders 3 periods and keeps the 2nd, so tails from the end of the loop
already ring at its start. In loop mode bells sit on an even beat grid, the church bell (0.5 s,
over the empty village) and celesta (0.5 s after the team has left, its tail wraps the seam) are at
fixed loop times with seeded RNG, sustained oscillators are on the 1/T Hz grid and every event time
is on a 1/4096 s grid, so each period renders identically: `--check` reports how far periods 2 and
3 differ. Needs `npm run dev`.

The live page plays the same loop-synced sound when audio is allowed
(`--autoplay-policy=no-user-gesture-required`, no `sfx=0`).

### Loop tests

`node --test tests/` runs the node tests (`tests/loopShot.test.js`: the periodic spline is C2 at
every knot and across the wrap, the camera path is closed and stays in the open foreground) plus
`tests/loop.browser.test.mjs` (Chrome + WebGPU via Playwright, its own Vite server), at 16:9, 4:5
and 9:16: zero team/stardust pixels (team hidden vs shown) in the first and last second, team in
frame by 2.2 s and over the tree at the hero beat, seam difference (1439 → 0) no larger than other
neighbouring pairs, camera pose at step 1440 equal to step 0 and its acceleration/jerk across the
wrap no larger than anywhere else; identical state for direct/sequential/backward seeks and k vs
k + 1440, identical pixels one period later, whole-loop time shifts that leave every pixel unchanged,
`?loop=20` still valid, real-time playback through the wrap.

## Credits (CC0)
- Stag: Quaternius, Ultimate Animated Animal Pack (https://quaternius.com).
- Wooden Santa Sleigh: mint.gg free 3D models (https://mint.gg/free-3d-models/wooden-santa-sleigh).
