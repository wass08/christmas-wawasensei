/**
 * Dev preview script for src/handwriting.js.
 * Renders "Merry Christmas" (two-line and one-line layouts) plus heart & tree
 * into an SVG file at review/agy-l/merry.svg (and optional PNG via Playwright
 * when invoked with --png).
 *
 * Usage:
 *   node scripts/handwriting-preview.mjs [outSvg] [--png]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { getStrokes, getBounds } from '../src/handwriting.js';

const args = process.argv.slice(2);
const renderPng = args.includes('--png');
const positional = args.filter((a) => !a.startsWith('--'));
const outSvg = positional[0] || 'review/agy-l/merry.svg';
mkdirSync(dirname(outSvg), { recursive: true });

function renderPanel(strokes, { x, y, w, h, title, fingerWidth = 10, showGuides = true }) {
  const b = getBounds(strokes);
  const padX = 28;
  const padTop = 34;
  const padBot = 24;
  const innerW = w - padX * 2;
  const innerH = h - padTop - padBot;
  const scale = Math.min(innerW / Math.max(b.width, 1e-4), innerH / Math.max(b.height, 1e-4));
  const drawnW = b.width * scale;
  const drawnH = b.height * scale;
  const ox = x + padX + (innerW - drawnW) * 0.5 - b.minX * scale;
  // Flip +y (up) -> SVG +y (down)
  const oy = y + padTop + (innerH - drawnH) * 0.5 + b.maxY * scale;

  const toSvg = ([px, py]) => [ox + px * scale, oy - py * scale];
  const baseY = oy; // y = 0 baseline

  const lines = [];
  lines.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#0d1828" stroke="#284263" stroke-width="1.5"/>`);
  lines.push(`<text x="${x + 18}" y="${y + 22}" fill="#9fc2e6" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600">${title}  (${strokes.length} stroke${strokes.length === 1 ? '' : 's'}, ${b.duration.toFixed(2)}s)</text>`);

  if (showGuides) {
    lines.push(`<line x1="${x + padX}" y1="${baseY.toFixed(1)}" x2="${x + w - padX}" y2="${baseY.toFixed(1)}" stroke="#35567c" stroke-width="1" stroke-dasharray="5 5"/>`);
  }

  // Pen-up travel arcs
  for (let i = 0; i < strokes.length - 1; i++) {
    const a = strokes[i].points[strokes[i].points.length - 1];
    const next = strokes[i + 1].points[0];
    const [ax, ay] = toSvg(a);
    const [bx, by] = toSvg(next);
    lines.push(`<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="#f59e0b" stroke-opacity="0.35" stroke-width="1.2" stroke-dasharray="4 4"/>`);
  }

  // Broad warm-finger-cleared glow stroke + crisp centerline
  for (let i = 0; i < strokes.length; i++) {
    const pts = strokes[i].points;
    const d = pts
      .map((p, idx) => {
        const [sx, sy] = toSvg(p);
        return `${idx === 0 ? 'M' : 'L'}${sx.toFixed(2)} ${sy.toFixed(2)}`;
      })
      .join(' ');

    // Simulated finger width on frosted glass
    lines.push(`<path d="${d}" fill="none" stroke="#ffd8a8" stroke-opacity="0.30" stroke-width="${fingerWidth}" stroke-linecap="round" stroke-linejoin="round"/>`);
    // Crisp legible ink stroke
    lines.push(`<path d="${d}" fill="none" stroke="#f8fafc" stroke-width="${Math.max(2.4, fingerWidth * 0.34).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`);

    // Start marker (green dot) & stroke index label
    const [sx0, sy0] = toSvg(pts[0]);
    lines.push(`<circle cx="${sx0.toFixed(1)}" cy="${sy0.toFixed(1)}" r="3.4" fill="#4ade80"/>`);
  }

  return lines.join('\n  ');
}

const twoLine = getStrokes('merry-christmas', { layout: 'two' });
const oneLine = getStrokes('merry-christmas', { layout: 'one' });
const heart = getStrokes('heart');
const tree = getStrokes('tree');

const W = 1120;
const H = 960;

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#070d17"/>
  <text x="24" y="34" fill="#e2eefb" font-family="ui-sans-serif, system-ui, sans-serif" font-size="18" font-weight="700">Frosty Window Handwriting Preview — src/handwriting.js</text>
  <text x="24" y="54" fill="#7da0c4" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12">Wide glow = finger width on frost | White = centerline | Dashed blue = baseline y=0 | Green dot = stroke start | Amber dash = pen-up travel</text>
  ${renderPanel(twoLine, { x: 24, y: 72, w: 1072, h: 420, title: 'Merry Christmas — layout: "two"', fingerWidth: 16 })}
  ${renderPanel(oneLine, { x: 24, y: 508, w: 1072, h: 205, title: 'Merry Christmas — layout: "one"', fingerWidth: 10 })}
  ${renderPanel(heart, { x: 24, y: 729, w: 528, h: 210, title: 'heart', fingerWidth: 12 })}
  ${renderPanel(tree, { x: 568, y: 729, w: 528, h: 210, title: 'tree', fingerWidth: 11 })}
</svg>
`;

writeFileSync(outSvg, svg, 'utf8');
console.log(`Wrote ${outSvg} (${svg.length} bytes)`);

if (renderPng) {
  const { chromium } = await import('playwright');
  const outPng = outSvg.replace(/\.svg$/i, '.png');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:#070d17;">${svg}</body></html>`);
  await page.screenshot({ path: outPng });
  await browser.close();
  console.log(`Wrote ${outPng} (${resolve(outPng)})`);
}
