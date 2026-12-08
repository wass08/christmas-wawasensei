# christmas.wawasensei.dev

Interactive Christmas experiences (Three.js r187, WebGPU + TSL) by Wawa Sensei.

| # | Experience | Path |
|---|---|---|
| 1 | Glass bauble on a satin ribbon: pull it, let go | [`/1/`](https://christmas.wawasensei.dev/1/) (`experiences/01-glass-bauble`) |
| 2 | Santa's sleigh and reindeer over a foggy 3D village: cinematic passes, or the team follows the mouse | [`/2/`](https://christmas.wawasensei.dev/2/) (`experiences/02-santa-sleigh`, dev port 5192) |
| 3 | A frosted window at night: breathe on the glass, draw in the frost, it grows back | [`/3/`](https://christmas.wawasensei.dev/3/) (`experiences/03-frosty-window`, dev port 5194) |

```sh
npm install                 # installs all experiences (npm workspaces)
npm run build               # dist/: listing at /, experience N at /N/
npm run preview             # http://127.0.0.1:5200/
npm run dev -w experiences/01-glass-bauble   # dev one experience (port 5191)
```

Add an experience: create `experiences/NN-name/` (own Vite project with fixed dev port), add an entry to `site/experiences.json` (it controls the order: first entry is shown first), then generate a thumbnail with `node scripts/thumbs.mjs NN-name http://127.0.0.1:<port>/`.

Shared page chrome (`scripts/experience-chrome.mjs`, injected at build time into every `/N/` page, so new experiences get it for free):
- og/twitter meta (`summary_large_image`, absolute URLs). The card image is the entry's `"og"` field in `experiences.json` (1200x630 JPG in `site/og/`, served from `/og/`). The listing at `/` uses the first entry's OG image.
- a small "All experiences" back link, top-left (`[data-testid="back-button"]`). It's hidden with `?loop` (any value) or `?ui=0` for recordings. It only covers its own box, so it never blocks dragging.

Smoke test (production build): `npm run build && npm run preview`, then `node scripts/smoke.mjs http://localhost:5200 review`.

Deployed on Vercel from `main`; DNS for `christmas.wawasensei.dev` is a Cloudflare CNAME (DNS only) to Vercel.
