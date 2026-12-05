# Christmas Experience #2: Santa's sleigh

Santa's sleigh and nine reindeer (Rudolph leading, 4 pairs) flying through a foggy moonlit sky
over a lit 3D Christmas village. Three.js r187, WebGPU + TSL.

```sh
npm run dev      # http://127.0.0.1:5192/
npm test         # flight logic (node --test)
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
- Keys: `C` Cinematic, `F` Follow.
- Test ids: `scene-root`, `scene-canvas`, `mode-switch`, `mode-auto`, `mode-follow` (aria-pressed),
  `#app[data-mode|data-lock|data-pass|data-ready|data-backend]`.

## Credits (CC0)
- Stag: Quaternius, Ultimate Animated Animal Pack (https://quaternius.com).
- Wooden Santa Sleigh: mint.gg free 3D models (https://mint.gg/free-3d-models/wooden-santa-sleigh).
