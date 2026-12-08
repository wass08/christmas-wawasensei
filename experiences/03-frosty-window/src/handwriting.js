/**
 * Cursive handwriting & window-drawing stroke paths for the frosty window.
 *
 * Coordinate convention:
 *   - Right-handed 2D space: +x right, +y up.
 *   - Bounding width is normalized to 1.0 (x in [0, 1]).
 *   - Primary writing baseline lies at y = 0.
 *     - In layout: 'one', "Merry Christmas" sits on baseline y = 0.
 *     - In layout: 'two', "Christmas" sits on baseline y = 0 and "Merry" is
 *       horizontally centered above it at y = +lineSpacing.
 *   - Every point is [x, y, t], where t (seconds) increases monotonically along
 *     human-paced kinematics (slower on high-curvature turns & cusps, faster on
 *     long straights, natural pen-up pauses between words and diacritics).
 *
 * Public API:
 *   - getStrokes(name, { layout = 'two', duration } = {})
 *       name: 'merry-christmas' | 'merry' | 'heart' | 'tree'
 *       layout: 'two' | 'one'  (used for 'merry-christmas')
 *       duration: optional total playback duration in seconds (default natural pace)
 *       returns: Array<{ label: string, points: Array<[number, number, number]> }>
 *   - sampleAt(strokes, t)
 *       returns: { down: boolean, x: number, y: number, speed: number, strokeIndex: number, progress: number }
 *   - getBounds(strokes)
 *       returns: { minX, maxX, minY, maxY, width, height, duration }
 *   - STROKE_NAMES: ['merry-christmas', 'heart', 'tree']
 */

export const STROKE_NAMES = ['merry-christmas', 'heart', 'tree'];

const DEFAULT_DURATIONS = {
  'merry-christmas': 5.4,
  heart: 2.2,
  tree: 2.8,
};

// ---------------------------------------------------------------------------
// Cubic Bezier path sampling & human-paced kinematics
// ---------------------------------------------------------------------------

function evalCubic(p0, p1, p2, p3, u) {
  const m = 1 - u;
  const m2 = m * m;
  const u2 = u * u;
  return [
    m2 * m * p0[0] + 3 * m2 * u * p1[0] + 3 * m * u2 * p2[0] + u2 * u * p3[0],
    m2 * m * p0[1] + 3 * m2 * u * p1[1] + 3 * m * u2 * p2[1] + u2 * u * p3[1],
  ];
}

/** Flatten a cubic-Bezier command list into dense 2D polyline points. */
function flattenPath(cmds, stepsPerSeg = 18) {
  const pts = [];
  let cur = [0, 0];
  let prevCtrl = null;

  const pushPt = (p) => {
    if (pts.length > 0) {
      const last = pts[pts.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1e-6) return;
    }
    pts.push(p);
  };

  for (const cmd of cmds) {
    const op = cmd[0];
    if (op === 'M') {
      cur = [cmd[1], cmd[2]];
      prevCtrl = null;
      pushPt(cur);
    } else if (op === 'L') {
      const end = [cmd[1], cmd[2]];
      const dist = Math.hypot(end[0] - cur[0], end[1] - cur[1]);
      const n = Math.max(2, Math.ceil(dist * 10));
      for (let i = 1; i <= n; i++) {
        const u = i / n;
        pushPt([cur[0] + (end[0] - cur[0]) * u, cur[1] + (end[1] - cur[1]) * u]);
      }
      cur = end;
      prevCtrl = null;
    } else if (op === 'Q') {
      const q1 = [cmd[1], cmd[2]];
      const end = [cmd[3], cmd[4]];
      const c1 = [cur[0] + (2 / 3) * (q1[0] - cur[0]), cur[1] + (2 / 3) * (q1[1] - cur[1])];
      const c2 = [end[0] + (2 / 3) * (q1[0] - end[0]), end[1] + (2 / 3) * (q1[1] - end[1])];
      for (let i = 1; i <= stepsPerSeg; i++) {
        pushPt(evalCubic(cur, c1, c2, end, i / stepsPerSeg));
      }
      prevCtrl = c2;
      cur = end;
    } else if (op === 'C' || op === 'S') {
      let c1, c2, end;
      if (op === 'C') {
        c1 = [cmd[1], cmd[2]];
        c2 = [cmd[3], cmd[4]];
        end = [cmd[5], cmd[6]];
      } else {
        c1 = prevCtrl ? [2 * cur[0] - prevCtrl[0], 2 * cur[1] - prevCtrl[1]] : cur;
        c2 = [cmd[1], cmd[2]];
        end = [cmd[3], cmd[4]];
      }
      const chord = Math.hypot(end[0] - cur[0], end[1] - cur[1]);
      const hull =
        Math.hypot(c1[0] - cur[0], c1[1] - cur[1]) +
        Math.hypot(c2[0] - c1[0], c2[1] - c1[1]) +
        Math.hypot(end[0] - c2[0], end[1] - c2[1]);
      const n = Math.max(8, Math.min(32, Math.round(stepsPerSeg * Math.max(0.5, (hull + chord) * 0.45))));
      for (let i = 1; i <= n; i++) {
        pushPt(evalCubic(cur, c1, c2, end, i / n));
      }
      prevCtrl = c2;
      cur = end;
    }
  }
  return pts;
}

/** Resample a 2D polyline to nearly uniform arc-length spacing while preserving sharp cusps. */
function resamplePolyline(pts, step = 0.032) {
  if (pts.length <= 2) return pts.slice();
  const out = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    let ax = pts[i - 1][0], ay = pts[i - 1][1];
    const bx = pts[i][0], by = pts[i][1];
    let segLen = Math.hypot(bx - ax, by - ay);
    if (segLen < 1e-8) continue;

    // Detect sharp cusp at previous vertex -> preserve exact cusp corner
    if (i > 1 && i < pts.length - 1) {
      const px = pts[i - 2][0], py = pts[i - 2][1];
      const v1x = ax - px, v1y = ay - py;
      const v2x = bx - ax, v2y = by - ay;
      const d1 = Math.hypot(v1x, v1y);
      const d2 = segLen;
      if (d1 > 1e-6 && d2 > 1e-6) {
        const cosA = (v1x * v2x + v1y * v2y) / (d1 * d2);
        if (cosA < 0.25) {
          const last = out[out.length - 1];
          if (Math.hypot(ax - last[0], ay - last[1]) > step * 0.25) {
            out.push([ax, ay]);
          }
          carry = 0;
        }
      }
    }

    while (carry + segLen >= step) {
      const need = step - carry;
      const u = need / segLen;
      ax += (bx - ax) * u;
      ay += (by - ay) * u;
      out.push([ax, ay]);
      segLen -= need;
      carry = 0;
    }
    carry += segLen;
  }
  const end = pts[pts.length - 1];
  const last = out[out.length - 1];
  if (Math.hypot(end[0] - last[0], end[1] - last[1]) > step * 0.15) {
    out.push(end);
  } else {
    out[out.length - 1] = end;
  }
  return out;
}

/** Apply gentle rightward cursive italic slant around baseline y = 0. */
function slantPoints(pts, shear = 0.145) {
  return pts.map(([x, y]) => [x + y * shear, y]);
}

function translatePoints(pts, dx, dy) {
  return pts.map(([x, y]) => [x + dx, y + dy]);
}

/**
 * Assign natural human-paced timestamps to normalized strokes using the
 * two-thirds power law (v ~ (1 + c*|kappa|)^(-1/3)) plus stroke-end ease-in/out
 * and natural pen-up pauses between strokes.
 */
function timeStrokes(rawStrokes, totalDuration) {
  const timed = [];
  let cursor = 0;

  for (let sIdx = 0; sIdx < rawStrokes.length; sIdx++) {
    const stroke = rawStrokes[sIdx];
    const pts = stroke.pts;
    if (sIdx > 0) {
      const prevEnd = rawStrokes[sIdx - 1].pts[rawStrokes[sIdx - 1].pts.length - 1];
      const nextStart = pts[0];
      const jump = Math.hypot(nextStart[0] - prevEnd[0], nextStart[1] - prevEnd[1]);
      // Base pause from stroke metadata + travel time for lifted fingertip
      const pause = (stroke.pauseBefore ?? 0.16) + Math.min(0.28, jump * 0.24);
      cursor += pause;
    }

    if (pts.length === 1) {
      timed.push({ label: stroke.label, points: [[pts[0][0], pts[0][1], cursor]] });
      continue;
    }

    // Compute per-segment arc lengths and discrete turning angles (curvature proxy)
    const segLens = [];
    let arcTotal = 0;
    for (let i = 1; i < pts.length; i++) {
      const ds = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      segLens.push(ds);
      arcTotal += ds;
    }

    const vertexKappa = new Float64Array(pts.length);
    for (let i = 1; i < pts.length - 1; i++) {
      const ax = pts[i][0] - pts[i - 1][0];
      const ay = pts[i][1] - pts[i - 1][1];
      const bx = pts[i + 1][0] - pts[i][0];
      const by = pts[i + 1][1] - pts[i][1];
      const la = Math.hypot(ax, ay);
      const lb = Math.hypot(bx, by);
      if (la > 1e-7 && lb > 1e-7) {
        const cosA = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)));
        const turn = Math.acos(cosA); // 0 = straight, pi = cusp reversal
        const meanLen = 0.5 * (la + lb);
        vertexKappa[i] = turn / Math.max(meanLen, 1e-4);
      }
    }
    // Smooth curvature slightly over a 3-point neighborhood for organic speed transitions
    const smoothKappa = new Float64Array(pts.length);
    for (let i = 0; i < pts.length; i++) {
      const k0 = vertexKappa[Math.max(0, i - 1)];
      const k1 = vertexKappa[i];
      const k2 = vertexKappa[Math.min(pts.length - 1, i + 1)];
      smoothKappa[i] = 0.25 * k0 + 0.5 * k1 + 0.25 * k2;
    }

    const baseSpeed = stroke.speedMul ? 0.52 * stroke.speedMul : 0.52;
    const outPts = [[pts[0][0], pts[0][1], cursor]];
    let arcSoFar = 0;

    for (let i = 1; i < pts.length; i++) {
      const ds = segLens[i - 1];
      const sMid = (arcSoFar + ds * 0.5) / Math.max(arcTotal, 1e-6);
      arcSoFar += ds;

      // Curvature slowdown (2/3 power law): slows markedly on tight loops & cusps
      const kSeg = 0.5 * (smoothKappa[i - 1] + smoothKappa[i]);
      const curveFactor = 1 / Math.pow(1 + 0.045 * kSeg, 0.38);

      // Gentle finger touch-down acceleration and lift-off deceleration
      const startEase = 0.42 + 0.58 * Math.min(1, sMid / 0.07);
      const endEase = 0.46 + 0.54 * Math.min(1, (1 - sMid) / 0.07);
      const v = Math.max(0.08, baseSpeed * curveFactor * Math.min(startEase, endEase));

      cursor += Math.max(1e-4, ds / v);
      outPts.push([pts[i][0], pts[i][1], cursor]);
    }

    timed.push({ label: stroke.label, points: outPts });
  }

  // Scale all timestamps cleanly so the last point lands exactly on totalDuration
  const rawEnd = cursor > 1e-6 ? cursor : 1;
  const scale = totalDuration / rawEnd;
  for (const s of timed) {
    for (const p of s.points) {
      p[2] *= scale;
    }
  }
  return timed;
}

// ---------------------------------------------------------------------------
// Cursive word definitions (design units: baseline = 0, x-height = 1, cap = 2)
// ---------------------------------------------------------------------------

/** Connected cursive "Merry" as one fluid continuous stroke. */
function buildMerry() {
  const cmds = [
    // Capital M: classic sweeping cursive entry cane -> left stem -> two open graceful arches -> connector to e
    ['M', -0.10, 1.66],
    ['C', 0.02, 2.02, 0.34, 2.06, 0.36, 1.68],
    ['C', 0.38, 1.18, 0.28, 0.52, 0.22, 0.06],
    // Retrace up into first open arch
    ['C', 0.44, 0.98, 0.68, 1.96, 1.04, 1.96],
    ['C', 1.32, 1.96, 1.30, 1.02, 1.28, 0.14],
    // Retrace up into second open arch
    ['C', 1.52, 1.04, 1.76, 1.92, 2.08, 1.92],
    ['C', 2.34, 1.92, 2.32, 0.88, 2.30, 0.10],
    // Flowing exit tail from M into e
    ['C', 2.30, 0.00, 2.48, 0.04, 2.70, 0.28],

    // Lowercase e: diagonal up-right -> open eye loop -> down left -> round baseline -> connector to r
    ['C', 2.94, 0.54, 3.26, 0.72, 3.24, 0.92],
    ['C', 3.22, 1.06, 2.94, 1.06, 2.82, 0.84],
    ['C', 2.68, 0.56, 2.74, 0.04, 3.12, 0.04],
    ['C', 3.36, 0.04, 3.52, 0.16, 3.68, 0.36],

    // First lowercase r: crisp peak -> gentle cursive top shoulder dip -> down stem -> baseline -> connector
    ['C', 3.82, 0.56, 3.92, 0.86, 3.98, 1.06],
    ['C', 4.08, 0.92, 4.24, 0.90, 4.38, 0.98],
    ['C', 4.34, 0.66, 4.30, 0.30, 4.32, 0.10],
    ['C', 4.34, 0.00, 4.52, 0.06, 4.72, 0.34],

    // Second lowercase r: matching shoulder with subtle handwritten variation
    ['C', 4.86, 0.54, 4.96, 0.84, 5.02, 1.04],
    ['C', 5.12, 0.90, 5.28, 0.88, 5.42, 0.96],
    ['C', 5.38, 0.64, 5.34, 0.28, 5.36, 0.10],
    ['C', 5.38, 0.00, 5.56, 0.08, 5.74, 0.44],

    // Lowercase y: round u-cup -> straight descender -> open lower loop -> graceful upward-right flourish
    ['C', 5.84, 0.68, 5.92, 0.90, 5.96, 1.02],
    ['C', 5.90, 0.62, 5.88, 0.10, 6.16, 0.04],
    ['C', 6.42, 0.00, 6.56, 0.50, 6.64, 1.00],
    // Pull straight down into descender
    ['C', 6.60, 0.34, 6.56, -0.34, 6.46, -0.74],
    // Generous open descender loop turning up-right across stem
    ['C', 6.38, -1.00, 6.02, -1.00, 5.96, -0.68],
    ['C', 5.90, -0.36, 6.36, -0.02, 7.06, 0.36],
  ];

  const pts = slantPoints(resamplePolyline(flattenPath(cmds, 18), 0.04));
  return [{ label: 'Merry', pts, pauseBefore: 0 }];
}

/**
 * Connected cursive "Christmas":
 *   1. Main connected word stroke: C-h-r-i-s-t-m-a-s
 *   2. i-dot stroke
 *   3. t-cross stroke
 */
function buildChristmas() {
  const wordCmds = [
    // Capital C: upper-right inward curl -> wide open crown & belly -> baseline -> sweep up into h
    ['M', 1.24, 1.66],
    ['C', 1.28, 1.94, 0.96, 2.06, 0.64, 1.94],
    ['C', 0.18, 1.76, -0.02, 1.18, 0.06, 0.62],
    ['C', 0.14, 0.12, 0.58, -0.02, 1.06, 0.10],
    ['C', 1.32, 0.16, 1.54, 0.38, 1.76, 0.78],

    // Lowercase h: tall open ascender loop -> clean straight stem down -> retrace -> rounded hump
    ['C', 1.98, 1.18, 2.24, 1.74, 2.16, 1.98],
    ['C', 2.08, 2.12, 1.84, 2.02, 1.78, 1.68],
    ['C', 1.70, 1.20, 1.68, 0.54, 1.68, 0.06],
    // Retrace up stem & over h-arch
    ['C', 1.76, 0.64, 1.96, 1.04, 2.22, 1.02],
    ['C', 2.44, 1.00, 2.46, 0.52, 2.46, 0.12],
    ['C', 2.46, 0.00, 2.66, 0.06, 2.86, 0.34],

    // Lowercase r: crisp top peak -> subtle shoulder dip -> down stem -> baseline
    ['C', 3.00, 0.54, 3.10, 0.84, 3.16, 1.04],
    ['C', 3.26, 0.90, 3.42, 0.88, 3.56, 0.96],
    ['C', 3.52, 0.64, 3.48, 0.28, 3.50, 0.10],
    ['C', 3.52, 0.00, 3.70, 0.08, 3.88, 0.38],

    // Lowercase i: up to clean tip -> straight back down -> baseline exit
    ['C', 4.00, 0.60, 4.10, 0.84, 4.16, 1.02],
    ['C', 4.14, 0.68, 4.12, 0.32, 4.16, 0.10],
    ['C', 4.20, 0.00, 4.42, 0.06, 4.64, 0.36],

    // Lowercase s: diagonal up to pointed apex -> round right belly -> crisp bottom tuck -> exit right
    ['C', 4.80, 0.58, 4.94, 0.86, 5.02, 1.05],
    ['C', 5.30, 0.82, 5.48, 0.52, 5.38, 0.24],
    ['C', 5.28, 0.00, 4.88, -0.02, 4.74, 0.20],
    ['C', 4.68, 0.30, 4.94, 0.12, 5.22, 0.08],
    ['C', 5.44, 0.06, 5.60, 0.22, 5.74, 0.56],

    // Lowercase t: tall clean unlooped stem up to 1.72 -> straight down -> baseline exit
    ['C', 5.88, 0.90, 5.98, 1.36, 6.06, 1.74],
    ['C', 6.04, 1.20, 6.00, 0.54, 6.04, 0.12],
    ['C', 6.06, 0.00, 6.26, 0.06, 6.44, 0.38],

    // Lowercase m: three distinct flowing rounded humps
    // Hump 1
    ['C', 6.54, 0.72, 6.66, 1.02, 6.82, 1.02],
    ['C', 6.96, 1.02, 6.98, 0.54, 6.98, 0.10],
    // Hump 2
    ['C', 7.06, 0.66, 7.22, 1.02, 7.42, 1.02],
    ['C', 7.58, 1.02, 7.60, 0.54, 7.60, 0.10],
    // Hump 3
    ['C', 7.68, 0.66, 7.84, 1.02, 8.04, 1.02],
    ['C', 8.20, 1.02, 8.22, 0.50, 8.22, 0.12],
    ['C', 8.22, 0.00, 8.42, 0.06, 8.64, 0.36],

    // Lowercase a: sweep up-right to top-right of oval -> smooth round CCW oval -> right stem down
    ['C', 8.78, 0.66, 8.98, 0.96, 9.22, 0.90],
    // Smooth counter-clockwise round oval of 'a'
    ['C', 9.08, 1.08, 8.66, 1.02, 8.58, 0.56],
    ['C', 8.52, 0.18, 8.76, 0.00, 9.02, 0.08],
    ['C', 9.22, 0.16, 9.30, 0.62, 9.32, 0.96],
    // Right downstroke of 'a'
    ['C', 9.30, 0.62, 9.28, 0.28, 9.32, 0.10],
    ['C', 9.36, 0.00, 9.56, 0.08, 9.76, 0.38],

    // Final lowercase s: pointed apex -> generous right belly -> bottom tuck -> warm finishing flourish
    ['C', 9.92, 0.60, 10.04, 0.86, 10.12, 1.05],
    ['C', 10.40, 0.82, 10.58, 0.52, 10.48, 0.24],
    ['C', 10.38, 0.00, 9.98, -0.02, 9.84, 0.20],
    ['C', 9.78, 0.30, 10.04, 0.10, 10.34, 0.08],
    ['C', 10.58, 0.08, 10.76, 0.22, 10.94, 0.40],
  ];

  // Short crisp fingertip dab for the i-dot centered above the slanted 'i' tip
  const iDotCmds = [
    ['M', 4.21, 1.48],
    ['C', 4.26, 1.50, 4.31, 1.44, 4.25, 1.38],
    ['C', 4.21, 1.36, 4.17, 1.42, 4.22, 1.46],
  ];

  // Slight-arc cross bar for the t-stem at x ~ 6.04, y ~ 1.28
  const tCrossCmds = [
    ['M', 5.66, 1.24],
    ['Q', 6.06, 1.31, 6.48, 1.34],
  ];

  return [
    {
      label: 'Christmas',
      pts: slantPoints(resamplePolyline(flattenPath(wordCmds, 18), 0.04)),
      pauseBefore: 0.28,
    },
    {
      label: 'i-dot',
      pts: slantPoints(resamplePolyline(flattenPath(iDotCmds, 10), 0.025)),
      pauseBefore: 0.18,
      speedMul: 0.65,
    },
    {
      label: 't-cross',
      pts: slantPoints(resamplePolyline(flattenPath(tCrossCmds, 12), 0.03)),
      pauseBefore: 0.14,
      speedMul: 0.92,
    },
  ];
}

/** Combine "Merry" and "Christmas" into either 'two'-line or 'one'-line normalized box. */
function buildMerryChristmas(layout = 'two') {
  const merry = buildMerry();
  const xmas = buildChristmas();

  const boundsOf = (list) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of list) {
      for (const [x, y] of s.pts) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
  };

  const bm = boundsOf(merry);
  const bx = boundsOf(xmas);
  let combined;

  if (layout === 'one') {
    // Single baseline at y = 0, natural word space between "Merry" and "Christmas"
    const wordGap = 1.05;
    const shiftX = bm.maxX + wordGap - bx.minX;
    combined = [
      ...merry,
      ...xmas.map((s) => ({ ...s, pts: translatePoints(s.pts, shiftX, 0) })),
    ];
  } else {
    // Two-line stacked layout: "Christmas" baseline at y = 0, "Merry" centered above it
    const lineSpacing = 2.95;
    const xmasCenter = 0.5 * (bx.minX + bx.maxX);
    const merryCenter = 0.5 * (bm.minX + bm.maxX);
    const shiftMerryX = xmasCenter - merryCenter;
    combined = [
      ...merry.map((s) => ({ ...s, pts: translatePoints(s.pts, shiftMerryX, lineSpacing) })),
      ...xmas,
    ];
  }

  // Normalize x to [0, 1] (width = 1.0), preserving uniform aspect and keeping baseline at y = 0
  const all = boundsOf(combined);
  const scale = 1 / Math.max(all.width, 1e-6);
  const offsetX = all.minX;

  return combined.map((s) => ({
    ...s,
    pts: s.pts.map(([x, y]) => [(x - offsetX) * scale, y * scale]),
  }));
}

/** Smooth hand-drawn single-stroke heart normalized to width = 1, bottom tip at y = 0. */
function buildHeart() {
  const raw = [];
  const N = 96;
  // Classic heart starting from top cleft, going right lobe -> bottom point -> left lobe -> cleft
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    const x = 16 * Math.pow(Math.sin(a), 3);
    const y = 13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a);
    raw.push([x, y]);
  }
  const resampled = resamplePolyline(raw, 0.9);
  let minX = Infinity, maxX = -Infinity, minY = Infinity;
  for (const [x, y] of resampled) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
  }
  const scale = 1 / (maxX - minX);
  return [
    {
      label: 'heart',
      pts: resampled.map(([x, y]) => [(x - minX) * scale, (y - minY) * scale]),
      pauseBefore: 0,
    },
  ];
}

/** Simple festive Christmas tree (3-tier silhouette + trunk + star) normalized to width = 1, base y = 0. */
function buildTree() {
  // Continuous festive evergreen outline starting at top peak, sweeping down left tiers, across base, up right tiers
  const crownCmds = [
    ['M', 0.0, 2.30],
    // Left side: 3 gentle sweeping bough tiers
    ['Q', -0.22, 1.92, -0.46, 1.72],
    ['Q', -0.34, 1.70, -0.22, 1.72],
    ['Q', -0.50, 1.32, -0.82, 1.06],
    ['Q', -0.64, 1.04, -0.44, 1.08],
    ['Q', -0.80, 0.62, -1.12, 0.36],
    // Base across bottom
    ['Q', 0.0, 0.28, 1.12, 0.36],
    // Right side back up 3 tiers to top peak
    ['Q', 0.80, 0.62, 0.44, 1.08],
    ['Q', 0.64, 1.04, 0.82, 1.06],
    ['Q', 0.50, 1.32, 0.22, 1.72],
    ['Q', 0.34, 1.70, 0.46, 1.72],
    ['Q', 0.22, 1.92, 0.0, 2.30],
  ];

  // Small rectangular trunk at the bottom center (base on y = 0)
  const trunkCmds = [
    ['M', -0.18, 0.32],
    ['L', -0.18, 0.0],
    ['L', 0.18, 0.0],
    ['L', 0.18, 0.32],
  ];

  // Classic 5-point topper star above the peak
  const starPts = [];
  const scx = 0.0, scy = 2.52, sr = 0.20;
  const order = [0, 2, 4, 1, 3, 0];
  for (const idx of order) {
    const ang = Math.PI / 2 + (idx * 2 * Math.PI) / 5;
    starPts.push([scx + Math.cos(ang) * sr, scy + Math.sin(ang) * sr]);
  }
  const starCmds = [['M', starPts[0][0], starPts[0][1]]];
  for (let i = 1; i < starPts.length; i++) {
    starCmds.push(['L', starPts[i][0], starPts[i][1]]);
  }

  const rawStrokes = [
    { label: 'tree-crown', pts: resamplePolyline(flattenPath(crownCmds, 14), 0.045), pauseBefore: 0 },
    { label: 'tree-trunk', pts: resamplePolyline(flattenPath(trunkCmds, 8), 0.045), pauseBefore: 0.18 },
    { label: 'tree-star', pts: resamplePolyline(flattenPath(starCmds, 8), 0.045), pauseBefore: 0.16, speedMul: 0.85 },
  ];

  let minX = Infinity, maxX = -Infinity;
  for (const s of rawStrokes) {
    for (const [x] of s.pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
  }
  const scale = 1 / (maxX - minX);
  return rawStrokes.map((s) => ({
    ...s,
    pts: s.pts.map(([x, y]) => [(x - minX) * scale, y * scale]),
  }));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function normalizeName(name) {
  const key = String(name ?? 'merry-christmas').trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (key === 'merry' || key === 'merry-christmas') return 'merry-christmas';
  if (key === 'heart') return 'heart';
  if (key === 'tree' || key === 'christmas-tree') return 'tree';
  throw new Error(`Unknown handwriting preset "${name}". Expected one of: ${STROKE_NAMES.join(', ')}`);
}

/**
 * Return timed strokes for a named drawing/writing preset.
 *
 * @param {string} [name='merry-christmas'] - 'merry-christmas' | 'heart' | 'tree'
 * @param {object} [options]
 * @param {'two'|'one'} [options.layout='two'] - Line layout for 'merry-christmas'
 * @param {number} [options.duration] - Total playback duration in seconds
 * @returns {Array<{ label: string, points: Array<[number, number, number]> }>}
 */
export function getStrokes(name = 'merry-christmas', { layout = 'two', duration } = {}) {
  const canonical = normalizeName(name);
  if (layout !== 'one' && layout !== 'two') {
    throw new Error(`Invalid layout "${layout}". Expected 'one' or 'two'.`);
  }
  const dur = Number.isFinite(duration) && duration > 0 ? duration : DEFAULT_DURATIONS[canonical];

  let raw;
  if (canonical === 'merry-christmas') {
    raw = buildMerryChristmas(layout);
  } else if (canonical === 'heart') {
    raw = buildHeart();
  } else {
    raw = buildTree();
  }
  return timeStrokes(raw, dur);
}

/**
 * Compute spatial bounds and total duration of a stroke list.
 *
 * @param {Array<{ points: Array<[number, number, number]> }>} strokes
 */
export function getBounds(strokes) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let duration = 0;
  for (const s of strokes) {
    for (const [x, y, t] of s.points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (t > duration) duration = t;
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0, width: 0, height: 0, duration: 0 };
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    duration,
  };
}

/**
 * Sample finger position, contact state, and speed along timed strokes at time `t`.
 *
 * @param {Array<{ points: Array<[number, number, number]> }>} strokes
 * @param {number} t - Playback time in seconds
 * @returns {{ down: boolean, x: number, y: number, speed: number, strokeIndex: number, progress: number }}
 */
export function sampleAt(strokes, t) {
  if (!strokes || strokes.length === 0) {
    return { down: false, x: 0, y: 0, speed: 0, strokeIndex: -1, progress: 0 };
  }

  const firstStroke = strokes[0].points;
  const lastStroke = strokes[strokes.length - 1].points;
  const tStart = firstStroke[0][2];
  const tEnd = lastStroke[lastStroke.length - 1][2];
  const span = Math.max(tEnd - tStart, 1e-6);
  const progress = Math.max(0, Math.min(1, (t - tStart) / span));

  if (t < tStart) {
    return { down: false, x: firstStroke[0][0], y: firstStroke[0][1], speed: 0, strokeIndex: -1, progress: 0 };
  }
  if (t > tEnd) {
    const endPt = lastStroke[lastStroke.length - 1];
    return { down: false, x: endPt[0], y: endPt[1], speed: 0, strokeIndex: -1, progress: 1 };
  }

  for (let sIdx = 0; sIdx < strokes.length; sIdx++) {
    const pts = strokes[sIdx].points;
    const s0 = pts[0][2];
    const s1 = pts[pts.length - 1][2];

    if (t >= s0 && t <= s1) {
      if (pts.length === 1) {
        return { down: true, x: pts[0][0], y: pts[0][1], speed: 0, strokeIndex: sIdx, progress };
      }
      // Binary search for segment containing t
      let lo = 0;
      let hi = pts.length - 2;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (pts[mid][2] <= t) lo = mid;
        else hi = mid - 1;
      }
      const a = pts[lo];
      const b = pts[lo + 1];
      const dt = Math.max(b[2] - a[2], 1e-7);
      const u = Math.max(0, Math.min(1, (t - a[2]) / dt));
      const x = a[0] + (b[0] - a[0]) * u;
      const y = a[1] + (b[1] - a[1]) * u;
      const speed = Math.hypot(b[0] - a[0], b[1] - a[1]) / dt;
      return { down: true, x, y, speed, strokeIndex: sIdx, progress };
    }

    // Pen-up transition gap between stroke sIdx and sIdx + 1
    if (sIdx < strokes.length - 1) {
      const nextPts = strokes[sIdx + 1].points;
      const nextStart = nextPts[0][2];
      if (t > s1 && t < nextStart) {
        const u = (t - s1) / Math.max(nextStart - s1, 1e-6);
        const smooth = u * u * (3 - 2 * u);
        const p0 = pts[pts.length - 1];
        const p1 = nextPts[0];
        return {
          down: false,
          x: p0[0] + (p1[0] - p0[0]) * smooth,
          y: p0[1] + (p1[1] - p0[1]) * smooth,
          speed: 0,
          strokeIndex: -1,
          progress,
        };
      }
    }
  }

  const endPt = lastStroke[lastStroke.length - 1];
  return { down: false, x: endPt[0], y: endPt[1], speed: 0, strokeIndex: -1, progress: 1 };
}
