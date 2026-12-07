// Alpine village houses: 4 distinct architectural archetypes (Cozy Cottage,
// Two-Storey Timber-Frame w/ Dormer, L-Shaped Chalet, Narrow Steep-Gable Chalet)
// with 3D framed windows, shutters, snow sills, doors with wreaths & porch sconces,
// thick overhanging snowy roofs, chimneys, and twinkling eave string lights.
import * as THREE from 'three/webgpu';
import {
  vec2, vec3, float, mix, smoothstep, abs, sin, hash, step, select,
  positionWorld, normalWorld, cameraPosition, normalize, dot, max, pow, floor,
  attribute, uv, mx_noise_float,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  MAT_PLASTER, MAT_TIMBER, MAT_SNOW, MAT_ACCENT, MAT_STONE,
  makeBox, tagGeo, mergeTagged,
  buildGableRoofParts, buildWindowParts, buildDoorParts, buildChimneyParts,
} from './geometry.js';

const PLASTER = [0.85, 0.82, 0.77];
const TIMBER = [0.105, 0.072, 0.052];
const TIMBER_DARK = [0.075, 0.05, 0.038];
const SNOW = [0.76, 0.82, 0.91];
const STONE = [0.17, 0.165, 0.185];
const CHIM_STONE = [0.15, 0.105, 0.095];
const SHUTTER = [0.75, 0.75, 0.75]; // tinted per instance by aAccent

function pushWin(structParts, glassParts, opts) {
  const w = buildWindowParts(opts);
  structParts.push(...w.structParts, ...w.snowParts);
  glassParts.push(w.glassGeo);
}

function pushDoor(structParts, glassParts, opts) {
  const d = buildDoorParts(opts);
  structParts.push(...d.structParts, ...d.snowParts);
  glassParts.push(...d.glassParts);
}

function finalizeGlass(glassParts) {
  const clean = glassParts.map((g) => {
    const ng = g.index ? g.toNonIndexed() : g;
    if (!ng.attributes.normal) ng.computeVertexNormals();
    for (const k of Object.keys(ng.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv' && k !== 'aPane') {
        ng.deleteAttribute(k);
      }
    }
    return ng;
  });
  const merged = mergeGeometries(clean, false);
  for (const g of clean) g.dispose();
  return merged;
}

// Helper: sample string-light points along a gable eave (front +Z bargeboards) & side eaves
function gableStringLights(w, d, wallH, roofH, overhangX, overhangZ) {
  const pts = [];
  const eaveX = w * 0.5 + overhangX;
  const eaveDrop = overhangX * (roofH / (w * 0.5));
  const eaveY = wallH - eaveDrop - 0.12;
  const zFront = d * 0.5 + overhangZ - 0.02;
  // Along front gable slopes (left & right from eave up to ridge)
  const steps = 6;
  for (const sx of [-1, 1]) {
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const x = sx * eaveX * (1 - f);
      const y = eaveY + (wallH + roofH - 0.12 - eaveY) * f - Math.sin(f * Math.PI) * 0.08;
      pts.push([x, y, zFront]);
    }
  }
  // Along left & right horizontal eaves
  const sideSteps = 7;
  for (const sx of [-1, 1]) {
    for (let i = 1; i < sideSteps; i++) {
      const f = i / sideSteps;
      const z = (f - 0.5) * (d + overhangZ * 1.7);
      const sag = Math.sin(((i % 3) / 3) * Math.PI) * 0.1;
      pts.push([sx * (eaveX + 0.02), eaveY - 0.06 - sag, z]);
    }
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Archetype 0: Cozy Alpine Cottage
// ---------------------------------------------------------------------------
function buildCottageArchetype() {
  const w = 4.6, d = 5.4, h = 2.95, roofH = 2.4;
  const structParts = [];
  const glassParts = [];

  // Stone foundation plinth
  structParts.push(makeBox(w + 0.22, 0.5, d + 0.22, 0, 0.25, 0, STONE, MAT_STONE));
  // Main plaster body
  structParts.push(makeBox(w, h - 0.35, d, 0, 0.35 + (h - 0.35) * 0.5, 0, PLASTER, MAT_PLASTER));

  // Corner timber posts + eave horizontal beams
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      structParts.push(makeBox(0.18, h, 0.18, sx * (w * 0.5 - 0.02), h * 0.5, sz * (d * 0.5 - 0.02), TIMBER, MAT_TIMBER));
    }
    structParts.push(makeBox(0.14, 0.16, d + 0.08, sx * (w * 0.5 + 0.01), h - 0.08, 0, TIMBER, MAT_TIMBER));
  }

  // Thick snowy gable roof
  const roof = buildGableRoofParts({ w, d, h: roofH, overhangX: 0.46, overhangZ: 0.48, snowThick: 0.26, seed: 1.7 });
  for (const g of [...roof.structParts, ...roof.snowParts]) {
    g.translate(0, h, 0);
    structParts.push(g);
  }

  // Front facade (+Z): cozy doorway left-of-center + shuttered window right-of-center + gable attic window
  pushDoor(structParts, glassParts, { x: -0.95, y: 0.1, z: d * 0.5, yaw: 0, paneId: 1 });
  pushWin(structParts, glassParts, { x: 1.05, y: 1.55, z: d * 0.5, yaw: 0, w: 0.96, h: 1.08, paneId: 2, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: 0, y: h + roofH * 0.44, z: d * 0.5, yaw: 0, w: 0.72, h: 0.78, paneId: 3, paneType: 1, shutters: false });

  // Back facade (-Z): two shuttered windows + attic window
  pushWin(structParts, glassParts, { x: -1.0, y: 1.55, z: -d * 0.5, yaw: Math.PI, w: 0.88, h: 1.04, paneId: 4, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: 1.0, y: 1.55, z: -d * 0.5, yaw: Math.PI, w: 0.88, h: 1.04, paneId: 5, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: 0, y: h + roofH * 0.44, z: -d * 0.5, yaw: Math.PI, w: 0.68, h: 0.74, paneId: 6, paneType: 1, shutters: false });

  // Side facades (±X): 2 windows each
  pushWin(structParts, glassParts, { x: w * 0.5, y: 1.55, z: -1.2, yaw: Math.PI / 2, w: 0.92, h: 1.04, paneId: 7, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: w * 0.5, y: 1.55, z: 1.25, yaw: Math.PI / 2, w: 0.92, h: 1.04, paneId: 8, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: -w * 0.5, y: 1.55, z: -1.25, yaw: -Math.PI / 2, w: 0.92, h: 1.04, paneId: 9, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: -w * 0.5, y: 1.55, z: 1.15, yaw: -Math.PI / 2, w: 0.92, h: 1.04, paneId: 10, shutters: true, shutterRgb: SHUTTER });

  // Stone chimney
  const chim = buildChimneyParts({ x: 1.15, y: h + 0.2, z: -1.1, w: 0.64, h: roofH * 0.92 + 0.85, stoneRgb: CHIM_STONE });
  structParts.push(...chim.structParts, ...chim.snowParts);

  return {
    name: 'cottage',
    radius: Math.hypot(w, d) * 0.55,
    structGeo: mergeTagged(structParts),
    glassGeo: finalizeGlass(glassParts),
    chimneyTop: chim.topPos,
    lights: gableStringLights(w, d, h, roofH, 0.46, 0.48),
    doorDir: [0, 0, 1],
    doorPos: [-0.95, 1.2, d * 0.5 + 0.5],
  };
}

// ---------------------------------------------------------------------------
// Archetype 1: Two-Storey Half-Timbered Townhouse with Roof Dormer
// ---------------------------------------------------------------------------
function buildTownhouseArchetype() {
  const w = 5.0, d = 5.8, h1 = 2.65, h2 = 2.35, h = h1 + h2, roofH = 2.55;
  const structParts = [];
  const glassParts = [];

  // Stone foundation & ground floor
  structParts.push(makeBox(w + 0.24, 0.55, d + 0.24, 0, 0.275, 0, STONE, MAT_STONE));
  structParts.push(makeBox(w, h1 - 0.35, d, 0, 0.35 + (h1 - 0.35) * 0.5, 0, PLASTER, MAT_PLASTER));

  // Slightly jettied (overhanging) upper storey for storybook medieval/alpine character!
  const w2 = w + 0.24, d2 = d + 0.2;
  structParts.push(makeBox(w2, h2, d2, 0, h1 + h2 * 0.5, 0, PLASTER, MAT_PLASTER));

  // Belt timber beam between storeys + upper timber framing (posts + braces)
  structParts.push(makeBox(w2 + 0.08, 0.2, d2 + 0.08, 0, h1, 0, TIMBER_DARK, MAT_TIMBER));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      structParts.push(makeBox(0.18, h1, 0.18, sx * (w * 0.5 - 0.02), h1 * 0.5, sz * (d * 0.5 - 0.02), TIMBER, MAT_TIMBER));
      structParts.push(makeBox(0.18, h2, 0.18, sx * (w2 * 0.5 - 0.02), h1 + h2 * 0.5, sz * (d2 * 0.5 - 0.02), TIMBER, MAT_TIMBER));
    }
    // Side horizontal & vertical half-timber studs on upper storey
    structParts.push(makeBox(0.1, 0.14, d2 + 0.04, sx * (w2 * 0.5 + 0.01), h1 + h2 * 0.52, 0, TIMBER, MAT_TIMBER));
    for (const zStud of [-1.4, 0, 1.4]) {
      structParts.push(makeBox(0.1, h2, 0.13, sx * (w2 * 0.5 + 0.01), h1 + h2 * 0.5, zStud, TIMBER, MAT_TIMBER));
    }
  }
  for (const sz of [-1, 1]) {
    structParts.push(makeBox(w2 + 0.04, 0.14, 0.1, 0, h1 + h2 * 0.52, sz * (d2 * 0.5 + 0.01), TIMBER, MAT_TIMBER));
    structParts.push(makeBox(0.13, h2, 0.1, 0, h1 + h2 * 0.5, sz * (d2 * 0.5 + 0.01), TIMBER, MAT_TIMBER));
  }

  // Thick snowy gable roof over upper storey
  const roof = buildGableRoofParts({ w: w2, d: d2, h: roofH, overhangX: 0.45, overhangZ: 0.48, snowThick: 0.27, seed: 4.3 });
  for (const g of [...roof.structParts, ...roof.snowParts]) {
    g.translate(0, h, 0);
    structParts.push(g);
  }

  // 3D Roof Dormer projecting out of the +X roof slope!
  {
    const dw = 1.45, dd = 1.85, dh = 1.15, dRoofH = 0.72;
    const dx = w2 * 0.34, dy = h + 0.55, dz = 0.35;
    // Dormer box body
    structParts.push(makeBox(dd, dh, dw, dx, dy + dh * 0.5, dz, PLASTER, MAT_PLASTER));
    // Mini snowy gable roof rotated 90 deg so ridge runs along X
    const dRoof = buildGableRoofParts({
      w: dw, d: dd, h: dRoofH, overhangX: 0.18, overhangZ: 0.22, thick: 0.1, snowThick: 0.14, seed: 8.1,
      includeBargeboards: false,
    });
    for (const g of [...dRoof.structParts, ...dRoof.snowParts]) {
      g.rotateY(Math.PI / 2);
      g.translate(dx, dy + dh, dz);
      structParts.push(g);
    }
    pushWin(structParts, glassParts, {
      x: dx + dd * 0.5, y: dy + dh * 0.54, z: dz, yaw: Math.PI / 2,
      w: 0.72, h: 0.8, paneId: 20, paneType: 1, shutters: false,
    });
  }

  // Front facade (+Z)
  pushDoor(structParts, glassParts, { x: 1.05, y: 0.1, z: d * 0.5, yaw: 0, paneId: 11 });
  pushWin(structParts, glassParts, { x: -1.0, y: 1.48, z: d * 0.5, yaw: 0, w: 1.0, h: 1.1, paneId: 12, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: -1.15, y: h1 + 1.25, z: d2 * 0.5, yaw: 0, w: 0.88, h: 1.08, paneId: 13, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: 1.15, y: h1 + 1.25, z: d2 * 0.5, yaw: 0, w: 0.88, h: 1.08, paneId: 14, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: 0, y: h + roofH * 0.45, z: d2 * 0.5, yaw: 0, w: 0.74, h: 0.82, paneId: 15, paneType: 1, shutters: false });

  // Back facade (-Z)
  pushWin(structParts, glassParts, { x: -1.05, y: 1.48, z: -d * 0.5, yaw: Math.PI, w: 0.9, h: 1.05, paneId: 16, shutters: false });
  pushWin(structParts, glassParts, { x: 1.05, y: h1 + 1.25, z: -d2 * 0.5, yaw: Math.PI, w: 0.88, h: 1.05, paneId: 17, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: -1.05, y: h1 + 1.25, z: -d2 * 0.5, yaw: Math.PI, w: 0.88, h: 1.05, paneId: 18, shutters: true, shutterRgb: SHUTTER });

  // Side walls (±X)
  pushWin(structParts, glassParts, { x: w * 0.5, y: 1.48, z: -1.25, yaw: Math.PI / 2, w: 0.92, h: 1.04, paneId: 21, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: w * 0.5, y: 1.48, z: 1.35, yaw: Math.PI / 2, w: 0.92, h: 1.04, paneId: 22, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: w2 * 0.5, y: h1 + 1.25, z: -1.3, yaw: Math.PI / 2, w: 0.86, h: 1.02, paneId: 23, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: w2 * 0.5, y: h1 + 1.25, z: 1.4, yaw: Math.PI / 2, w: 0.86, h: 1.02, paneId: 24, shutters: true, shutterRgb: SHUTTER });

  pushWin(structParts, glassParts, { x: -w * 0.5, y: 1.48, z: 0.2, yaw: -Math.PI / 2, w: 0.96, h: 1.05, paneId: 25, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: -w2 * 0.5, y: h1 + 1.25, z: -1.3, yaw: -Math.PI / 2, w: 0.86, h: 1.02, paneId: 26, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: -w2 * 0.5, y: h1 + 1.25, z: 1.35, yaw: -Math.PI / 2, w: 0.86, h: 1.02, paneId: 27, shutters: true, shutterRgb: SHUTTER });

  const chim = buildChimneyParts({ x: -1.25, y: h + 0.2, z: -1.35, w: 0.68, h: roofH * 0.95 + 0.9, stoneRgb: CHIM_STONE });
  structParts.push(...chim.structParts, ...chim.snowParts);

  return {
    name: 'townhouse',
    radius: Math.hypot(w2, d2) * 0.54,
    structGeo: mergeTagged(structParts),
    glassGeo: finalizeGlass(glassParts),
    chimneyTop: chim.topPos,
    lights: gableStringLights(w2, d2, h, roofH, 0.45, 0.48),
    doorDir: [0, 0, 1],
    doorPos: [1.05, 1.2, d * 0.5 + 0.5],
  };
}

// ---------------------------------------------------------------------------
// Archetype 2: L-Shaped Alpine Chalet / Inn (centered cleanly around origin)
// ---------------------------------------------------------------------------
function buildLChaletArchetype() {
  // Main volume along Z (shifted -X), wing protruding to +X so footprint is centered at (0,0)
  const ox = -1.15;
  const w = 4.5, d = 6.0, h = 3.5, roofH = 2.4;
  const ww = 3.4, wd = 3.6, wh = 3.15, wRoofH = 1.95;
  const wx = ox + w * 0.5 + ww * 0.5 - 0.45, wz = -0.7;
  const structParts = [];
  const glassParts = [];

  // Main volume stone base + walls
  structParts.push(makeBox(w + 0.22, 0.52, d + 0.22, ox, 0.26, 0, STONE, MAT_STONE));
  structParts.push(makeBox(w, h - 0.35, d, ox, 0.35 + (h - 0.35) * 0.5, 0, PLASTER, MAT_PLASTER));

  // Cross-wing stone base + walls
  structParts.push(makeBox(ww + 0.22, 0.52, wd + 0.22, wx, 0.26, wz, STONE, MAT_STONE));
  structParts.push(makeBox(ww, wh - 0.35, wd, wx, 0.35 + (wh - 0.35) * 0.5, wz, PLASTER, MAT_PLASTER));

  // Corner timber posts
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      structParts.push(makeBox(0.18, h, 0.18, ox + sx * (w * 0.5 - 0.02), h * 0.5, sz * (d * 0.5 - 0.02), TIMBER, MAT_TIMBER));
    }
  }
  for (const sz of [-1, 1]) {
    structParts.push(makeBox(0.18, wh, 0.18, wx + ww * 0.5 - 0.02, wh * 0.5, wz + sz * (wd * 0.5 - 0.02), TIMBER, MAT_TIMBER));
  }

  // Main snowy roof
  const mainRoof = buildGableRoofParts({ w, d, h: roofH, overhangX: 0.44, overhangZ: 0.46, snowThick: 0.26, seed: 6.1 });
  for (const g of [...mainRoof.structParts, ...mainRoof.snowParts]) {
    g.translate(ox, h, 0);
    structParts.push(g);
  }

  // Cross-wing snowy roof (rotated 90 deg so its ridge runs along X into the main roof)
  const wingRoof = buildGableRoofParts({ w: wd, d: ww + 1.0, h: wRoofH, overhangX: 0.38, overhangZ: 0.42, snowThick: 0.23, seed: 9.4 });
  for (const g of [...wingRoof.structParts, ...wingRoof.snowParts]) {
    g.rotateY(Math.PI / 2);
    g.translate(wx - 0.5, wh, wz);
    structParts.push(g);
  }

  // Sheltered doorway tucked in the cozy inner L-corner facing +Z on the wing!
  pushDoor(structParts, glassParts, { x: wx + 0.1, y: 0.1, z: wz + wd * 0.5, yaw: 0, paneId: 30 });

  // Front main gable (+Z) windows
  pushWin(structParts, glassParts, { x: ox - 0.92, y: 1.65, z: d * 0.5, yaw: 0, w: 0.96, h: 1.15, paneId: 31, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: ox + 0.92, y: 1.65, z: d * 0.5, yaw: 0, w: 0.96, h: 1.15, paneId: 32, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: ox, y: h + roofH * 0.44, z: d * 0.5, yaw: 0, w: 0.78, h: 0.85, paneId: 33, paneType: 1, shutters: false });

  // Wing outer gable (+X) windows
  pushWin(structParts, glassParts, { x: wx + ww * 0.5, y: 1.58, z: wz, yaw: Math.PI / 2, w: 1.05, h: 1.12, paneId: 34, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: wx + ww * 0.5, y: wh + wRoofH * 0.42, z: wz, yaw: Math.PI / 2, w: 0.66, h: 0.72, paneId: 35, paneType: 1, shutters: false });

  // Main +X side near front
  pushWin(structParts, glassParts, { x: ox + w * 0.5, y: 1.65, z: 1.95, yaw: Math.PI / 2, w: 0.88, h: 1.08, paneId: 36, shutters: true, shutterRgb: SHUTTER });

  // Left (-X) & Back (-Z) walls
  pushWin(structParts, glassParts, { x: ox - w * 0.5, y: 1.65, z: -1.45, yaw: -Math.PI / 2, w: 0.94, h: 1.1, paneId: 37, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: ox - w * 0.5, y: 1.65, z: 1.35, yaw: -Math.PI / 2, w: 0.94, h: 1.1, paneId: 38, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: ox, y: 1.65, z: -d * 0.5, yaw: Math.PI, w: 1.0, h: 1.1, paneId: 39, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: wx + 0.15, y: 1.55, z: wz - wd * 0.5, yaw: Math.PI, w: 0.88, h: 1.02, paneId: 40, shutters: false });

  const chim = buildChimneyParts({ x: ox - 1.0, y: h + 0.25, z: -1.2, w: 0.7, h: roofH * 0.92 + 0.95, stoneRgb: CHIM_STONE });
  structParts.push(...chim.structParts, ...chim.snowParts);

  return {
    name: 'l_chalet',
    radius: 4.95,
    structGeo: mergeTagged(structParts),
    glassGeo: finalizeGlass(glassParts),
    chimneyTop: chim.topPos,
    lights: gableStringLights(w, d, h, roofH, 0.44, 0.46).map(([lx, ly, lz]) => [lx + ox, ly, lz]),
    doorDir: [0, 0, 1],
    doorPos: [wx + 0.1, 1.2, wz + wd * 0.5 + 0.5],
  };
}

// ---------------------------------------------------------------------------
// Archetype 3: Steep-Gabled Narrow Alpine Chalet with Wooden Balcony
// ---------------------------------------------------------------------------
function buildSteepChaletArchetype() {
  const w = 4.1, d = 5.6, h = 3.25, roofH = 3.35;
  const structParts = [];
  const glassParts = [];

  structParts.push(makeBox(w + 0.22, 0.52, d + 0.22, 0, 0.26, 0, STONE, MAT_STONE));
  structParts.push(makeBox(w, h - 0.35, d, 0, 0.35 + (h - 0.35) * 0.5, 0, PLASTER, MAT_PLASTER));

  // Corner posts + timber horizontal siding trim
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      structParts.push(makeBox(0.18, h, 0.18, sx * (w * 0.5 - 0.02), h * 0.5, sz * (d * 0.5 - 0.02), TIMBER, MAT_TIMBER));
    }
  }

  // Dramatic steep overhanging snowy gable roof
  const roof = buildGableRoofParts({ w, d, h: roofH, overhangX: 0.52, overhangZ: 0.62, snowThick: 0.26, seed: 12.7 });
  for (const g of [...roof.structParts, ...roof.snowParts]) {
    g.translate(0, h, 0);
    structParts.push(g);
  }

  // Charming cantilevered wooden alpine balcony on the front gable (+Z) at y = h!
  {
    const bw = w * 0.72, bd = 0.78, by = h - 0.06, bz = d * 0.5 + bd * 0.5;
    // Deck & underside beams
    structParts.push(makeBox(bw, 0.14, bd, 0, by, bz, TIMBER, MAT_TIMBER));
    // Balustrade posts & top rail
    const railH = 0.78;
    structParts.push(makeBox(bw, 0.09, 0.09, 0, by + railH, d * 0.5 + bd - 0.05, TIMBER, MAT_TIMBER));
    // Snow cushion resting on top of the balcony rail!
    structParts.push(makeBox(bw + 0.04, 0.08, 0.11, 0, by + railH + 0.075, d * 0.5 + bd - 0.05, SNOW, MAT_SNOW));
    for (let k = -2; k <= 2; k++) {
      structParts.push(makeBox(0.08, railH, 0.08, k * (bw * 0.23), by + railH * 0.5, d * 0.5 + bd - 0.05, TIMBER_DARK, MAT_TIMBER));
    }
    // Side rails
    for (const sx of [-1, 1]) {
      structParts.push(makeBox(0.08, 0.08, bd, sx * (bw * 0.5 - 0.04), by + railH, bz, TIMBER, MAT_TIMBER));
    }
    // Warm balcony door/window opening onto the balcony
    pushWin(structParts, glassParts, { x: 0, y: h + 0.92, z: d * 0.5, yaw: 0, w: 0.96, h: 1.55, paneId: 50, shutters: true, snowSill: false, shutterRgb: SHUTTER });
  }

  // Front ground floor: door + shuttered window
  pushDoor(structParts, glassParts, { x: -0.82, y: 0.1, z: d * 0.5, yaw: 0, doorW: 0.88, doorH: 1.88, paneId: 51, hasCanopy: false });
  pushWin(structParts, glassParts, { x: 0.95, y: 1.55, z: d * 0.5, yaw: 0, w: 0.88, h: 1.05, paneId: 52, shutters: true, shutterRgb: SHUTTER });

  // Back gable (-Z)
  pushWin(structParts, glassParts, { x: 0, y: 1.55, z: -d * 0.5, yaw: Math.PI, w: 0.96, h: 1.08, paneId: 53, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: 0, y: h + 1.05, z: -d * 0.5, yaw: Math.PI, w: 0.82, h: 0.95, paneId: 54, paneType: 1, shutters: false });

  // Side walls (±X)
  pushWin(structParts, glassParts, { x: w * 0.5, y: 1.55, z: -1.3, yaw: Math.PI / 2, w: 0.88, h: 1.04, paneId: 55, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: w * 0.5, y: 1.55, z: 1.3, yaw: Math.PI / 2, w: 0.88, h: 1.04, paneId: 56, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: -w * 0.5, y: 1.55, z: -1.2, yaw: -Math.PI / 2, w: 0.88, h: 1.04, paneId: 57, shutters: true, shutterRgb: SHUTTER });
  pushWin(structParts, glassParts, { x: -w * 0.5, y: 1.55, z: 1.25, yaw: -Math.PI / 2, w: 0.88, h: 1.04, paneId: 58, shutters: true, shutterRgb: SHUTTER });

  const chim = buildChimneyParts({ x: 0.9, y: h + 0.4, z: -1.2, w: 0.62, h: roofH * 0.88 + 0.85, stoneRgb: CHIM_STONE });
  structParts.push(...chim.structParts, ...chim.snowParts);

  return {
    name: 'steep_chalet',
    radius: Math.hypot(w, d) * 0.54,
    structGeo: mergeTagged(structParts),
    glassGeo: finalizeGlass(glassParts),
    chimneyTop: chim.topPos,
    lights: gableStringLights(w, d, h, roofH, 0.52, 0.62),
    doorDir: [0, 0, 1],
    doorPos: [-0.82, 1.2, d * 0.5 + 0.5],
  };
}

// ---------------------------------------------------------------------------
// Shared TSL materials for all village house archetypes
// ---------------------------------------------------------------------------
function createHouseMaterials({ uTime, moonDir }) {
  // 1. Solid structure + puffy snow material (driven by vertex color + aMat + per-instance tints)
  const structMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0.0 });
  {
    const vCol = attribute('color', 'vec3');
    const aMat = attribute('aMat', 'float');
    const wallTint = attribute('aWallTint', 'vec3');
    const accentTint = attribute('aAccentTint', 'vec3');

    const nFine = mx_noise_float(positionWorld.mul(1.8)).mul(0.5).add(0.5);
    const nDrift = mx_noise_float(positionWorld.mul(0.55)).mul(0.5).add(0.5);
    const up = smoothstep(0.1, 0.85, normalWorld.y);

    // Plaster (0): deep moody moonlit plaster tinted per-house, slight weathering
    const colPlaster = vCol.mul(wallTint).mul(nFine.mul(0.18).add(0.86));
    // Timber (1): dark weathered alpine wood
    const colTimber = vCol.mul(nFine.mul(0.24).add(0.84));
    // Snow (2): rich moonlit alpine snow (cool blue-indigo in shadow/drift, crisp moonlit crest)
    const colSnow = mix(vec3(0.43, 0.50, 0.64), vec3(0.68, 0.74, 0.87), nDrift.mul(0.42).add(up.mul(0.58)));
    // Painted accent (3): shutters, doors, bows
    const colAccent = vCol.mul(accentTint).mul(nFine.mul(0.15).add(0.9));
    // Stone/masonry (4): textured alpine stone & chimney brick
    const stoneTex = mx_noise_float(positionWorld.mul(3.4)).mul(0.32).add(0.82);
    const colStone = vCol.mul(stoneTex);

    const isTimber = step(0.5, aMat).mul(step(aMat, 1.5));
    const isSnow = step(1.5, aMat).mul(step(aMat, 2.5));
    const isAccent = step(2.5, aMat).mul(step(aMat, 3.5));
    const isStone = step(3.5, aMat);

    let col = colPlaster;
    col = mix(col, colTimber, isTimber);
    col = mix(col, colSnow, isSnow);
    col = mix(col, colAccent, isAccent);
    col = mix(col, colStone, isStone);

    structMat.colorNode = col;
    structMat.roughnessNode = mix(float(0.92), float(0.8), isSnow);

    // Subtle moonlight sparkle on roof snow!
    const gl = hash(floor(positionWorld.mul(8.5)).dot(vec3(1, 57, 113)));
    const halfVec = normalize(normalize(cameraPosition.sub(positionWorld)).add(moonDir));
    const glint = step(0.995, gl).mul(pow(max(dot(halfVec, normalWorld), 0.0), 6.0));
    structMat.emissiveNode = vec3(0.65, 0.76, 0.96).mul(glint).mul(isSnow).mul(1.2);
  }

  // 2. Window & Porch Lantern Glass material
  const glassMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.16, metalness: 0.08 });
  {
    const aPane = attribute('aPane', 'vec2');
    const aHouse = attribute('aHouse', 'float');
    const paneId = aPane.x;
    const paneType = aPane.y; // 0 = regular, 1 = attic/dormer, 2 = porch sconce / fanlight
    const puv = uv();

    const cellSeed = hash(aHouse.mul(733.1).add(paneId.mul(37.3)));
    const tempSeed = hash(cellSeed.mul(91.7).add(aHouse.mul(13.1)));
    const curtainSeed = hash(cellSeed.mul(53.3).add(7.7));

    const isLantern = step(1.5, paneType);
    const isAttic = step(0.5, paneType).mul(step(paneType, 1.5));
    // ~71% of regular windows lit, ~56% of attic windows lit, 100% of porch lanterns lit
    const litProb = mix(float(0.29), float(0.44), isAttic);
    const isLit = max(isLantern, step(litProb, cellSeed));

    // Warm room colour palette: hearth-amber -> honey-gold -> soft candlelight
    const cHearth = vec3(1.0, 0.42, 0.12);
    const cHoney = vec3(1.0, 0.64, 0.25);
    const cCandle = vec3(1.0, 0.78, 0.44);
    const roomCol = mix(mix(cHearth, cHoney, smoothstep(0.0, 0.6, tempSeed)), cCandle, smoothstep(0.6, 1.0, tempSeed));
    const lanternCol = vec3(1.0, 0.56, 0.2);

    // Interior living depth: warmer/brighter in lower half, subtle curtain drapes at top corners
    const vertGrad = mix(float(1.12), float(0.76), smoothstep(0.15, 0.95, puv.y));
    const dxCenter = abs(puv.x.sub(0.5)).mul(2.0); // 0 at center, 1 at edges
    const hasCurtain = step(0.48, curtainSeed).mul(float(1).sub(isLantern));
    // Draped curtain curve pinching toward upper corners
    const drapeEdge = float(0.38).add(smoothstep(0.0, 0.85, puv.y).mul(0.42));
    const curtainMask = smoothstep(drapeEdge.sub(0.08), drapeEdge.add(0.08), dxCenter).mul(smoothstep(0.12, 0.35, puv.y));
    const interiorShade = vertGrad.mul(float(1).sub(curtainMask.mul(hasCurtain).mul(0.58)));

    // Crisp subtle inner leaded-glass crossbars (complements the 3D mullions from far away)
    const innerMull = smoothstep(0.045, 0.015, abs(puv.x.sub(0.5))).max(smoothstep(0.045, 0.015, abs(puv.y.sub(0.5))));
    const mullFade = float(1).sub(innerMull.mul(0.72).mul(float(1).sub(isLantern)));

    // Gentle living fireplace/candlelight flicker
    const flick = sin(uTime.mul(cellSeed.mul(2.4).add(1.1)).add(cellSeed.mul(62.0))).mul(0.05)
      .add(sin(uTime.mul(6.7).add(cellSeed.mul(27.0))).mul(0.025))
      .add(0.95);

    const intensity = select(isLantern.greaterThan(0.5), float(3.4), mix(float(3.0), float(2.2), isAttic));
    const glow = mix(roomCol, lanternCol, isLantern).mul(isLit).mul(interiorShade).mul(mullFade).mul(flick).mul(intensity);

    // Unlit glass reflects deep cold midnight sky slightly
    glassMat.colorNode = mix(vec3(0.035, 0.05, 0.085), vec3(0.12, 0.08, 0.05), isLit);
    glassMat.emissiveNode = glow;
  }

  return { structMat, glassMat };
}

// ---------------------------------------------------------------------------
// Build and place all houses + eave string lights
// ---------------------------------------------------------------------------
export function buildHouses({ scene, uTime, moonDir, r, groundY, streets, occupied, free }) {
  const archetypes = [
    buildCottageArchetype(),
    buildTownhouseArchetype(),
    buildLChaletArchetype(),
    buildSteepChaletArchetype(),
  ];

  // Moody alpine plaster wall palette (kept deep & atmospheric for night scene)
  const wallPalette = [
    [0.24, 0.16, 0.13], // warm aged timber-plaster brown
    [0.29, 0.24, 0.20], // warm cream-ochre plaster
    [0.18, 0.19, 0.23], // cool alpine slate plaster
    [0.25, 0.14, 0.12], // muted barn terracotta-brown
    [0.22, 0.21, 0.19], // weathered limestone grey-beige
    [0.20, 0.15, 0.12], // deep walnut chalet
  ];
  const accentPalette = [
    [0.28, 0.11, 0.09], // deep alpine crimson shutters
    [0.09, 0.17, 0.13], // forest pine green shutters
    [0.12, 0.14, 0.20], // slate blue shutters
    [0.22, 0.13, 0.08], // warm chestnut wood
  ];

  const houses = [];
  const byType = archetypes.map(() => []);

  // Place houses along streets, facing the street cleanly so porches & warm windows greet the paths!
  for (const st of streets) {
    for (let k = 0; k < 230; k++) {
      const u = r();
      const [sx, sz] = st(u);
      const u2 = Math.min(1, u + 0.015);
      const [sx2, sz2] = st(u2);
      const tx = sx2 - sx, tz = sz2 - sz;
      const tLen = Math.hypot(tx, tz) || 1;
      // Normal perpendicular to street
      const nx = -tz / tLen, nz = tx / tLen;
      const side = r() < 0.5 ? -1 : 1;

      const archIdx = Math.floor(r() * archetypes.length);
      const arch = archetypes[archIdx];
      const scale = 0.82 + r() * 0.28;
      const rad = arch.radius * scale + 0.48;
      const distFromStreet = 2.8 + rad + r() * 2.2;
      const x = sx + nx * side * distFromStreet;
      const z = sz + nz * side * distFromStreet;

      if (Math.abs(x) > 62 || z > 6 || z < -98) continue;
      // Keep a clean sightline corridor immediately in front of the plaza Christmas tree [5, -30]
      if (x > -2 && x < 12 && z > -24 && z < -11) continue;
      if (!free(x, z, rad)) continue;

      occupied.push([x, z, rad]);
      // Face toward the street (-side * normal), with slight natural jitter
      const faceX = -nx * side, faceZ = -nz * side;
      const yaw = Math.atan2(faceX, faceZ) + (r() - 0.5) * 0.24;
      const y = groundY(x, z) - 0.34;
      const houseSeed = r();
      const hasStringLights = r() < 0.52;
      const hasChimneySmoke = r() < 0.48;
      const wallTint = wallPalette[Math.floor(r() * wallPalette.length)];
      const accentTint = accentPalette[Math.floor(r() * accentPalette.length)];

      const hRec = {
        x, y, z, yaw, scale, archIdx,
        w: 5 * scale, d: 5.5 * scale, h: 3.5 * scale, roof: 2.4 * scale,
        houseSeed, hasStringLights, hasChimneySmoke, wallTint, accentTint,
      };
      houses.push(hRec);
      byType[archIdx].push(hRec);
      if (houses.length >= 82) break;
    }
    if (houses.length >= 82) break;
  }

  const { structMat, glassMat } = createHouseMaterials({ uTime, moonDir });
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), Sc = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);
  const smokeSpots = [];
  const lightSpills = [];
  const stringBulbData = []; // { pos: [x,y,z], col: [r,g,b], seed }

  const bulbPalette = [
    [1.0, 0.72, 0.34], // warm champagne
    [1.0, 0.60, 0.22], // warm amber
    [1.0, 0.78, 0.42], // warm white
    [1.0, 0.22, 0.12], // ruby accent
    [1.0, 0.74, 0.30], // gold
  ];

  archetypes.forEach((arch, idx) => {
    const list = byType[idx];
    if (!list.length) return;
    const count = list.length;

    const aWallTint = new Float32Array(count * 3);
    const aAccentTint = new Float32Array(count * 3);
    const aHouse = new Float32Array(count);

    const sGeo = arch.structGeo;
    const gGeo = arch.glassGeo;

    list.forEach((hh, i) => {
      aWallTint.set(hh.wallTint, i * 3);
      aAccentTint.set(hh.accentTint, i * 3);
      aHouse[i] = hh.houseSeed;
    });

    sGeo.setAttribute('aWallTint', new THREE.InstancedBufferAttribute(aWallTint, 3));
    sGeo.setAttribute('aAccentTint', new THREE.InstancedBufferAttribute(aAccentTint, 3));
    gGeo.setAttribute('aHouse', new THREE.InstancedBufferAttribute(aHouse, 1));

    const sMesh = new THREE.InstancedMesh(sGeo, structMat, count);
    const gMesh = new THREE.InstancedMesh(gGeo, glassMat, count);

    list.forEach((hh, i) => {
      Q.setFromAxisAngle(Y, hh.yaw);
      M.compose(P.set(hh.x, hh.y, hh.z), Q, Sc.set(hh.scale, hh.scale, hh.scale));
      sMesh.setMatrixAt(i, M);
      gMesh.setMatrixAt(i, M);

      // World-space chimney smoke spot
      if (hh.hasChimneySmoke) {
        const cp = new THREE.Vector3(...arch.chimneyTop).multiplyScalar(hh.scale).applyQuaternion(Q).add(P);
        smokeSpots.push([cp.x, cp.y, cp.z]);
      }

      // Warm snow light spill around the house (strongest in front of doorway & lit windows)
      const dp = new THREE.Vector3(...arch.doorPos).multiplyScalar(hh.scale).applyQuaternion(Q).add(P);
      lightSpills.push({ x: dp.x, z: dp.z, radius: 5.8 * hh.scale, intensity: 0.72, color: [1.0, 0.52, 0.18] });
      // Softer all-around window spill
      lightSpills.push({ x: hh.x, z: hh.z, radius: 7.4 * hh.scale, intensity: 0.34, color: [1.0, 0.56, 0.22] });

      // Festive eave string lights on selected houses
      if (hh.hasStringLights) {
        const warmOnly = r() < 0.65;
        for (let b = 0; b < arch.lights.length; b++) {
          const lp = new THREE.Vector3(...arch.lights[b]).multiplyScalar(hh.scale).applyQuaternion(Q).add(P);
          const col = warmOnly
            ? bulbPalette[b % 3]
            : bulbPalette[b % bulbPalette.length];
          stringBulbData.push({ x: lp.x, y: lp.y, z: lp.z, col, seed: r() });
        }
      }
    });

    scene.add(sMesh, gMesh);
  });

  // Single instanced draw call for ALL house eave string lights
  if (stringBulbData.length > 0) {
    const N = stringBulbData.length;
    const bGeo = new THREE.OctahedronGeometry(0.068, 0);
    const cols = new Float32Array(N * 3);
    const seeds = new Float32Array(N);
    const bMat = new THREE.MeshBasicNodeMaterial();
    const bMesh = new THREE.InstancedMesh(bGeo, bMat, N);
    stringBulbData.forEach((b, i) => {
      M.compose(P.set(b.x, b.y, b.z), Q.identity(), Sc.set(1, 1, 1));
      bMesh.setMatrixAt(i, M);
      cols.set(b.col, i * 3);
      seeds[i] = b.seed;
    });
    bGeo.setAttribute('aCol', new THREE.InstancedBufferAttribute(cols, 3));
    bGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    const sd = attribute('aSeed', 'float');
    // Subtle organic twinkling
    const tw = sin(uTime.mul(sd.mul(1.8).add(0.8)).add(sd.mul(62.8))).mul(0.28).add(0.82);
    bMat.colorNode = attribute('aCol', 'vec3').mul(tw).mul(2.8);
    scene.add(bMesh);
  }

  return { houses, smokeSpots, lightSpills };
}
