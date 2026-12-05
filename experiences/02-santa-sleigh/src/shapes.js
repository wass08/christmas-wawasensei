// Silhouette geometry helpers: flat ShapeGeometry pieces, merged per rig part.
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const CURVE_SEG = 10;

export function shapeGeo(shape) {
  const g = new THREE.ShapeGeometry(shape, CURVE_SEG);
  g.deleteAttribute('normal'); g.deleteAttribute('uv');
  return g;
}

export function merge(geos) {
  const g = mergeGeometries(geos.map((x) => (x.index ? x.toNonIndexed() : x)), false);
  geos.forEach((x) => x.dispose());
  return g;
}

// Tapered capsule from a (radius ra) to b (radius rb), exact outer tangents.
export function capsule(ax, ay, bx, by, ra, rb) {
  const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-6;
  const ang = Math.atan2(dy, dx);
  const k = Math.max(-0.999, Math.min(0.999, (ra - rb) / L)); // tangent offset angle
  const phi = Math.acos(k);
  const s = new THREE.Shape();
  s.absarc(bx, by, rb, ang - phi, ang + phi, false);
  s.absarc(ax, ay, ra, ang + phi, ang - phi + Math.PI * 2, false);
  s.closePath();
  return shapeGeo(s);
}

// Stroke a smooth polyline (Catmull-Rom through pts) with radius tapering r0 -> r1.
export function stroke(pts, r0, r1, samples = 18) {
  const curve = new THREE.CatmullRomCurve3(pts.map(([x, y]) => new THREE.Vector3(x, y, 0)), false, 'centripetal');
  const P = curve.getSpacedPoints(samples);
  const geos = [];
  for (let i = 0; i < P.length - 1; i++) {
    const ra = r0 + (r1 - r0) * (i / samples), rb = r0 + (r1 - r0) * ((i + 1) / samples);
    geos.push(capsule(P[i].x, P[i].y, P[i + 1].x, P[i + 1].y, ra, rb));
  }
  return merge(geos);
}

export function ellipse(cx, cy, rx, ry, rot = 0) {
  const s = new THREE.Shape();
  s.absellipse(cx, cy, rx, ry, 0, Math.PI * 2, false, rot);
  return shapeGeo(s);
}

export function poly(pts) {
  const s = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  return shapeGeo(s);
}

// Shape from a tiny path DSL: ['M', x, y], ['C', x1, y1, x2, y2, x, y], ['Q', x1, y1, x, y], ['L', x, y]
export function path(cmds) {
  const s = new THREE.Shape();
  for (const [c, ...a] of cmds) {
    if (c === 'M') s.moveTo(...a);
    else if (c === 'L') s.lineTo(...a);
    else if (c === 'Q') s.quadraticCurveTo(...a);
    else if (c === 'C') s.bezierCurveTo(...a);
  }
  s.closePath();
  return shapeGeo(s);
}
