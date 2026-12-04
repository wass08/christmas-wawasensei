# Christmas Experience #1 — glass bauble (Three.js r187, WebGPU + TSL)

```sh
npm install
npm run dev          # http://127.0.0.1:5191/  (fixed port, --strictPort)
npm run build
node --test tests/   # physics, GPU snow, loop maths, browser loop + title checks
```

Drag the ball on its ribbon, click to yank it (snow-globe flurry), drag the background to orbit, scroll to zoom.

## Seamless loop: `?loop=T`

`http://127.0.0.1:5191/?loop=10` repeats **exactly every 10 s**. A bare `?loop` means 10 s. The period is clamped to 2–120 s and rounded to whole 1/60 s steps.

- Every animated thing shares the period. Fairy lights, twinkle, star, lanterns, window flicker, chimney smoke, ribbon, ornament sway/twist, camera follow and film grain each make a whole number of cycles per loop. Noise that used to scroll now travels on a closed circle. The idle twist swings ±18° once per loop instead of drifting round.
- Snow wraps instead of respawning at random. Each ambient flake falls a fixed span once per loop, fading in at the top of its path and out at the bottom.
- No intro: the springs (sway, wobble, slosh, bow tails, camera follow) are pre-rolled for about 150 s of simulation before the first frame. t = 0 is already steady state, and the logo and title are on screen with no fade.
- Any T-second window of the recording loops, so start the recorder whenever. Don't click or drag while recording; that breaks the loop until the springs settle again.
- Light show: the 28 s four-program show would change program every 2.5 s in a short loop, so loops under 20 s hold **twinkle**. Use `&lights=cycle` to force the full show compressed into the loop, or `&lights=chase|twinkle|rise|alternate` to pick one program.
- `document.body.dataset.loopStart` is the `performance.now()` at which looping frames began.

### Pull inside the loop: `&pull=S`

`?loop=20&pull=2` shows the globe being pulled every loop, starting at 2 s:
- an eased 0.55 s drag down-left, a 0.35 s hold, and a release at 2.9 s;
- all 20,000 flakes are in the air from about 4 s and drift down over the next ~15 s;
- the last slow crystals land about 1.7 s into the next loop, before the next pull.

The release uses exactly what a mouse release does, minus the random rock direction. The flurry is analytic: each flake flies a closed path, swirling in whole turns, and lands back on its own resting spot. The springs are pre-rolled through many pulls, so the loop is still exact. Use loops of 20 s or more for a natural settle; shorter loops cap the flight times to fit.

Manual pull (normal mode, 540x675 CSS viewport): the ball centre is at about (275, 369). Grab the glass about 30 px below it, drag (-110, +110) px over about 0.5 s, hold 0.35 s, release.

## Sound (`src/sfx.js`)

All sounds are synthesized live with Web Audio. There are no sample files and no licences to manage.

| Moment | Sound |
|---|---|
| Touch the ball (press) | light tap on thin glass + one tiny bell |
| Drag | soft satin-ribbon rustle that follows drag speed |
| Release after a pull | glass bauble chime, sleigh-bell shake, snow-globe swish circling left/right, glitter sparkle thinning out as the flakes settle, short celesta run; everything scales with how far it was pulled |
| Click (yank) | brighter chime, short jingle, a little glitter |

- Browsers need one user gesture before audio plays. The first click or key anywhere unlocks it; grabbing the ball counts.
- Scripted recording: launch Chrome with `--autoplay-policy=no-user-gesture-required`, or click the background once.
- `M` toggles mute; `?sfx=0` turns sound off entirely.
- `?loop&pull`: the scripted pull plays the same seeded sounds every period, so the audio loops too. Nothing plays during the silent pre-roll.
- The tab recorder must capture **tab audio**.

## Title

Bottom-left, mirroring the Wawa Sensei logo's safe margin:
- "Christmas Experience" is Cormorant Garamond 500 italic, #f4ecdf, -0.01em, with a soft dark shadow.
- "#1" is JetBrains Mono 500, uppercase, 0.22em tracking, #d9b878.

Both fonts are self-hosted from Google Fonts under the SIL OFL 1.1 (licences in `public/fonts/`), so recording works offline. The page waits for them before showing, so there's no font swap. Selectors: `[data-testid="title"]`, `[data-testid="brand-logo"]`, `[data-testid="scene-canvas"]`.
