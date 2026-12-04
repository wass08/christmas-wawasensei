import * as THREE from 'three/webgpu';
import { uv, vec2, vec3, float, mix, smoothstep, mx_noise_float, bumpMap, sin } from 'three/tsl';

// Double-faced satin ribbon: the classic hanging ribbon on glass ornaments.
// - Woven satin: long warp floats along the length give a strongly anisotropic sheen.
//   The highlight is a soft band across the width that slides along the ribbon as it bends.
// - Woven selvedge edges: slightly raised, rougher and darker.
// - Irregular lengthwise thread streaks break up the highlight like real fabric.
// UV convention for every strip: u = across the width (0..1), v = along the length in metres.

export const RIBBON_W = 0.044;

export function satinMaterial({ envMap = null, color = new THREE.Color(0.22, 0.0015, 0.008) } = {}) {
  const m = new THREE.MeshPhysicalNodeMaterial({
    color,
    roughness: 0.3,
    metalness: 0,
    anisotropy: 0.7,             // tangent = across the width (from uv.x)
    sheen: 0.35,
    sheenColor: new THREE.Color(0.75, 0.04, 0.05),
    sheenRoughness: 0.4,
    specularIntensity: 0.7,
    specularColor: new THREE.Color(1.0, 0.55, 0.5),
    side: THREE.DoubleSide,
    envMap,
    envMapIntensity: 0.9
  });
  const u = uv().x, v = uv().y;
  const edge = smoothstep(0.11, 0.045, u).add(smoothstep(0.89, 0.955, u)).clamp(0, 1);
  // irregular warp threads: many fine streaks across, long along the length
  const streak = mx_noise_float(vec2(u.mul(70.0), v.mul(9.0))).mul(0.5).add(0.5);
  const streak2 = mx_noise_float(vec2(u.mul(190.0), v.mul(25.0).add(7.0))).mul(0.5).add(0.5);
  // selvedge: a fine ladder of weft picks
  const pick = sin(v.mul(2600.0)).mul(0.5).add(0.5);
  const height = streak.mul(0.55).add(streak2.mul(0.3)).add(edge.mul(float(0.9).add(pick.mul(0.25))));
  m.normalNode = bumpMap(height, 0.0035);
  m.colorNode = vec3(color.r, color.g, color.b)
    .mul(mix(float(0.92), float(1.06), streak))
    .mul(mix(float(1.0), float(0.72), edge));
  m.roughnessNode = mix(float(0.24), float(0.36), streak2).add(edge.mul(0.22));
  m.anisotropyNode = vec2(mix(float(0.75), float(0.25), edge), 0.0);
  return m;
}

/**
 * Strip geometry with 3 columns (left edge, centre, right edge) and `rows` rows.
 * Fill it with setStrip(); the centre column lets a strip end in a dovetail (V) cut.
 */
export function createStrip(rows) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(rows * 3 * 3), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(rows * 3 * 2), 2));
  const idx = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < 2; c++) {
      const a = r * 3 + c, b = a + 1, d = a + 3, e = a + 4;
      idx.push(a, d, b, b, d, e);
    }
  }
  g.setIndex(idx);
  g.userData.rows = rows;
  return g;
}

const _t = new THREE.Vector3(), _w = new THREE.Vector3(), _p = new THREE.Vector3(), _c = new THREE.Vector3();

/**
 * @param g     strip from createStrip
 * @param pathAt (s:0..1, out:Vector3) => out          centre line
 * @param widthAt (s, out:Vector3, tangent:Vector3) => out   unit width direction
 * @param opts  { width, widthScale(s), dovetail (metres, 0 = square end) }
 */
const _e0 = new THREE.Vector3(), _e1 = new THREE.Vector3();
export function setStrip(g, pathAt, widthAt, { width = RIBBON_W, widthScale = () => 1, dovetail = 0, length = null, collide = null } = {}) {
  const rows = g.userData.rows;
  const pos = g.attributes.position, uvs = g.attributes.uv;
  // arc length for v
  let L = 0;
  // scratch points cached per geometry (no per-frame allocations)
  const pts = g.userData.pts || (g.userData.pts = Array.from({ length: rows }, () => new THREE.Vector3()));
  for (let r = 0; r < rows; r++) { pathAt(r / (rows - 1), pts[r]); if (r) L += pts[r].distanceTo(pts[r - 1]); }
  let acc = 0;
  for (let r = 0; r < rows; r++) {
    const s = r / (rows - 1);
    if (r) acc += pts[r].distanceTo(pts[r - 1]);
    const a = pts[Math.max(0, r - 1)], b = pts[Math.min(rows - 1, r + 1)];
    _t.subVectors(b, a).normalize();
    widthAt(s, _w, _t);
    _w.addScaledVector(_t, -_w.dot(_t)).normalize().multiplyScalar(width * widthScale(s) * 0.5);
    const p = pts[r];
    _e0.copy(p).sub(_w); _e1.copy(p).add(_w);
    if (collide) { collide(_e0); collide(_e1); }                 // edges conform to colliders too
    pos.setXYZ(r * 3, _e0.x, _e0.y, _e0.z);
    pos.setXYZ(r * 3 + 2, _e1.x, _e1.y, _e1.z);
    // centre column: retract it at the end for a dovetail cut
    let pc = p;
    if (dovetail > 0 && acc > L - dovetail) {
      const back = acc - (L - dovetail);         // how far past the notch start
      // walk back along the path by `back`
      let k = r, rem = back;
      _c.copy(p);
      while (k > 0 && rem > 0) {
        const seg = pts[k].distanceTo(pts[k - 1]);
        if (seg >= rem) { _c.lerpVectors(pts[k], pts[k - 1], rem / seg); rem = 0; } else { rem -= seg; k--; _c.copy(pts[k]); }
      }
      pc = _c;
    }
    if (collide && pc !== p) collide(pc);
    pos.setXYZ(r * 3 + 1, pc.x, pc.y, pc.z);
    const v = (length ?? 0) + acc;
    uvs.setXY(r * 3, 0, v); uvs.setXY(r * 3 + 1, 0.5, v); uvs.setXY(r * 3 + 2, 1, v);
  }
  pos.needsUpdate = true; uvs.needsUpdate = true;
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/**
 * Satin bow with secondary motion. Built in bow-local space (knot at origin, +z toward
 * the viewer): two puffed loops on damped springs, a wrapped knot, and two dovetailed
 * tails simulated as inextensible verlet chains that drape onto the gold cap and glass.
 *
 * returns { group, update(dt, gEff, acc, col), sides }
 *   gEff  effective gravity in the bow's parent (ornament) frame = g - a_ornament
 *   acc   ornament acceleration in the same frame
 *   col   { toParent: Matrix4, toBow: Matrix4, sphereR, cap: { profile: [[r, y], ...], y0 } }
 *         cap.profile = outer silhouette of the cap from the top centre outward/down
 */
const TAIL_N = 9;          // particles per tail
const CONTACT = 0.0045;     // how far the ribbon centre sits off a surface (half thickness + hair)

export function buildBow(material) {
  const group = new THREE.Group();
  const W = RIBBON_W;
  const Y = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0);
  const sides = [];

  for (const side of [-1, 1]) {
    // ---- loop: an ellipse in a plane through x and z (width ~ vertical, so the
    // band's face shows from the front), tipped up at the outer end, pinched at the knot
    const a = 0.07, b = 0.024;
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.55, 0, side * 0.32));
    const nrm = Y.clone().applyQuaternion(q);
    const g = createStrip(72);
    setStrip(g,
      (s, out) => {
        const th = s * Math.PI * 2;
        out.set(side * (a - a * Math.cos(th)), 0, b * Math.sin(th) * (1 + 0.25 * Math.sin(th * 0.5)));
        out.applyQuaternion(q);
        out.addScaledVector(nrm, (s - 0.5) * 0.007);          // spiral so the ends don't z-fight
        out.z += 0.004 * Math.sin(Math.PI * s);
        return out;
      },
      (s, out) => out.copy(nrm).applyAxisAngle(X, 0.25 * Math.sin(s * Math.PI * 2)),
      { width: W, widthScale: (s) => 0.38 + 0.62 * Math.pow(Math.sin(Math.PI * s), 0.6) }
    );
    const loopPivot = new THREE.Group();          // pivots at the knot
    loopPivot.add(new THREE.Mesh(g, material));
    group.add(loopPivot);

    // ---- tail (bow-local rest shape: out of the knot, falling outward)
    // short cut ends flaring out from the knot; they stop well above the gold cap
    const rest = new THREE.CatmullRomCurve3([new THREE.Vector3(side * 0.004, -0.004, 0.012), new THREE.Vector3(side * 0.014, -0.02, 0.018),
      new THREE.Vector3(side * 0.025, -0.036, 0.022), new THREE.Vector3(side * 0.036, -0.05, 0.024)]);
    const tailGeo = createStrip(20);
    const tail = new THREE.Mesh(tailGeo, material);
    tail.frustumCulled = false;
    group.add(tail);

    sides.push({
      side, loopPivot, tailGeo, rest, k: side < 0 ? 0.9 : 1.1,
      // verlet state lives in the ornament frame
      x: Array.from({ length: TAIL_N }, () => new THREE.Vector3()),
      home: Array.from({ length: TAIL_N }, () => new THREE.Vector3()),  // rest pose, ornament frame
      px: Array.from({ length: TAIL_N }, () => new THREE.Vector3()),
      nrm: Array.from({ length: TAIL_N }, () => new THREE.Vector3()),   // contact normal (0 = free)
      cn: Array.from({ length: TAIL_N }, () => new THREE.Vector3(0, 1, 0)), cw: new Float32Array(TAIL_N),
      seg: 0, bend: 0, inited: false,
      flap: 0, vflap: 0, lx: 0, lz: 0, vlx: 0, vlz: 0
    });
  }

  // ---- knot: a short band wrapped around the gathered centre
  const knot = createStrip(40);
  setStrip(knot,
    (s, out) => {
      const th = s * Math.PI * 2 + Math.PI * 0.5;
      return out.set(0, Math.sin(th) * 0.017, Math.cos(th) * 0.013 + 0.006);
    },
    (s, out) => out.set(1, 0, 0),
    { width: W * 0.8 }
  );
  group.add(new THREE.Mesh(knot, material));

  const clamp = THREE.MathUtils.clamp;
  const _gT = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _d = new THREE.Vector3(), _xo = new THREE.Vector3();

  // --- cap silhouette helpers (profile: [[r, y]...], r increasing, y decreasing) ---------
  function capTopAt(P, r) {            // surface height above radius r (null if outside)
    if (r > P[P.length - 1][0]) return null;
    for (let i = 1; i < P.length; i++) {
      if (r <= P[i][0]) { const [r0, y0] = P[i - 1], [r1, y1] = P[i]; const t = r1 > r0 ? (r - r0) / (r1 - r0) : 1; return y0 + (y1 - y0) * t; }
    }
    return P[P.length - 1][1];
  }
  function capRadiusAt(P, y) {         // solid radius at height y
    if (y > P[0][1]) return 0;
    for (let i = 1; i < P.length; i++) {
      if (y >= P[i][1]) { const [r0, y0] = P[i - 1], [r1, y1] = P[i]; const t = y0 > y1 ? (y0 - y) / (y0 - y1) : 1; return r0 + (r1 - r0) * t; }
    }
    return P[P.length - 1][0];
  }

  // project particle p (ornament frame) out of glass + cap; prev decides the exit side
  function collide(p, prev, n, col) {
    n.set(0, 0, 0);
    const R = col.sphereR + CONTACT, d = p.length();
    if (d < R) { p.multiplyScalar(R / d); n.copy(p).normalize(); }
    const P = col.cap.profile;
    if (p.y < col.cap.y0) return;
    const r = Math.hypot(p.x, p.z);
    const top = capTopAt(P, r);
    if (top === null || p.y > top + CONTACT) return;
    const rIn = capRadiusAt(P, p.y);
    if (r > rIn + CONTACT) return;
    // inside (with contact margin). Exit the way we came in: from above -> onto the top,
    // from the side -> radially. Prevents the pop-through-to-the-other-side.
    const pr = Math.hypot(prev.x, prev.z), ptop = capTopAt(P, pr);
    const cameFromAbove = ptop !== null && prev.y >= ptop;
    if (cameFromAbove || r < 1e-5) {
      p.y = top + CONTACT;
      // slope normal of the top surface
      const t2 = capTopAt(P, Math.min(r + 0.01, P[P.length - 1][0]));
      const slope = t2 !== null ? (top - t2) / 0.01 : 0;
      const ux = r > 1e-5 ? p.x / r : 0, uz = r > 1e-5 ? p.z / r : 0;
      n.set(ux * slope, 1, uz * slope).normalize();
    } else {
      const k = (rIn + CONTACT) / r;
      p.x *= k; p.z *= k;
      n.set(p.x, 0, p.z).normalize();
    }
  }

  function initTail(sd, col) {
    let L = 0;
    for (let i = 0; i < TAIL_N; i++) {
      sd.rest.getPointAt(i / (TAIL_N - 1), sd.x[i]).applyMatrix4(col.toParent);   // equal arc length
      sd.px[i].copy(sd.x[i]);
      sd.home[i].copy(sd.x[i]);
      if (i) L += sd.x[i].distanceTo(sd.x[i - 1]);
    }
    sd.seg = L / (TAIL_N - 1);
    sd.root = sd.rest.getPoint(0).applyMatrix4(col.toParent);
    sd.rootDir = sd.rest.getTangent(0).transformDirection(col.toParent);
    sd.inited = true;
  }

  function stepTail(sd, h, gEff, col) {
    const x = sd.x, px = sd.px;
    const damp = 0.985, gk = sd.k, vmax = 1.2 * h;   // air drag + speed cap (no flinging/popping)
    for (let i = 1; i < TAIL_N; i++) {
      _a.copy(x[i]);
      _d.subVectors(x[i], px[i]).multiplyScalar(damp);
      const v = _d.length(); if (v > vmax) _d.multiplyScalar(vmax / v);
      x[i].add(_d).addScaledVector(gEff, h * h * gk);
      px[i].copy(_a);
    }
    for (let it = 0; it < 10; it++) {
      x[0].copy(sd.root);
      // the ribbon leaves the knot pointing along its rest direction (stiff near the knot)
      _b.copy(sd.root).addScaledVector(sd.rootDir, sd.seg);
      x[1].lerp(_b, 0.5);
      for (let i = 0; i < TAIL_N - 1; i++) {           // inextensible segments
        _d.subVectors(x[i + 1], x[i]);
        const len = _d.length() || 1e-6, diff = (len - sd.seg) / len;
        if (i === 0) x[1].addScaledVector(_d, -diff);
        else { x[i].addScaledVector(_d, 0.5 * diff); x[i + 1].addScaledVector(_d, -0.5 * diff); }
      }
      for (let i = 1; i < TAIL_N - 1; i++) {           // bending stiffness (satin, not string)
        _d.subVectors(x[i + 1], x[i - 1]);
        const len = _d.length() || 1e-6, target = sd.seg * 1.96, diff = (len - target) / len;
        if (diff < 0) { x[i - 1].addScaledVector(_d, 0.1 * diff); x[i + 1].addScaledVector(_d, -0.1 * diff); }
      }
      // anti-zigzag smoothing (cloth bending): nudge each particle toward its neighbours' midpoint
      for (let i = 2; i < TAIL_N - 1; i++) { _b.addVectors(x[i - 1], x[i + 1]).multiplyScalar(0.5); x[i].lerp(_b, 0.015); }
      // weak shape memory: satin keeps the curl it was tied with, stronger near the knot
      for (let i = 2; i < TAIL_N; i++) x[i].lerp(sd.home[i], 0.06);   // short satin ends keep their flare, swinging a little
      for (let i = 1; i < TAIL_N; i++) collide(x[i], px[i], sd.nrm[i], col);
    }
    // friction: satin grips the gold / glass where it touches instead of sliding off
    for (let i = 1; i < TAIL_N; i++) if (sd.nrm[i].lengthSq() > 0) px[i].lerp(x[i], 0.55);
  }

  const _w = Array.from({ length: TAIL_N }, () => new THREE.Vector3());
  const _t = new THREE.Vector3(), _tmp = new THREE.Vector3(), _zo = new THREE.Vector3();
  function writeTail(sd, col) {
    const side = sd.side, x = sd.x;
    _xo.set(1, 0, 0).transformDirection(col.toParent);    // bow X in the ornament frame
    _zo.set(0, 0, 1).transformDirection(col.toParent);
    // per-particle width directions (ornament frame), continuous and smoothed
    for (let i = 0; i < TAIL_N; i++) {
      _t.subVectors(x[Math.min(TAIL_N - 1, i + 1)], x[Math.max(0, i - 1)]).normalize();
      const n = sd.nrm[i];
      // contact weight eases in/out so the ribbon doesn't flip between "free" and "lying"
      if (n.lengthSq() > 0) { sd.cw[i] = Math.min(1, sd.cw[i] + 0.25); sd.cn[i].lerp(n, 0.5).normalize(); }
      else sd.cw[i] = Math.max(0, sd.cw[i] - 0.08);
      // free: the ribbon face looks toward the viewer side (bow +Z); fall back to bow X
      _w[i].crossVectors(_t, _zo);
      if (_w[i].lengthSq() < 0.15) _w[i].copy(_xo).addScaledVector(_t, -_xo.dot(_t));
      _w[i].normalize().applyAxisAngle(_t, side * 0.2 * i / TAIL_N);
      if (sd.cw[i] > 0 && sd.cn[i].lengthSq() > 0) {                // lying on a surface: width along it
        _tmp.crossVectors(_t, sd.cn[i]);
        if (_tmp.lengthSq() > 1e-6) { _tmp.normalize(); if (_tmp.dot(_w[i]) < 0) _tmp.negate(); _w[i].lerp(_tmp, sd.cw[i]); }
      }
      if (_w[i].lengthSq() < 1e-8) _w[i].copy(_xo);
      _w[i].normalize();
      const ref = i ? _w[i - 1] : _xo;
      if (_w[i].dot(ref) < 0) _w[i].negate();
    }
    for (let pass = 0; pass < 5; pass++) {
      for (let i = 1; i < TAIL_N - 1; i++) {
        _tmp.copy(_w[i - 1]).add(_w[i + 1]).addScaledVector(_w[i], 2);
        _t.subVectors(x[i + 1], x[i - 1]).normalize();
        _w[i].copy(_tmp).addScaledVector(_t, -_tmp.dot(_t)).normalize();
      }
    }
    if (!sd.bowPts) {
      sd.bowPts = Array.from({ length: TAIL_N }, () => new THREE.Vector3());
      sd.bowW = Array.from({ length: TAIL_N }, () => new THREE.Vector3());
      sd.bowCurve = new THREE.CatmullRomCurve3(sd.bowPts, false, 'centripetal');
    }
    const wB = sd.bowW, curve = sd.bowCurve;
    for (let i = 0; i < TAIL_N; i++) { sd.bowPts[i].copy(x[i]).applyMatrix4(col.toBow); wB[i].copy(_w[i]).transformDirection(col.toBow); }
    setStrip(sd.tailGeo,
      (s, out) => curve.getPoint(s, out),
      (s, out) => {
        const f = s * (TAIL_N - 1), i = Math.min(TAIL_N - 2, Math.floor(f));
        return out.lerpVectors(wB[i], wB[i + 1], f - i).normalize();
      },
      { width: W, widthScale: (s) => 0.6 + 0.4 * Math.min(1, s * 3), dovetail: W * 0.4 });
  }

  function update(dt, gEff, acc, col) {
    if (!dt || !col) return;
    const tzT = clamp(Math.atan2(gEff.x, -Math.min(gEff.y, -0.5)), -0.9, 0.9);
    const txT = clamp(-Math.atan2(gEff.z, -Math.min(gEff.y, -0.5)), -0.9, 0.9);
    const sub = Math.max(2, Math.ceil(dt / (1 / 240))), h = dt / sub;
    // tails feel gravity fully but only part of the ornament's jolts (light fabric in air);
    // never let the felt gravity point upward, so tails don't flip over the bow
    _gT.copy(gEff).addScaledVector(acc, 0.6);          // = gLocal - 0.4 * acc
    if (_gT.y > -3) _gT.y = -3;
    for (const sd of sides) {
      if (!sd.inited) initTail(sd, col);
      for (let k = 0; k < sub; k++) {
        stepTail(sd, h, _gT, col);
        // loops: stiffer sway plus a symmetric flap from vertical jolts
        const KL = 70, CL = 3.2;
        sd.vlx += (KL * (txT * 0.25 - sd.lx) - CL * sd.vlx) * h; sd.vlz += (KL * (tzT * 0.25 - sd.lz) - CL * sd.vlz) * h;
        sd.vflap += (-75 * sd.flap - 3.0 * sd.vflap - acc.y * 0.28) * h;
        sd.lx += sd.vlx * h; sd.lz += sd.vlz * h; sd.flap += sd.vflap * h;
      }
      sd.flap = clamp(sd.flap, -0.45, 0.45);
      sd.loopPivot.rotation.set(sd.lx, 0, sd.lz + sd.side * sd.flap);
      writeTail(sd, col);
    }
  }

  return { group, update, sides };
}
