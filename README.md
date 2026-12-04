# christmas.wawasensei.dev

Interactive Christmas experiences (Three.js r187, WebGPU + TSL) by Wawa Sensei.

| # | Experience | Path |
|---|---|---|
| 1 | Glass bauble on a satin ribbon: pull it, let go | [`/1/`](https://christmas.wawasensei.dev/1/) (`experiences/01-glass-bauble`) |

```sh
npm install                 # installs all experiences (npm workspaces)
npm run build               # dist/: listing at /, experience N at /N/
npm run preview             # http://127.0.0.1:5200/
npm run dev -w experiences/01-glass-bauble   # dev one experience (port 5191)
```

Add an experience: create `experiences/NN-name/` (own Vite project with fixed dev port), add an entry to `site/experiences.json` (it controls the order: first entry is shown first), then generate a thumbnail with `node scripts/thumbs.mjs NN-name http://127.0.0.1:<port>/`.

Deployed on Vercel from `main`; DNS for `christmas.wawasensei.dev` is a Cloudflare CNAME (DNS only) to Vercel.
