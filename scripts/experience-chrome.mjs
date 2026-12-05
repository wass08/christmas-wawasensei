// Shared page chrome injected into every experience at build time (the "template" for /N/ pages):
//   - social meta: og:* + twitter:* (absolute URLs, 1200x630 card image from site/og/)
//   - a small back link to the listing, top-left (clear of the title bottom-left and logo bottom-right)
// The back link is hidden with ?loop (recordings) or ?ui=0. It only covers its own small box, so
// dragging anywhere else on the canvas is untouched.
export const SITE = 'https://christmas.wawasensei.dev';
export const SITE_NAME = 'Christmas Experiences · Wawa Sensei';
export const DEFAULT_OG = 'og/christmas-1.jpg';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const meta = (attr, key, content) => ({ tag: 'meta', attrs: { [attr]: key, content }, injectTo: 'head' });

export function socialTags({ title, description, url, image, imageAlt }) {
  return [
    meta('name', 'description', description),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:site_name', SITE_NAME),
    meta('property', 'og:title', title),
    meta('property', 'og:description', description),
    meta('property', 'og:url', url),
    meta('property', 'og:image', image),
    meta('property', 'og:image:width', '1200'),
    meta('property', 'og:image:height', '630'),
    meta('property', 'og:image:alt', imageAlt),
    meta('name', 'twitter:card', 'summary_large_image'),
    meta('name', 'twitter:title', title),
    meta('name', 'twitter:description', description),
    meta('name', 'twitter:image', image),
  ];
}

// As an HTML string, for the static listing page.
export const socialHtml = (o) => socialTags(o)
  .map(({ attrs }) => `<meta ${Object.entries(attrs).map(([k, v]) => `${k}="${esc(v)}"`).join(' ')} />`)
  .join('\n  ');

const BACK_CSS = `
@font-face { font-family: 'Xmas Chrome Mono'; font-style: normal; font-weight: 500; font-display: swap; src: url('/jetbrains-mono-500-latin.woff2') format('woff2'); }
.xmas-back {
  position: fixed; z-index: 10;
  left: max(3.2vmin, 18px, env(safe-area-inset-left)); top: max(3.2vmin, 18px, env(safe-area-inset-top));
  display: inline-flex; align-items: center; gap: 0.7em;
  padding: 10px 12px; margin: -10px -12px; border-radius: 999px;
  font: 500 11px/1 'JetBrains Mono', 'Xmas Chrome Mono', ui-monospace, monospace;
  letter-spacing: 0.22em; text-transform: uppercase; text-decoration: none;
  color: #d9b878; text-shadow: 0 1px 6px rgba(10, 2, 4, 0.6);
  opacity: 0; animation: xmas-back-in 1.6s ease 0.6s forwards;
  -webkit-tap-highlight-color: transparent; user-select: none; -webkit-user-select: none;
  transition: color 0.25s ease;
}
@keyframes xmas-back-in { to { opacity: 0.72; } }
.xmas-back svg { width: 1.05em; height: 1.05em; flex: none; transition: transform 0.3s cubic-bezier(.2,.7,.2,1); filter: drop-shadow(0 1px 4px rgba(10, 2, 4, 0.6)); }
.xmas-back:hover, .xmas-back:focus-visible { color: #f4ecdf; animation: none; opacity: 1; }
.xmas-back:hover svg, .xmas-back:focus-visible svg { transform: translateX(-3px); }
.xmas-back:focus-visible { outline: 1px solid rgba(217, 184, 120, 0.6); outline-offset: 2px; }
html.xmas-no-ui .xmas-back { display: none !important; }
@media (prefers-reduced-motion: reduce) { .xmas-back { animation-duration: 0.01s; animation-delay: 0s; } }
`.trim();

// ?loop (any value) or ?ui=0 hides the chrome; runs in <head> so it never flashes.
const HIDE_JS = `(function(){var q=new URLSearchParams(location.search);if(q.has('loop')||q.get('ui')==='0')document.documentElement.classList.add('xmas-no-ui');})();`;

const BACK_HTML = `<a class="xmas-back" href="/" data-testid="back-button" aria-label="Back to all Christmas experiences" draggable="false"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg><span>All experiences</span></a>`;

// Vite plugin. `order: 'post'` keeps Vite from rewriting the root-absolute font / image URLs to /<slug>/.
export function experienceChrome(x) {
  const tags = [
    ...socialTags({
      title: `${x.name} ${x.number} · Wawa Sensei`,
      description: x.subtitle,
      url: `${SITE}/${x.slug}/`,
      image: `${SITE}/${x.og ?? DEFAULT_OG}`,
      imageAlt: `${x.name} ${x.number}`,
    }),
    { tag: 'script', children: HIDE_JS, injectTo: 'head' },
    { tag: 'style', children: BACK_CSS, injectTo: 'head' },
  ];
  return {
    name: 'xmas-experience-chrome',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => ({ html: html.replace(/<body([^>]*)>/, `<body$1>\n  ${BACK_HTML}`), tags }),
    },
  };
}
