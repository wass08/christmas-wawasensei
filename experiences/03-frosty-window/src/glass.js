// The window pane: one shader composites what you see through cold glass.
//   street (in-focus = bokeh already) -> refracted by frost relief and water
//   frost  -> a scattering medium: glows with the light behind it, lit warm by the room,
//             crisp jagged crystalline edges, fibrous texture that follows each branch's growth
//             direction (recorded by the solver), glints that twinkle with parallax
//   fog    -> fine condensation veil (milky, diffuse street)
//   glass  -> faint reflection of the warm room + smudges (Fresnel at near-normal incidence)
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, uv, screenUV, texture, vec2, vec3, vec4, float, smoothstep, mix, clamp, length, dot, max, min, pow, abs, exp, sin, cos, floor, fract, hash, normalize, mx_noise_float, select,
} from 'three/tsl';

export function createGlassMaterial({ frost, streetTex, diffuseTex, u }) {
  const m = new THREE.MeshBasicNodeMaterial();
  const W = frost.W, H = frost.H;
  const px = vec2(1 / W, 1 / H);

  m.colorNode = Fn(() => {
    const st0 = uv();
    const cell = st0.mul(vec2(W, H));
    // crystalline edges: warp the lookup by ~1 cell of high-frequency noise
    const wn = vec2(mx_noise_float(vec3(cell.mul(0.9), 2.0)), mx_noise_float(vec3(cell.mul(0.9), 7.0)));
    const wn2 = vec2(mx_noise_float(vec3(cell.mul(2.7), 3.0)), mx_noise_float(vec3(cell.mul(2.7), 5.0)));
    const st = st0.add(wn.mul(1.1).add(wn2.mul(0.9)).mul(px));
    const F = (o) => texture(frost.tex, st.add(o));
    const c = F(vec2(0));
    const phi = c.x, fog = texture(frost.tex, st0).y, water = c.z, thk = c.w;
    const g2 = texture(frost.tex2, st);

    // relief from the phase field (frost) and the water film
    const e = px.mul(1.0);
    const gx = F(vec2(e.x, 0)).x.sub(F(vec2(e.x.negate(), 0)).x);
    const gy = F(vec2(0, e.y)).x.sub(F(vec2(0, e.y.negate())).x);
    const e2 = px.mul(2.5);
    const wx = texture(frost.tex, st0.add(vec2(e2.x, 0))).z.sub(texture(frost.tex, st0.sub(vec2(e2.x, 0))).z);
    const wy = texture(frost.tex, st0.add(vec2(0, e2.y))).z.sub(texture(frost.tex, st0.sub(vec2(0, e2.y))).z);
    const grad = vec2(gx, gy);
    const wgrad = vec2(wx, wy);

    // fibres: elongated noise aligned with the direction each cell grew in
    const d0 = g2.xy;
    const dl = length(d0);
    const d = select(dl.greaterThan(0.3), d0.div(dl.max(1e-4)), normalize(grad.negate().add(vec2(1e-4, 0))));
    const pp = vec2(d.y.negate(), d.x);
    const along = dot(cell, d), across = dot(cell, pp);
    const fib = smoothstep(-0.15, 0.55, mx_noise_float(vec3(along.mul(0.07), across.mul(0.55), 11.0)));
    const fib2 = smoothstep(-0.2, 0.6, mx_noise_float(vec3(along.mul(0.16), across.mul(1.1), 4.0)));
    const fibre = fib.mul(0.65).add(fib2.mul(0.35));

    const a = smoothstep(0.4, 0.6, phi);                             // crisp coverage
    // ring means at 1.6 and 3.2 cells: ~1 deep inside a branch, ~0.5 at its edge.
    // -> a rim band (scattering at the crystal boundary) and a spine ridge (centre line)
    const ring = (r) => {
      let acc = float(0), gxs = float(0), gys = float(0);
      for (let k = 0; k < 8; k++) {
        const ang = (k / 8) * Math.PI * 2 + (r > 2 ? 0.39 : 0);
        const o = vec2(Math.cos(ang), Math.sin(ang));
        const v = smoothstep(0.4, 0.6, F(o.mul(px).mul(r)).x);
        acc = acc.add(v); gxs = gxs.add(v.mul(o.x)); gys = gys.add(v.mul(o.y));
      }
      return [acc.div(8), vec2(gxs, gys).div(8)];
    };
    const [r1] = ring(1.6);
    const [r2, dome] = ring(3.2);
    const rim = a.mul(float(1).sub(smoothstep(0.45, 0.97, r1))).mul(mix(0.35, 1.0, fib2));
    const spine = a.mul(smoothstep(0.9, 1.0, r2)).mul(smoothstep(0.85, 1.0, r1));
    const edge = rim;
    // rime: old ice gets a white granular deposit; young tips stay clear and glassy
    const nLow = mx_noise_float(vec3(cell.mul(0.045), 21.0)).mul(0.5).add(0.5);
    const cf = floor(cell.mul(2.2));
    const sugar = hash(cf.x.add(cf.y.mul(7919.0)).add(3.0));
    const rime = a.mul(smoothstep(0.3, 0.85, thk.mul(mix(0.35, 1.35, nLow)))).mul(mix(0.5, 1.0, fibre)).mul(mix(0.75, 1.15, sugar));
    const dens = rime.mul(0.9).add(rim.mul(0.3)).add(spine.mul(0.35)).min(1.0);

    // what's behind: refracted street (sharp bokeh) and its diffuse version.
    // clear ice bends the street like a thin lens (dome = inward-pointing profile gradient)
    const refr = dome.mul(-0.006).mul(a).add(grad.mul(0.002)).add(wgrad.mul(0.028)).add(wn.mul(fog).mul(0.003));
    const clear = texture(streetTex, screenUV.add(refr)).rgb;
    const diff = texture(diffuseTex, screenUV.add(refr.mul(2.0))).rgb;

    // --- frost: ice lit from behind (street) and in front (room) ---
    const room = u.room;
    const lumB = dot(diff, vec3(0.3, 0.59, 0.11));
    const back = diff.mul(1.0).add(vec3(lumB).mul(0.55));             // forward-scattered street light (whitened)
    const front = vec3(0.95, 0.82, 0.66).mul(room).mul(0.03);          // warm room light on the ice
    const frostCol = back.mul(mix(0.7, 1.25, fibre)).add(front).add(back.mul(rim).mul(0.5)).add(back.mul(spine).mul(0.6));
    // glossy ice relief: the room lamp glances off each crystal's rounded profile
    const nIce = normalize(vec3(dome.mul(-5.0), 1));
    const Li = normalize(vec3(0.45, 0.55, 1.0));
    const iceSpec = pow(max(dot(nIce, normalize(Li.add(vec3(0, 0, 1)))), 0), 40.0).mul(a).mul(float(1).sub(rime.mul(0.7))).mul(room).mul(0.22);
    // glints: tiny facets catching the room lamp; twinkle as the view shifts
    const gc = floor(cell.mul(1.4));
    const gid = gc.x.add(gc.y.mul(4099.0));
    const gh = hash(gid.add(17.0));
    const gpos = fract(cell.mul(1.4)).sub(0.5).sub(vec2(hash(gid.mul(3.0).add(1.0)), hash(gid.mul(5.0).add(2.0))).sub(0.5).mul(0.6));
    const tw = pow(max(sin(gh.mul(97.0).add(u.cam.x.mul(420.0)).add(u.cam.y.mul(310.0)).add(u.time.mul(0.5))), 0.0), 30.0);
    const glint = smoothstep(0.17, 0.0, length(gpos)).mul(select(gh.greaterThan(0.94), float(1), float(0))).mul(tw).mul(a).mul(thk.add(0.3)).mul(3.0);

    // clear ice: the street seen through it slightly brightened (ice + glass scatter a bit)
    let col = mix(clear, clear.mul(0.75).add(diff.mul(0.4)), a.mul(0.6));
    col = col.mul(float(1).sub(dens.mul(0.85))).add(frostCol.mul(dens)).add(vec3(1.0, 0.93, 0.82).mul(glint)).add(vec3(1.0, 0.86, 0.7).mul(iceSpec));

    // --- fog (fine condensation) ---
    const fogA = smoothstep(0.02, 0.75, fog.mul(float(0.85).add(wn.x.mul(0.25)))).mul(0.94);
    const fogCol = diff.mul(1.55).add(vec3(lumB).mul(0.45)).add(vec3(0.95, 0.8, 0.62).mul(room).mul(0.1));
    col = mix(col, fogCol, fogA.mul(float(1).sub(a.mul(0.25))));

    // --- water: the finger stroke edges (ridges refract + catch the lamp) ---
    const wl = length(wgrad);
    const n = normalize(vec3(wgrad.mul(-9.0), 1));
    const L = normalize(vec3(0.45, 0.55, 1.0));
    const hv = normalize(L.add(vec3(0, 0, 1)));
    const spec = pow(max(dot(n, hv), 0), 90.0).mul(smoothstep(0.02, 0.12, wl)).mul(1.6);
    col = col.mul(float(1).sub(smoothstep(0.03, 0.2, wl).mul(0.25))).add(vec3(1.0, 0.85, 0.65).mul(spec).mul(room));

    // --- the glass itself: faint reflection of the warm room behind you + smudges ---
    const s = screenUV;
    const smudge = mx_noise_float(vec3(s.mul(vec2(u.aspect.mul(3.0), 3.0)), 9.0)).mul(0.5).add(0.5);
    const lampRefl = exp(length(s.sub(vec2(0.82, 0.78)).mul(vec2(u.aspect, 1))).mul(-5.0)).mul(0.06);
    const roomRefl = vec3(1.0, 0.72, 0.45).mul(lampRefl.add(mix(0.003, 0.009, s.y))).mul(room).mul(float(0.7).add(smudge.mul(0.6)));
    col = col.add(roomRefl.mul(float(1).sub(a.mul(0.7))).mul(float(1).sub(fogA.mul(0.5))));

    return vec4(mix(col, clear, u.view), 1);
  })();
  return m;
}
