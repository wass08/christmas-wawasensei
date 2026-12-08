// Photorealistic frosted window glass shader (WebGPU TSL):
//   - True distortion-free hexagonal crystalline fern needles using the solver's piecewise-constant
//     crystal lattice orientation (tex2.w) along 0° / +60° / -60° crystallographic axes!
//   - Translucent, glassy ice body (dark night + jewel bokeh shine through!) with luminous
//     feathery crystal ribs, razor-sharp backlit stained-glass scatter, sparkling micro-facets,
//     and powdery hoarfrost rime ONLY where ice is oldest & thickest along the cold wood edges.
//   - Milky micro-droplet breath condensation + delicate wet finger-wipe meniscus + 3D glass Fresnel.
import * as THREE from 'three/webgpu';
import {
  Fn, uv, screenUV, texture, vec2, vec3, vec4, float, smoothstep, mix, clamp, length, dot,
  max, min, pow, abs, exp, sin, cos, floor, fract, hash, normalize, mx_noise_float, select,
  positionWorld, cameraPosition,
} from 'three/tsl';

export function createGlassMaterial({ frost, streetTex, diffuseTex, u, layout }) {
  const m = new THREE.MeshBasicNodeMaterial();
  const W = frost.W, H = frost.H;
  const px = vec2(1 / W, 1 / H);

  const fXS = float(layout.xS), fYR = float(layout.yR), fYT = float(layout.yT), fXB = float(layout.xB ?? 9.0);
  const fBarH = float(layout.barHalf ?? 0.014);

  m.colorNode = Fn(() => {
    const st0 = uv();
    const cell = st0.mul(vec2(W, H));
    const wp = positionWorld;

    // Real 3D view & room-lamp vectors for the oblique photographic camera
    const V = normalize(cameraPosition.sub(wp));
    const ndv = clamp(V.z, 0.05, 1.0);
    const fresnel = float(0.04).add(float(0.96).mul(pow(float(1).sub(ndv), 5.0)));
    const Lroom = normalize(vec3(0.75, 0.50, 1.10).sub(wp));
    const Hroom = normalize(Lroom.add(V));

    // Read piecewise-constant crystal grain angle from tex2.w (ZERO coordinate-stretching distortion!)
    const g2Raw = texture(frost.tex2, st0);
    const theta = g2Raw.w;
    const d0 = g2Raw.xy;

    // 3 true hexagonal Ih ice crystallographic axes (0°, +60°, +120°)
    const u0 = vec2(cos(theta), sin(theta));
    const u1 = vec2(cos(theta.add(1.04719755)), sin(theta.add(1.04719755)));
    const u2 = vec2(cos(theta.add(2.09439510)), sin(theta.add(2.09439510)));
    const p0 = vec2(u0.y.negate(), u0.x);
    const p1 = vec2(u1.y.negate(), u1.x);
    const p2 = vec2(u2.y.negate(), u2.x);

    // Weight each hexagonal axis by how closely it aligns with the local dendrite growth direction d0
    const dl = length(d0);
    const dNorm = select(dl.greaterThan(0.25), d0.div(dl.max(1e-4)), u0);
    const w0 = abs(dot(dNorm, u0));
    const w1 = abs(dot(dNorm, u1));
    const w2 = abs(dot(dNorm, u2));

    // Distortion-free anisotropic ridged needle filaments along all 3 hexagonal ice lattice axes!
    // Long along the needle axis (low freq 0.045), razor-sharp across the needle (high freq 0.52 / 1.35)
    const needleAxis = (ax, perp, seedZ) => {
      const al = dot(cell, ax);
      const ac = dot(cell, perp);
      // Macro feathery fern rib
      const n1 = float(1.0).sub(abs(mx_noise_float(vec3(al.mul(0.038), ac.mul(0.46), seedZ))));
      // Fine crystalline side-needle filament
      const n2 = float(1.0).sub(abs(mx_noise_float(vec3(al.mul(0.095), ac.mul(1.25), seedZ.add(11.3)))));
      return pow(clamp(n1, 0, 1), 3.0).mul(0.62).add(pow(clamp(n2, 0, 1), 3.4).mul(0.55));
    };

    const fil0 = needleAxis(u0, p0, float(3.1));
    const fil1 = needleAxis(u1, p1, float(17.4));
    const fil2 = needleAxis(u2, p2, float(31.7));

    // Primary vein follows the growth axis; secondary feathery side-barbs radiate at ±60°!
    const mainVein = fil0.mul(w0).add(fil1.mul(w1)).add(fil2.mul(w2)).div(w0.add(w1).add(w2).max(0.5));
    const sideBarbs = max(max(fil0.mul(float(1.15).sub(w0)), fil1.mul(float(1.15).sub(w1))), fil2.mul(float(1.15).sub(w2)));
    const crystalLace = clamp(mainVein.mul(0.75).add(sideBarbs.mul(0.70)), 0, 1);

    // Subtle crystalline edge serration along the lattice axes (feathered tips, not muddy wobble!)
    const wn1 = vec2(
      mx_noise_float(vec3(cell.mul(0.75), 2.1)),
      mx_noise_float(vec3(cell.mul(0.75), 7.3)),
    );
    const featherDisp = dNorm.mul(sideBarbs.sub(0.3).mul(1.6)).add(wn1.mul(0.45));
    const st = st0.add(featherDisp.mul(px));

    const F = (o) => texture(frost.tex, st.add(o));
    const c = F(vec2(0));
    const phi = c.x;
    const fog = texture(frost.tex, st0).y;
    const water = c.z;
    const thk = c.w;

    const e = px.mul(1.0);
    const gx = F(vec2(e.x, 0)).x.sub(F(vec2(e.x.negate(), 0)).x);
    const gy = F(vec2(0, e.y)).x.sub(F(vec2(0, e.y.negate())).x);
    const grad = vec2(gx, gy);

    const e2 = px.mul(2.2);
    const wx = texture(frost.tex, st0.add(vec2(e2.x, 0))).z.sub(texture(frost.tex, st0.sub(vec2(e2.x, 0))).z);
    const wy = texture(frost.tex, st0.add(vec2(0, e2.y))).z.sub(texture(frost.tex, st0.sub(vec2(0, e2.y))).z);
    const wgrad = vec2(wx, wy);

    // Softly feathered coverage: phase-field edge modulated by ±60° side-barbs -> delicate wispy fern tips!
    const phiFeathered = phi.add(sideBarbs.sub(0.32).mul(0.28).mul(smoothstep(0.06, 0.48, phi)).mul(smoothstep(0.95, 0.52, phi)));
    const a = smoothstep(0.34, 0.66, phiFeathered);

    // Ring probes at 1.4 & 3.2 cells -> delicate crystal rim, central fern spine, and 3D ice dome slope
    const ring = (r) => {
      let acc = float(0), gxs = float(0), gys = float(0);
      for (let k = 0; k < 8; k++) {
        const ang = (k / 8) * Math.PI * 2 + (r > 2 ? 0.39 : 0);
        const o = vec2(Math.cos(ang), Math.sin(ang));
        const v = smoothstep(0.36, 0.62, F(o.mul(px).mul(r)).x);
        acc = acc.add(v);
        gxs = gxs.add(v.mul(o.x));
        gys = gys.add(v.mul(o.y));
      }
      return [acc.div(8), vec2(gxs, gys).div(8)];
    };
    const [r1] = ring(1.4);
    const [r2, dome] = ring(3.2);

    // Crisp feathery rim & delicate central fern stem spine
    const rim = a.mul(float(1).sub(smoothstep(0.35, 0.96, r1))).mul(mix(0.30, 1.35, sideBarbs));
    const spine = a.mul(smoothstep(0.72, 1.0, r2)).mul(smoothstep(0.72, 1.0, r1)).mul(mix(0.35, 1.35, mainVein));

    // Cold-frame proximity: thicker powdery hoarfrost rime ONLY hugs the coldest wooden frame & corner
    const dFrameL = smoothstep(0.085, 0.0, wp.x.sub(fXS));
    const dFrameB = smoothstep(0.085, 0.0, wp.y.sub(fYR));
    const dFrameT = smoothstep(0.065, 0.0, fYT.sub(wp.y));
    const dFrameBar = smoothstep(0.035, 0.0, abs(wp.x.sub(fXB)).sub(fBarH));
    const edgeCold = max(max(dFrameL, dFrameB), max(dFrameT, dFrameBar));

    // Granular snowy rime (sparse & subtle out on the glass, denser right along the cold putty edge)
    const nLow = mx_noise_float(vec3(cell.mul(0.035), 21.0)).mul(0.5).add(0.5);
    const cf = floor(cell.mul(2.4));
    const sugar = hash(cf.x.add(cf.y.mul(7919.0)).add(3.0));
    const rimeMask = smoothstep(0.38, 0.96, thk.mul(mix(0.14, 1.15, edgeCold)).mul(mix(0.55, 1.35, nLow)));
    const rime = a.mul(rimeMask).mul(mix(0.4, 1.0, crystalLace)).mul(mix(0.74, 1.24, sugar));

    // ---- 3D Ice Crystal Relief Normal (macro crystal dome + crisp hexagonal needle facets!) ----
    const facetGrad = u0.mul(fil0.sub(0.35)).add(u1.mul(fil1.sub(0.35))).add(u2.mul(fil2.sub(0.35)));
    const iceSlope = dome.mul(-4.8).add(grad.mul(1.8)).add(facetGrad.mul(1.6).mul(a));
    const nIce = normalize(vec3(iceSlope, 1.0));

    // ---- Street refraction behind the glass ----
    // Translucent ice bends & prismatically shimmers the glowing bokeh behind it!
    const refrIce = iceSlope.mul(0.0038).mul(a);
    const refrWater = wgrad.mul(0.010);
    const refrFog = wn1.mul(fog).mul(0.0020);
    const refr = refrIce.add(refrWater).add(refrFog);

    // Subtle chromatic dispersion across crystal edges
    const disp = refr.mul(float(1.0).add(a.mul(0.16)));
    const refrR = texture(streetTex, screenUV.add(disp)).r;
    const refrG = texture(streetTex, screenUV.add(refr)).g;
    const refrB = texture(streetTex, screenUV.add(refr.mul(float(1.0).sub(a.mul(0.16))))).b;
    const clear = vec3(refrR, refrG, refrB);
    const diff = texture(diffuseTex, screenUV.add(refr.mul(1.5))).rgb;
    const lumBack = dot(diff, vec3(0.28, 0.58, 0.14));
    const lumClear = dot(clear, vec3(0.28, 0.58, 0.14));

    // ---- PHOTOREAL TRANSLUCENT ICE OPTICS (NO CHALKY WHITE CUTOUTS!) ----
    // The thin glassy ice body transmits ~82% of the refracted dark night & bokeh;
    // crisp crystalline veins, ±60° feather needles, ridges & rime scatter bright jewel-like light!
    const room = u.room;

    const filament = clamp(crystalLace.mul(0.78).add(rim.mul(0.72)).add(spine.mul(0.62)).add(rime.mul(0.95)), 0, 1.35);
    // Only dense filaments & edge hoarfrost veil the glass; thin glassy gaps stay rich & transparent!
    const veil = clamp(rime.mul(0.58).add(crystalLace.mul(a).mul(0.16)).add(rim.mul(0.14)), 0.0, 0.74);
    const glassyStreet = mix(clear, clear.mul(0.84).add(diff.mul(0.28)), a.mul(0.48));

    // 1. Subsurface forward-scattering of street bokeh through the crystalline lace
    //    (Turns frost fronds in front of golden/red/green bokeh into glowing crystalline stained glass!)
    const backEnergy = diff.mul(1.25).add(clear.mul(0.75)).add(vec3(lumBack.add(lumClear.mul(0.35))).mul(0.24));
    const backlitLace = backEnergy.mul(filament.mul(0.72)).mul(a);

    // 2. Delicate icy silver-blue winter moonlight scatter ONLY on crisp crystal ridges & veins
    //    (Keeps frost over dark night sky gossamer, feathery & transparent — never solid paper white!)
    const skyLace = vec3(0.46, 0.60, 0.84).mul(
      a.mul(0.010)
        .add(crystalLace.mul(a).mul(0.095))
        .add(rim.mul(0.135))
        .add(spine.mul(0.095))
        .add(rime.mul(0.16)),
    );

    // 3. Warm indoor lamp light grazing the 3D crystal ridges & cold-edge hoarfrost
    const ndlIce = clamp(dot(nIce, Lroom), 0.0, 1.0);
    const roomLace = vec3(1.0, 0.85, 0.68).mul(room).mul(
      crystalLace.mul(a).mul(float(0.028).add(ndlIce.mul(0.075)))
        .add(rim.mul(0.065))
        .add(spine.mul(0.055))
        .add(rime.mul(0.18)),
    );

    // 4. Razor-sharp glassy specular glints from the room lamp along crystal ribs & facets
    const iceSpec = pow(max(dot(nIce, Hroom), 0.0), 64.0)
      .mul(a).mul(mix(0.25, 1.4, crystalLace)).mul(float(1.0).sub(rime.mul(0.55))).mul(room).mul(0.75);

    // 5. Bloom-friendly HDR pinpoint ice-diamond glints twinkling with camera parallax
    const gc = floor(cell.mul(1.8));
    const gid = gc.x.add(gc.y.mul(4099.0));
    const gh = hash(gid.add(17.0));
    const gJitter = vec2(hash(gid.mul(3.0).add(1.0)), hash(gid.mul(5.0).add(2.0))).sub(0.5).mul(0.65);
    const gpos = fract(cell.mul(1.8)).sub(0.5).sub(gJitter);
    const viewPhase = gh.mul(113.0).add(V.x.mul(340.0)).add(V.y.mul(290.0)).add(u.time.mul(0.42));
    const tw = pow(max(sin(viewPhase), 0.0), 36.0);
    const glintMask = smoothstep(0.14, 0.0, length(gpos))
      .mul(select(gh.greaterThan(0.915), float(1), float(0)))
      .mul(tw).mul(a).mul(crystalLace.add(0.25)).mul(thk.add(0.30));
    const glintCol = mix(vec3(0.84, 0.94, 1.0), vec3(1.0, 0.88, 0.66), hash(gid.add(7.0)))
      .mul(glintMask).mul(float(2.4).add(lumBack.mul(3.8)));

    let col = glassyStreet.mul(float(1.0).sub(veil))
      .add(backlitLace)
      .add(skyLace)
      .add(roomLace)
      .add(vec3(1.0, 0.90, 0.75).mul(iceSpec))
      .add(glintCol);

    // ---- BREATH CONDENSATION FOG (Silky milky micro-droplet Mie scattering mist, ZERO grid moiré!) ----
    const wisp1 = mx_noise_float(vec3(cell.mul(0.048), 31.0)).mul(0.5).add(0.5);
    const wisp2 = mx_noise_float(vec3(cell.mul(0.14), 47.0)).mul(0.5).add(0.5);
    // Fine organic micro-droplet stipple from incommensurate multi-scale noise (no regular Cartesian lattice!)
    const micro1 = mx_noise_float(vec3(cell.mul(1.15), 61.3)).mul(0.5).add(0.5);
    const micro2 = mx_noise_float(vec3(cell.mul(2.35).add(vec2(13.7, 7.1)), 83.9)).mul(0.5).add(0.5);
    const microDroplets = micro1.mul(0.55).add(micro2.mul(0.45));
    // Tiny organic twinkling micro-condensation beads (jittered cell centers, non-periodic!)
    const dc = floor(cell.mul(1.65));
    const did = dc.x.add(dc.y.mul(3571.0));
    const dh = hash(did.add(13.0));

    const fogA = smoothstep(0.02, 0.72, fog.mul(mix(0.68, 1.26, wisp1.mul(0.7).add(wisp2.mul(0.3))))).mul(0.90);
    const fogBack = diff.mul(1.90).add(vec3(lumBack).mul(0.54));
    const fogRoom = vec3(0.92, 0.87, 0.81).mul(room).mul(0.14);
    const fogSky = vec3(0.46, 0.56, 0.74).mul(0.055);
    const dropSparkle = pow(dh, 18.0).mul(fogA).mul(0.45);
    const fogCol = fogBack.add(fogRoom).add(fogSky)
      .mul(mix(0.88, 1.12, microDroplets))
      .add(vec3(1.0, 0.92, 0.84).mul(dropSparkle));

    col = mix(col, fogCol, fogA.mul(float(1.0).sub(a.mul(0.48))));

    // ---- DELICATE WATER FILM & FINGER-STROKE MENISCUS ----
    const wl = length(wgrad);
    const nWater = normalize(vec3(wgrad.mul(-6.2), 1.0));
    const waterSpec = pow(max(dot(nWater, Hroom), 0.0), 115.0)
      .mul(smoothstep(0.015, 0.095, wl))
      .mul(float(1.0).sub(a.mul(0.6)))
      .mul(1.35);
    const Lout = normalize(vec3(-0.3, 0.4, 0.9));
    const waterRim = pow(max(dot(nWater, normalize(Lout.add(V))), 0.0), 60.0)
      .mul(smoothstep(0.02, 0.11, wl))
      .mul(float(1.0).sub(a.mul(0.6)))
      .mul(0.25);
    col = col
      .add(vec3(1.0, 0.86, 0.68).mul(waterSpec).mul(room))
      .add(vec3(0.72, 0.82, 0.96).mul(waterRim));

    // ---- OBLIQUE GLASS FRESNEL REFLECTION + SUBTLE SMUDGES + FRAME CONTACT AO ----
    const R = vec3(V.x.negate(), V.y.negate(), V.z);
    const lampDirRefl = normalize(vec3(0.55, 0.35, 0.75));
    const lampSpot = exp(length(R.xy.sub(lampDirRefl.xy)).mul(-4.5)).mul(0.065);
    const roomGrad = mix(vec3(0.022, 0.017, 0.013), vec3(0.062, 0.046, 0.033), clamp(R.y.mul(0.5).add(0.5), 0, 1));
    const smudge = mx_noise_float(vec3(wp.xy.mul(5.5), 9.0)).mul(0.5).add(0.5);
    const glassRefl = roomGrad.add(vec3(1.0, 0.80, 0.58).mul(lampSpot))
      .mul(fresnel.mul(2.8).add(0.14))
      .mul(room)
      .mul(mix(0.7, 1.3, smudge));
    col = col.add(glassRefl.mul(float(1.0).sub(a.mul(0.65))).mul(float(1.0).sub(fogA.mul(0.65))));

    // Crisp contact shadow right where the glass meets the wooden putty fillet
    const dLeft = smoothstep(0.0, 0.016, wp.x.sub(fXS));
    const dBot = smoothstep(0.0, 0.018, wp.y.sub(fYR));
    const dTop = smoothstep(0.0, 0.016, fYT.sub(wp.y));
    const dBar = smoothstep(0.0, 0.013, abs(wp.x.sub(fXB)).sub(fBarH));
    const frameAO = mix(0.48, 1.0, min(min(dLeft, dBot), min(dTop, dBar)));
    col = col.mul(frameAO);

    return vec4(mix(col, clear, u.view), 1);
  })();

  return m;
}
