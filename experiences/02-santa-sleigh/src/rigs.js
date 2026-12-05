// Reindeer + sleigh silhouette rigs, animated procedurally.
// Body space: x forward, y up. A reindeer is ~1.15 units nose-to-tail.
import * as THREE from 'three/webgpu';
import { capsule, stroke, ellipse, path, poly, merge } from './shapes.js';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------
// Shared geometry (built once)
// ---------------------------------------------------------------------------
let G = null;
function geos() {
  if (G) return G;
  G = {};
  G.torso = merge([
    path([
      ['M', -0.52, 0.12],
      ['C', -0.32, 0.2, 0.08, 0.13, 0.3, 0.19],
      ['C', 0.46, 0.22, 0.6, 0.12, 0.57, -0.02],
      ['C', 0.55, -0.15, 0.44, -0.2, 0.3, -0.2],
      ['C', 0.1, -0.2, -0.14, -0.17, -0.3, -0.13],
      ['C', -0.46, -0.13, -0.61, -0.1, -0.61, 0.0],
      ['C', -0.61, 0.07, -0.58, 0.11, -0.52, 0.12],
    ]),
    // short upturned tail
    path([['M', -0.56, 0.08], ['Q', -0.7, 0.12, -0.74, 0.22], ['Q', -0.64, 0.19, -0.5, 0.14]]),
  ]);

  // neck + head, pivot at the withers/chest junction
  const head = path([
    ['M', -0.13, 0.04],
    ['C', -0.06, 0.24, -0.02, 0.33, 0.03, 0.4],
    ['L', 0.08, 0.445],
    ['C', 0.14, 0.46, 0.2, 0.43, 0.26, 0.37],
    ['C', 0.32, 0.32, 0.37, 0.28, 0.37, 0.245],
    ['C', 0.36, 0.215, 0.27, 0.22, 0.2, 0.25],
    ['C', 0.13, 0.27, 0.12, 0.16, 0.15, 0.0],
    ['L', 0.1, -0.1],
  ]);
  const ear = path([['M', 0.06, 0.42], ['Q', 0.0, 0.53, -0.08, 0.53], ['Q', -0.01, 0.46, 0.03, 0.39]]);
  const antler = (ox, oy, s) => {
    const T = (p) => p.map(([x, y]) => [ox + x * s, oy + y * s]);
    return [
      stroke(T([[0, 0], [-0.04, 0.12], [-0.12, 0.22], [-0.14, 0.34], [-0.09, 0.45]]), 0.024 * s, 0.011 * s),
      stroke(T([[-0.04, 0.12], [0.03, 0.17], [0.07, 0.24]]), 0.016 * s, 0.008 * s, 8),
      stroke(T([[-0.12, 0.22], [-0.05, 0.3], [-0.03, 0.37]]), 0.015 * s, 0.008 * s, 8),
      stroke(T([[-0.14, 0.34], [-0.07, 0.41], [-0.05, 0.47]]), 0.013 * s, 0.007 * s, 8),
      stroke(T([[-0.12, 0.22], [-0.21, 0.27], [-0.26, 0.34]]), 0.014 * s, 0.007 * s, 8),
    ];
  };
  G.head = merge([head, ear, ...antler(0.085, 0.43, 1.0), ...antler(0.13, 0.42, 0.85)]);
  G.nose = [0.37, 0.245];

  G.frontUpper = capsule(0, 0, 0, -0.27, 0.075, 0.042);
  G.frontLower = merge([capsule(0, 0, 0, -0.27, 0.036, 0.026), ellipse(0.015, -0.28, 0.034, 0.024, 0.2)]);
  G.hindUpper = capsule(0, 0, 0, -0.27, 0.1, 0.045);
  G.hindLower = merge([capsule(0, 0, 0, -0.29, 0.04, 0.026), ellipse(0.015, -0.3, 0.034, 0.024, 0.2)]);

  // --- Sleigh (body space: x forward, 1.0 ~ sleigh length) ---
  G.sleighBody = merge([
    path([
      ['M', -0.48, -0.18],
      ['L', 0.28, -0.18],
      ['C', 0.42, -0.18, 0.5, -0.08, 0.45, 0.03],
      ['C', 0.42, 0.1, 0.5, 0.18, 0.58, 0.15],
      ['C', 0.64, 0.12, 0.62, 0.05, 0.56, 0.06],
      ['C', 0.6, 0.1, 0.55, 0.12, 0.52, 0.09],
      ['C', 0.46, 0.04, 0.36, 0.02, 0.22, 0.02],
      ['C', -0.05, 0.02, -0.28, 0.06, -0.38, 0.3],
      ['C', -0.42, 0.4, -0.56, 0.42, -0.6, 0.33],
      ['C', -0.62, 0.26, -0.55, 0.24, -0.52, 0.29],
      ['C', -0.55, 0.15, -0.6, -0.04, -0.48, -0.18],
    ]),
  ]);
  G.runners = merge([
    stroke([[-0.62, -0.25], [-0.58, -0.33], [-0.4, -0.35], [0.2, -0.35], [0.52, -0.33], [0.66, -0.22], [0.66, -0.1], [0.58, -0.06], [0.54, -0.12]], 0.02, 0.014, 40),
    capsule(-0.36, -0.34, -0.33, -0.17, 0.016, 0.016),
    capsule(-0.02, -0.34, 0.0, -0.17, 0.016, 0.016),
    capsule(0.3, -0.34, 0.27, -0.17, 0.016, 0.016),
  ]);
  // sack of presents behind Santa
  G.sack = merge([
    path([
      ['M', -0.44, 0.06],
      ['C', -0.52, 0.2, -0.46, 0.38, -0.32, 0.4],
      ['C', -0.26, 0.41, -0.22, 0.44, -0.24, 0.48],
      ['L', -0.2, 0.47],
      ['C', -0.18, 0.43, -0.16, 0.4, -0.12, 0.38],
      ['C', -0.04, 0.32, -0.04, 0.12, -0.12, 0.04],
    ]),
    poly([[-0.39, 0.36], [-0.3, 0.43], [-0.25, 0.37], [-0.33, 0.3]]),       // gift box corner
    poly([[-0.17, 0.33], [-0.1, 0.44], [-0.04, 0.4], [-0.1, 0.3]]),
    stroke([[-0.22, 0.47], [-0.26, 0.53], [-0.3, 0.5]], 0.01, 0.007, 8), // knot loop
  ]);
  G.santa = merge([
    ellipse(0.02, 0.14, 0.17, 0.19, 0.15),           // body
    ellipse(0.08, 0.37, 0.085, 0.09),               // head
    path([['M', 0.04, 0.34], ['C', 0.09, 0.22, 0.16, 0.2, 0.19, 0.24], ['C', 0.18, 0.3, 0.17, 0.35, 0.15, 0.37]]), // beard
    ellipse(0.165, 0.375, 0.022, 0.018),            // nose
  ]);
  G.hat = merge([
    path([['M', -0.02, 0.4], ['C', 0.02, 0.48, 0.12, 0.49, 0.16, 0.42], ['C', 0.1, 0.5, 0.02, 0.55, -0.1, 0.5], ['C', -0.05, 0.47, -0.04, 0.44, -0.02, 0.4]]),
    capsule(-0.03, 0.4, 0.17, 0.42, 0.022, 0.022), // fur brim
  ]);
  G.pom = ellipse(0, 0, 0.032, 0.032);
  G.arm = merge([capsule(0, 0, 0.21, -0.05, 0.05, 0.032), ellipse(0.22, -0.05, 0.034, 0.03)]);
  return G;
}

// ---------------------------------------------------------------------------
// Reindeer rig
// ---------------------------------------------------------------------------
export class Reindeer {
  constructor(mat, opt = {}) {
    const g = geos();
    this.root = new THREE.Group();      // world position
    this.yaw = new THREE.Group();       // facing flip (rotation.y)
    this.pitch = new THREE.Group();     // path slope (rotation.z)
    this.body = new THREE.Group();      // gallop bob/rock
    this.root.add(this.yaw); this.yaw.add(this.pitch); this.pitch.add(this.body);
    this.phase = opt.phase ?? 0;
    this.order = opt.order ?? 0;

    const mesh = (geo, parent, ro = 0) => { const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; m.renderOrder = this.order + ro; parent.add(m); return m; };
    const joint = (parent, x, y) => { const j = new THREE.Group(); j.position.set(x, y, 0); parent.add(j); return j; };
    const leg = (x, y, up, lo, len, ro) => {
      const hip = joint(this.body, x, y); mesh(up, hip, ro);
      const knee = joint(hip, 0, -len); mesh(lo, knee, ro);
      return { hip, knee };
    };
    // far-side legs first (drawn behind), then torso, then near legs
    this.legs = {
      fFar: leg(0.33, -0.08, g.frontUpper, g.frontLower, 0.27, 0),
      hFar: leg(-0.4, -0.04, g.hindUpper, g.hindLower, 0.27, 0),
    };
    mesh(g.torso, this.body, 1);
    this.neck = joint(this.body, 0.4, 0.12);
    mesh(g.head, this.neck, 1);
    this.nose = joint(this.neck, ...g.nose);
    this.collar = joint(this.body, 0.42, 0.05);      // where the traces attach
    this.legs.fNear = leg(0.38, -0.09, g.frontUpper, g.frontLower, 0.27, 2);
    this.legs.hNear = leg(-0.36, -0.05, g.hindUpper, g.hindLower, 0.27, 2);
    this.facing = 1;
    this.flip = 0;      // 0 = facing +x, 1 = facing -x
    this.pitchV = 0;
  }

  // Flying gallop: front legs reach forward while hind legs kick back, then gather.
  animate(p) {
    const w = TAU * p, L = this.legs;
    const front = (l, o) => {
      const s = Math.sin(w + o);
      l.hip.rotation.z = 0.45 + 0.75 * s;
      l.knee.rotation.z = -0.15 - 1.25 * Math.max(0, Math.sin(w + o + 1.1)) ** 1.3;
    };
    const hind = (l, o) => {
      const s = Math.sin(w + o + Math.PI * 0.92);
      l.hip.rotation.z = -0.35 + 0.7 * s;
      l.knee.rotation.z = 0.25 + 1.05 * Math.max(0, Math.sin(w + o + Math.PI * 0.92 - 1.0)) ** 1.3;
    };
    front(L.fNear, 0); front(L.fFar, -0.35);
    hind(L.hNear, 0); hind(L.hFar, -0.35);
    this.body.position.y = 0.045 * Math.sin(w - 0.9);
    this.body.rotation.z = 0.07 * Math.sin(w - 0.2);
    this.neck.rotation.z = -0.1 * Math.sin(w - 0.4) + 0.05;
  }
}

// ---------------------------------------------------------------------------
// Sleigh + Santa rig
// ---------------------------------------------------------------------------
export class Sleigh {
  constructor(mat, order = 0) {
    const g = geos();
    this.root = new THREE.Group();
    this.yaw = new THREE.Group();
    this.pitch = new THREE.Group();
    this.body = new THREE.Group();
    this.root.add(this.yaw); this.yaw.add(this.pitch); this.pitch.add(this.body);
    const mesh = (geo, parent) => { const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; m.renderOrder = order; parent.add(m); return m; };
    mesh(g.sack, this.body);
    this.santa = new THREE.Group(); this.santa.position.set(0.02, 0.0, 0); this.body.add(this.santa);
    mesh(g.santa, this.santa);
    this.hat = new THREE.Group(); this.santa.add(this.hat); mesh(g.hat, this.hat);
    this.pom = new THREE.Group(); this.pom.position.set(-0.11, 0.5, 0); this.hat.add(this.pom); mesh(g.pom, this.pom);
    this.arm = new THREE.Group(); this.arm.position.set(0.08, 0.22, 0); this.santa.add(this.arm); mesh(g.arm, this.arm);
    this.hand = new THREE.Group(); this.hand.position.set(0.22, -0.05, 0); this.arm.add(this.hand);
    mesh(g.sleighBody, this.body);
    mesh(g.runners, this.body);
    this.hook = new THREE.Group(); this.hook.position.set(0.6, -0.08, 0); this.body.add(this.hook);
    this.facing = 1; this.flip = 0; this.pitchV = 0;
    this.pomA = 0; this.pomV = 0;
  }
  animate(t, dt, accel) {
    // sleigh rides the air on a gentle swell; Santa bobs a little out of phase
    this.body.position.y = 0.025 * Math.sin(t * 2.1);
    this.body.rotation.z = 0.03 * Math.sin(t * 1.3 + 0.6);
    this.santa.position.y = 0.012 * Math.sin(t * 4.2 + 1.0);
    this.arm.rotation.z = 0.05 * Math.sin(t * 2.6) - 0.05;
    // pom-pom: damped spring pushed by the sleigh's vertical acceleration
    const k = 60, c = 5.5;
    this.pomV += (-k * this.pomA - c * this.pomV + accel * 0.35) * dt;
    this.pomA += this.pomV * dt;
    this.pomA = Math.max(-0.8, Math.min(0.8, this.pomA));
    this.hat.rotation.z = this.pomA * 0.25 + 0.03 * Math.sin(t * 3.1);
    this.pom.position.y = 0.5 + this.pomA * 0.05;
  }
}
