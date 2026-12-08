# Christmas Experience #3: the frosty window

A frosted window at night onto a warm-lit snowy street. Hold to breathe on the glass (it melts and fogs),
drag to draw with a finger (clear wet glass, water rims, drops that run), and the frost slowly grows back
where the glass is wet. Three.js r187, WebGPU + TSL, WebGPU compute.

```sh
npm run dev      # http://127.0.0.1:5194/  (LAN https mirror: npx vite --config vite.lan.config.js -> :5196)
npm test         # handwriting, loop timeline, sfx (node --test)
node scripts/fps.mjs "<url>" 1920 1080
node scripts/loop-check.mjs        # frame 0 vs frame T of ?loop
```

## Techniques
- **Frost:** phase-field crystal growth (Kobayashi model, anisotropic dendritic solidification) on a GPU
  grid, plus a frozen-condensation veil field, fog, water and thickness fields (`src/frost.js`, `src/frostSetup.js`).
- **Glass shading:** `src/glass.js` (forward-scattered backlight, refraction, glints, water meniscus).
- **Street:** thin-lens depth of field: one CoC model for an HDR gather of the street and for bokeh
  sprites with cat's-eye vignetting (`src/street.js`, `src/bokeh.js`). AgX tone mapping.
- **Drops:** deterministic GPU droplet simulation (`src/drops.js`).
- **Props:** procedural hot chocolate mug with curl-noise steam (`src/cup.js`, `src/cup/`); window frame
  with Poly Haven / ambientCG CC0 textures (`src/frame.js`).
- **Sound:** procedural Web Audio (`src/sfx.js`).

## URL params
- `?loop=14` seamless recording loop (frame 0 = fully frosted; breath, then a finger writes
  "Merry Christmas", drops, regrowth). `&text=merry-christmas|heart|tree`, `&layout=two|one`.
  `window.__loop = { T, t, seek(t), pause(), resume() }`.
- `?ui=0` hide UI, `?sfx=0` no sound (M key mutes), `?mobile=1` force the phone path,
  `?frost=edge` frost only around the frame, `?view=street` the street without glass, `?bk=`, `?lights=`.
- Test ids: `scene-root`, `scene-canvas`, `hint`, `sound-toggle`, `title`, `brand-logo`.
