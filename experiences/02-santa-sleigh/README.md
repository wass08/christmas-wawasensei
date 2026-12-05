# Christmas Experience #2: Santa's sleigh

Silhouette of Santa's sleigh and nine reindeer (Rudolph leading, 4 pairs) flying through a foggy
moonlit sky over a lit Christmas village. Three.js r187, WebGPU + TSL, orthographic 2.5D layers.

```sh
npm run dev      # http://127.0.0.1:5192/
npm test         # flight logic (node --test)
```

## Modes
- **Cinematic** (default): the team enters off-screen, follows a hand-designed path and leaves the
  other side; empty sky for 1.6 s, then the next pass (moon crossing, village swoop, wave, high glide).
- **Follow**: the leader chases the pointer at a minimum airspeed with a limited turn rate, so it
  carves arcs and circles the cursor. Default page: moving the mouse switches to Follow; after 4.5 s
  idle the team flies off-screen and the passes resume.
- The chain: only Rudolph is driven. Every other body samples the leader's trail at a fixed arc
  distance (`src/flight.js`), so the team flies exactly where the leader flew.

## URL params / keys (for recording)
- `?mode=auto` locks Cinematic (mouse ignored), `?mode=follow` locks Follow.
- `?pass=N` first pass (0 moon, 1 swoop, 2 wave, 3 glide), `?only=N` repeat one pass, `?speed=0.5..2`.
- `?ui=0` hides the mode switch (and the back link on the deployed site).
- Keys: `C` Cinematic, `F` Follow.
- Test ids: `scene-root`, `scene-canvas`, `mode-switch`, `mode-auto`, `mode-follow` (aria-pressed),
  `#app[data-mode|data-lock|data-pass|data-ready|data-backend]`.
