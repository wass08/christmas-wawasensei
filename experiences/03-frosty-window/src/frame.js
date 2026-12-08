// The window frame corner: an old white-painted sash (CC0 PaintedWood009C, ambientCG),
// a moulded profile with a putty bead against the glass, plus a slim glazing bar.
import * as THREE from 'three/webgpu';
import { texture, vec2, vec3, positionWorld, normalMap, mix, float, smoothstep } from 'three/tsl';

// cross-section (u = distance into the frame from the glass edge, v = height above the glass)
function profile(width = 0.25) {
  const pts = [[-0.007, 0.0005], [0.0, 0.010], [0.004, 0.0115], [0.0055, 0.021]];
  // ovolo: quarter round from the sash's inner face to the flat
  for (let k = 1; k <= 6; k++) { const a = (k / 6) * Math.PI / 2; pts.push([0.0055 + 0.012 * (1 - Math.cos(a)), 0.021 + 0.013 * Math.sin(a)]); }
  pts.push([0.03, 0.035], [0.034, 0.038], [width, 0.038], [width, -0.02], [-0.007, -0.02]);
  return new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
}
function barProfile(half = 0.016) {
  // symmetric glazing bar: putty both sides, rounded top
  const pts = [[-half - 0.006, 0.0005], [-half, 0.009]];
  for (let k = 0; k <= 10; k++) { const a = Math.PI - (k / 10) * Math.PI; pts.push([Math.cos(a) * half, 0.009 + Math.sin(a) * 0.016]); }
  pts.push([half, 0.009], [half + 0.006, 0.0005], [half + 0.006, -0.02], [-half - 0.006, -0.02]);
  return new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
}

export async function createFrame({ layout }) {
  const loader = new THREE.TextureLoader();
  const [cm, nm, rm] = await Promise.all(['color', 'normal', 'rough'].map((k) => loader.loadAsync(`${import.meta.env.BASE_URL}tex/wood_${k}.jpg`)));
  cm.colorSpace = THREE.SRGBColorSpace;
  for (const t of [cm, nm, rm]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; }

  const makeMat = (alongY) => {
    const m = new THREE.MeshStandardNodeMaterial();
    const p = positionWorld;
    // grain runs along the member
    const tuv = alongY ? vec2(p.y.mul(1.2), p.x.add(p.z).mul(1.2)) : vec2(p.x.mul(1.2), p.y.add(p.z).mul(1.2).add(0.37));
    const base = texture(cm, tuv).rgb;
    // old white paint: lift the (grey-beige) scan toward off-white, keep its wear
    const lum = base.dot(vec3(0.3, 0.59, 0.11));
    m.colorNode = mix(vec3(lum), base, 0.35).mul(2.3).mul(vec3(1.0, 0.97, 0.92)).min(0.82);
    m.normalNode = normalMap(texture(nm, tuv), vec2(0.8));
    m.roughnessNode = texture(rm, tuv).r.mul(0.7).add(0.25);
    m.metalness = 0;
    return m;
  };

  const g = new THREE.Group();
  const { xS, yR, xB, halfW, halfH } = layout;
  const len = 2.0;
  // left stile: extrude along Y; shape u -> -x (outward = left), v -> z
  {
    const geo = new THREE.ExtrudeGeometry(profile(), { depth: len, bevelEnabled: false, curveSegments: 1 });
    const mesh = new THREE.Mesh(geo, makeMat(true));
    // shape (x=u, y=v), extrude +z. Rotate so: u -> -x, v -> +z, extrude -> +y
    mesh.rotation.set(-Math.PI / 2, 0, Math.PI); // u->-x, depth->+y, v->? fixed below via matrix
    const mtx = new THREE.Matrix4().set(
      -1, 0, 0, xS,
      0, 0, 1, -len / 2,
      0, 1, 0, 0,
      0, 0, 0, 1);
    mesh.rotation.set(0, 0, 0);
    mesh.matrixAutoUpdate = false; mesh.matrix.copy(mtx);
    g.add(mesh);
  }
  // bottom rail: extrude along X; u -> -y, v -> z
  {
    const geo = new THREE.ExtrudeGeometry(profile(), { depth: len, bevelEnabled: false, curveSegments: 1 });
    const mesh = new THREE.Mesh(geo, makeMat(false));
    const mtx = new THREE.Matrix4().set(
      0, 0, 1, -len / 2,
      -1, 0, 0, yR,
      0, 1, 0, 0,
      0, 0, 0, 1);
    mesh.matrixAutoUpdate = false; mesh.matrix.copy(mtx);
    g.add(mesh);
  }
  // glazing bar (vertical)
  if (xB != null) {
    const geo = new THREE.ExtrudeGeometry(barProfile(layout.barHalf), { depth: len, bevelEnabled: false, curveSegments: 1 });
    const mesh = new THREE.Mesh(geo, makeMat(true));
    const mtx = new THREE.Matrix4().set(
      1, 0, 0, xB,
      0, 0, 1, -len / 2,
      0, 1, 0, 0,
      0, 0, 0, 1);
    mesh.matrixAutoUpdate = false; mesh.matrix.copy(mtx);
    g.add(mesh);
  }
  // fix determinant: the stile/rail matrices mirror the shape -> flip face winding via side
  g.traverse((o) => { if (o.isMesh) o.material.side = THREE.DoubleSide; });
  return g;
}
