// Alpine village houses: 4 distinct architectural archetypes (Cozy Cottage,
// Two-Storey Timber-Frame w/ Dormer, L-Shaped Chalet, Narrow Steep-Gable Chalet)
// with 3D framed windows, shutters, snow sills, doors with wreaths & porch sconces,
// thick overhanging snowy roofs, chimneys, and twinkling eave string lights.
import * as THREE from 'three/webgpu';
import {
  vec2, vec3, float, mix, smoothstep, abs, sin, fract, hash, step, select,
  positionWorld, normalWorld, cameraPosition, normalize, dot, max, pow, floor, clamp,
  attribute, uv, mx_noise_float,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  MAT_PLASTER, MAT_TIMBER, MAT_SNOW, MAT_ACCENT, MAT_STONE, MAT_FESTIVE,
  makeBox, tagGeo, mergeTagged,
  buildGableRoofParts, buildWindowParts, buildDoorParts, buildChimneyParts,
} from './geometry.js';
import { rad as lrad, cyc as lcyc } from '../loopNodes.js';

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
    eaveAnchors: [
      [-w * 0.5 - 0.24, h - 0.12, d * 0.5 + 0.28],
      [w * 0.5 + 0.24, h - 0.12, d * 0.5 + 0.28],
      [0, h + roofH * 0.62, d * 0.5 + 0.32],
      [-w * 0.5 - 0.24, h - 0.12, -d * 0.5 - 0.28],
      [w * 0.5 + 0.24, h - 0.12, -d * 0.5 - 0.28],
    ],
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
    eaveAnchors: [
      [-w2 * 0.5 - 0.24, h - 0.12, d2 * 0.5 + 0.28],
      [w2 * 0.5 + 0.24, h - 0.12, d2 * 0.5 + 0.28],
      [0, h + roofH * 0.48, d2 * 0.5 + 0.32],
      [-w2 * 0.5 - 0.24, h - 0.12, -d2 * 0.5 - 0.28],
      [w2 * 0.5 + 0.24, h - 0.12, -d2 * 0.5 - 0.28],
    ],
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
    eaveAnchors: [
      [ox - w * 0.5 - 0.24, h - 0.12, d * 0.5 + 0.28],
      [ox + w * 0.5 + 0.24, h - 0.12, d * 0.5 + 0.28],
      [wx + ww * 0.5 + 0.22, wh - 0.12, wz + wd * 0.5 + 0.20],
      [ox - w * 0.5 - 0.24, h - 0.12, -d * 0.5 - 0.28],
      [wx + ww * 0.5 + 0.22, wh - 0.12, wz - wd * 0.5 - 0.20],
    ],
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
    eaveAnchors: [
      [-w * 0.5 - 0.28, h - 0.12, d * 0.5 + 0.36],
      [w * 0.5 + 0.28, h - 0.12, d * 0.5 + 0.36],
      [0, h + roofH * 0.52, d * 0.5 + 0.38],
      [-w * 0.5 - 0.28, h - 0.12, -d * 0.5 - 0.36],
      [w * 0.5 + 0.28, h - 0.12, -d * 0.5 - 0.36],
    ],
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
    // Untinted festive trim (5): lush evergreen door wreaths & bright crimson ribbon bows
    const colFestive = vCol.mul(nFine.mul(0.14).add(0.92));

    const isTimber = step(0.5, aMat).mul(step(aMat, 1.5));
    const isSnow = step(1.5, aMat).mul(step(aMat, 2.5));
    const isAccent = step(2.5, aMat).mul(step(aMat, 3.5));
    const isStone = step(3.5, aMat).mul(step(aMat, 4.5));
    const isFestive = step(4.5, aMat);

    let col = colPlaster;
    col = mix(col, colTimber, isTimber);
    col = mix(col, colSnow, isSnow);
    col = mix(col, colAccent, isAccent);
    col = mix(col, colStone, isStone);
    col = mix(col, colFestive, isFestive);

    structMat.colorNode = col;
    structMat.roughnessNode = mix(float(0.92), float(0.8), isSnow);

    // Subtle moonlight sparkle on roof snow + faint warm visibility boost on crimson bows/wreaths
    const gl = hash(floor(positionWorld.mul(8.5)).dot(vec3(1, 57, 113)));
    const halfVec = normalize(normalize(cameraPosition.sub(positionWorld)).add(moonDir));
    const glint = step(0.995, gl).mul(pow(max(dot(halfVec, normalWorld), 0.0), 6.0));
    const festiveLift = vCol.mul(isFestive).mul(0.22);
    structMat.emissiveNode = vec3(0.65, 0.76, 0.96).mul(glint).mul(isSnow).mul(1.2).add(festiveLift);
  }

  // 2. Window, Porch Lantern & Wreath Pip Glass material
  const glassMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.14, metalness: 0.12 });
  {
    const aPane = attribute('aPane', 'vec2');
    const aHouseInfo = attribute('aHouseInfo', 'vec4'); // x=seed, y=litProb, z=isDarkHouse, w=plazaProx
    const houseSeed = aHouseInfo.x;
    const houseLitProb = aHouseInfo.y;
    const isDarkHouse = aHouseInfo.z;
    const paneId = aPane.x;
    const paneType = aPane.y; // 0 = regular, 1 = attic/dormer, 2 = porch sconce/fanlight, 3 = wreath fairy pip
    const puv = uv();

    const cellSeed = hash(houseSeed.mul(733.1).add(paneId.mul(37.3)));
    const typeSeed = hash(cellSeed.mul(91.7).add(houseSeed.mul(13.1)));
    const tempSeed = hash(cellSeed.mul(173.3).add(houseSeed.mul(29.7)));
    const curtainSeed = hash(cellSeed.mul(53.3).add(7.7));
    const toggleSeed = hash(cellSeed.mul(137.9).add(houseSeed.mul(51.3)));

    const isAttic = step(0.5, paneType).mul(step(paneType, 1.5));
    const isLantern = step(1.5, paneType).mul(step(paneType, 2.5));
    const isWreathPip = step(2.5, paneType);
    const isSpecial = max(isLantern, isWreathPip);

    // Target ~35-45% windows lit overall: plaza area is most lit, whole dark houses stay dark,
    // attic windows lit less frequently than main living-room floors.
    const effLitProb = mix(houseLitProb, houseLitProb.mul(0.58), isAttic);
    const baseWinLit = step(float(1).sub(effLitProb), cellSeed);

    // Slow, organic switching on/off (~24% of regular windows on active houses softly fade over ~2.2s)
    const canToggle = step(0.76, toggleSeed).mul(float(1).sub(isSpecial)).mul(float(1).sub(isDarkHouse));
    const period = mix(float(20.0), float(44.0), hash(toggleSeed.mul(83.1).add(2.3)));
    const phase = hash(toggleSeed.mul(19.7).add(5.1));
    const cyc = fract(uTime.mul(lcyc(float(1).div(period))).add(phase));
    const toggleFade = smoothstep(0.0, 0.075, cyc).mul(float(1).sub(smoothstep(0.46, 0.535, cyc)));

    const winLit = mix(baseWinLit, toggleFade, canToggle).mul(float(1).sub(isDarkHouse));
    // Porch lanterns & wreath pips stay on for most active houses, off on sleeping/dark houses
    const lanternLit = step(0.22, hash(houseSeed.mul(29.3).add(paneId.mul(4.1)))).mul(float(1).sub(isDarkHouse));
    const pipLit = float(1).sub(isDarkHouse);
    const isLit = select(
      isWreathPip.greaterThan(0.5),
      pipLit,
      select(isLantern.greaterThan(0.5), lanternLit, winLit),
    );

    // Window colour variety: ~56% warm tungsten, ~28% deeper candle-orange, ~16% cool TV-blue flicker
    const isTV = step(0.84, typeSeed).mul(float(1).sub(isAttic)).mul(float(1).sub(isSpecial));
    const isCandle = step(0.56, typeSeed).mul(step(typeSeed, 0.84)).mul(float(1).sub(isSpecial));

    const cTungA = vec3(1.0, 0.50, 0.14);
    const cTungB = vec3(1.0, 0.66, 0.26);
    const cTungC = vec3(1.0, 0.78, 0.44);
    const tungCol = mix(mix(cTungA, cTungB, smoothstep(0.0, 0.55, tempSeed)), cTungC, smoothstep(0.55, 1.0, tempSeed));

    const cCandle = mix(vec3(1.0, 0.30, 0.05), vec3(1.0, 0.44, 0.10), tempSeed);

    // Cool TV-blue interior flicker (subtle cyan/cobalt screen shifts, living-room feel)
    const tvShift = sin(uTime.mul(lrad(2.9)).add(cellSeed.mul(41.0))).mul(0.5).add(0.5);
    const tvPulse = sin(uTime.mul(lrad(7.3)).add(cellSeed.mul(19.0))).mul(0.18)
      .add(sin(uTime.mul(lrad(13.1)).add(cellSeed.mul(73.0))).mul(0.12))
      .add(0.86);
    const cTV = mix(vec3(0.28, 0.52, 1.0), vec3(0.56, 0.82, 1.0), tvShift);

    let roomCol = mix(tungCol, cCandle, isCandle);
    roomCol = mix(roomCol, cTV, isTV);

    const lanternCol = vec3(1.0, 0.56, 0.18);
    const pipCol = mix(vec3(1.0, 0.76, 0.34), vec3(1.0, 0.24, 0.12), step(0.72, cellSeed));
    const finalCol = select(
      isWreathPip.greaterThan(0.5),
      pipCol,
      mix(roomCol, lanternCol, isLantern),
    );

    // Interior living depth: warmer/brighter in lower half, subtle curtain drapes at top corners
    const vertGrad = mix(float(1.12), float(0.72), smoothstep(0.12, 0.95, puv.y));
    const dxCenter = abs(puv.x.sub(0.5)).mul(2.0);
    const hasCurtain = step(0.45, curtainSeed).mul(float(1).sub(isSpecial));
    const drapeEdge = float(0.38).add(smoothstep(0.0, 0.85, puv.y).mul(0.42));
    const curtainMask = smoothstep(drapeEdge.sub(0.08), drapeEdge.add(0.08), dxCenter).mul(smoothstep(0.12, 0.35, puv.y));
    const interiorShade = mix(vertGrad.mul(float(1).sub(curtainMask.mul(hasCurtain).mul(0.56))), float(1.0), isSpecial);

    // Crisp subtle inner leaded-glass crossbars (visible on BOTH lit and dark moonlit panes!)
    const innerMull = smoothstep(0.048, 0.015, abs(puv.x.sub(0.5))).max(smoothstep(0.048, 0.015, abs(puv.y.sub(0.5))));
    const mullFade = float(1).sub(innerMull.mul(0.76).mul(float(1).sub(isSpecial)));

    // Type-appropriate animation: gentle tungsten warmth, dancing candle flame, irregular TV flicker, twinkling wreath pips
    const tungFlick = sin(uTime.mul(lrad(cellSeed.mul(1.6).add(0.9))).add(cellSeed.mul(62.0))).mul(0.03).add(0.97);
    const candleFlick = sin(uTime.mul(lrad(4.1)).add(cellSeed.mul(51.0))).mul(0.11)
      .add(sin(uTime.mul(lrad(8.7)).add(cellSeed.mul(23.0))).mul(0.06))
      .add(0.90);
    const pipTwinkle = sin(uTime.mul(lrad(2.4)).add(cellSeed.mul(80.0))).mul(0.28).add(0.82);

    let flick = mix(tungFlick, candleFlick, isCandle);
    flick = mix(flick, tvPulse, isTV);
    flick = mix(flick, pipTwinkle, isWreathPip);

    // Controlled emissives so warm amber, deep candle-orange & cool TV-blue read clearly even from wide shot
    let winIntensity = mix(float(1.98), float(1.52), isAttic);
    winIntensity = mix(winIntensity, float(2.05), isCandle);
    winIntensity = mix(winIntensity, float(1.72), isTV);
    const intensity = select(
      isWreathPip.greaterThan(0.5),
      float(2.4),
      select(isLantern.greaterThan(0.5), float(2.55), winIntensity),
    );
    const litGlow = finalCol.mul(isLit).mul(interiorShade).mul(mullFade).mul(flick).mul(intensity);

    // Dark/unlit windows still read as cold moonlit glass panes (subtle sky Fresnel + faint moon specular), NOT black holes!
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const nW = normalize(normalWorld);
    const fres = pow(clamp(float(1).sub(max(dot(viewDir, nW), 0.0)), 0.0, 1.0), 2.4);
    const halfV = normalize(viewDir.add(moonDir));
    const moonSpec = pow(max(dot(halfV, nW), 0.0), 20.0);
    const glassRefl = mix(vec3(0.055, 0.085, 0.155), vec3(0.17, 0.24, 0.38), fres)
      .add(vec3(0.42, 0.54, 0.80).mul(moonSpec).mul(0.55));
    const unlitRefl = glassRefl.mul(mullFade).mul(float(1).sub(isLit)).mul(float(1).sub(isWreathPip));

    glassMat.colorNode = mix(vec3(0.045, 0.068, 0.12), vec3(0.12, 0.08, 0.05), isLit);
    glassMat.emissiveNode = litGlow.add(unlitRefl);
  }

  return { structMat, glassMat };
}

// ---------------------------------------------------------------------------
// Build and place all houses + eave string lights
// ---------------------------------------------------------------------------
export function buildHouses({ scene, uTime, moonDir, r, groundY, streets, occupied, free, plazaPos = [5, -30] }) {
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
      const distPlaza = Math.hypot(x - plazaPos[0], z - plazaPos[1]);
      const plazaProx = Math.max(0, Math.min(1, 1 - distPlaza / 46));
      // Whole houses may be dark/asleep (less likely near the festive plaza)
      const darkChance = distPlaza < 16 ? 0.04 : (distPlaza < 30 ? 0.18 : 0.28);
      const isDarkHouse = r() < darkChance;
      // Plaza area is the most lit (~55-68%), outer village sparser (~28-44%); overall village ~38-42% lit
      const litProb = isDarkHouse ? 0.0 : (0.30 + plazaProx * 0.30 + (r() - 0.5) * 0.14);
      // More houses sport festive eave string lights (especially around the plaza & active homes)
      const hasStringLights = !isDarkHouse ? (r() < (0.68 + plazaProx * 0.24)) : (r() < 0.18);
      const hasChimneySmoke = !isDarkHouse && r() < 0.52;
      const wallTint = wallPalette[Math.floor(r() * wallPalette.length)];
      const accentTint = accentPalette[Math.floor(r() * accentPalette.length)];

      const hRec = {
        x, y, z, yaw, scale, archIdx,
        w: 5 * scale, d: 5.5 * scale, h: 3.5 * scale, roof: 2.4 * scale,
        houseSeed, litProb, isDarkHouse, plazaProx,
        hasStringLights, hasChimneySmoke, wallTint, accentTint,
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
  const stringBulbData = []; // { x, y, z, col, seed, u }
  const eaveAnchors = [];    // world-space eave tie points for street garlands

  const warmPal = [
    [1.0, 0.72, 0.32], // warm champagne
    [1.0, 0.56, 0.18], // warm amber
    [1.0, 0.80, 0.44], // warm white
  ];
  const classicRedGoldPal = [
    [1.0, 0.72, 0.30], // warm gold
    [1.32, 0.16, 0.10], // Christmas ruby red (luminance-balanced)
    [1.0, 0.78, 0.42], // warm white
    [1.0, 0.58, 0.16], // amber
  ];
  const multiPal = [
    [1.0, 0.76, 0.36], // warm white
    [1.32, 0.16, 0.10], // festive red
    [0.14, 1.05, 0.30], // festive emerald green
    [1.10, 0.70, 0.16], // rich gold
    [0.28, 0.60, 1.32], // subtle sapphire blue
    [1.0, 0.76, 0.36], // warm white (anchor balance)
  ];

  archetypes.forEach((arch, idx) => {
    const list = byType[idx];
    if (!list.length) return;
    const count = list.length;

    const aWallTint = new Float32Array(count * 3);
    const aAccentTint = new Float32Array(count * 3);
    const aHouseInfo = new Float32Array(count * 4);

    const sGeo = arch.structGeo;
    const gGeo = arch.glassGeo;

    list.forEach((hh, i) => {
      aWallTint.set(hh.wallTint, i * 3);
      aAccentTint.set(hh.accentTint, i * 3);
      aHouseInfo[i * 4] = hh.houseSeed;
      aHouseInfo[i * 4 + 1] = hh.litProb;
      aHouseInfo[i * 4 + 2] = hh.isDarkHouse ? 1.0 : 0.0;
      aHouseInfo[i * 4 + 3] = hh.plazaProx;
    });

    sGeo.setAttribute('aWallTint', new THREE.InstancedBufferAttribute(aWallTint, 3));
    sGeo.setAttribute('aAccentTint', new THREE.InstancedBufferAttribute(aAccentTint, 3));
    gGeo.setAttribute('aHouseInfo', new THREE.InstancedBufferAttribute(aHouseInfo, 4));

    const sMesh = new THREE.InstancedMesh(sGeo, structMat, count);
    const gMesh = new THREE.InstancedMesh(gGeo, glassMat, count);

    list.forEach((hh, i) => {
      Q.setFromAxisAngle(Y, hh.yaw);
      M.compose(P.set(hh.x, hh.y, hh.z), Q, Sc.set(hh.scale, hh.scale, hh.scale));
      sMesh.setMatrixAt(i, M);
      gMesh.setMatrixAt(i, M);

      // Export world-space eave tie points + front-yard anchor for garlands & garden trees
      const frontDir = new THREE.Vector3(0, 0, 1).applyQuaternion(Q);
      const anchors = arch.eaveAnchors.map((ap) => {
        const v = new THREE.Vector3(...ap).multiplyScalar(hh.scale).applyQuaternion(Q).add(P);
        return [v.x, v.y, v.z];
      });
      eaveAnchors.push({
        house: hh,
        pts: anchors,
        frontDir: [frontDir.x, frontDir.z],
      });

      // World-space chimney smoke spot
      if (hh.hasChimneySmoke) {
        const cp = new THREE.Vector3(...arch.chimneyTop).multiplyScalar(hh.scale).applyQuaternion(Q).add(P);
        smokeSpots.push([cp.x, cp.y, cp.z]);
      }

      // Warm snow light spill around lit houses (dark houses cast no warm glow!)
      if (!hh.isDarkHouse) {
        const dp = new THREE.Vector3(...arch.doorPos).multiplyScalar(hh.scale).applyQuaternion(Q).add(P);
        const spillScale = 0.55 + hh.plazaProx * 0.45;
        lightSpills.push({ x: dp.x, z: dp.z, radius: 5.4 * hh.scale, intensity: 0.58 * spillScale, color: [1.0, 0.50, 0.16] });
        lightSpills.push({ x: hh.x, z: hh.z, radius: 6.6 * hh.scale, intensity: 0.24 * spillScale, color: [1.0, 0.54, 0.20] });
      }

      // Festive eave string lights on selected houses (warm, red+gold, or colourful)
      if (hh.hasStringLights) {
        const styleRoll = r();
        const pal = styleRoll < 0.44 ? warmPal : (styleRoll < 0.72 ? classicRedGoldPal : multiPal);
        const strandSeed = r();
        const len = arch.lights.length;
        for (let b = 0; b < len; b++) {
          const lp = new THREE.Vector3(...arch.lights[b]).multiplyScalar(hh.scale).applyQuaternion(Q).add(P);
          const col = pal[b % pal.length];
          stringBulbData.push({
            x: lp.x, y: lp.y, z: lp.z, col,
            seed: r(), strandSeed, u: b / Math.max(1, len - 1),
          });
        }
      }
    });

    scene.add(sMesh, gMesh);
  });

  // Single instanced draw call for ALL house eave string lights
  if (stringBulbData.length > 0) {
    const N = stringBulbData.length;
    const bGeo = new THREE.OctahedronGeometry(0.082, 0);
    const cols = new Float32Array(N * 3);
    const meta = new Float32Array(N * 3); // x = bulbSeed, y = strandSeed, z = u along eave
    const bMat = new THREE.MeshBasicNodeMaterial();
    const bMesh = new THREE.InstancedMesh(bGeo, bMat, N);
    stringBulbData.forEach((b, i) => {
      M.compose(P.set(b.x, b.y, b.z), Q.identity(), Sc.set(1, 1, 1));
      bMesh.setMatrixAt(i, M);
      cols.set(b.col, i * 3);
      meta[i * 3] = b.seed;
      meta[i * 3 + 1] = b.strandSeed;
      meta[i * 3 + 2] = b.u;
    });
    bGeo.setAttribute('aCol', new THREE.InstancedBufferAttribute(cols, 3));
    bGeo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(meta, 3));
    const aMeta = attribute('aMeta', 'vec3');
    const sd = aMeta.x;
    const strand = aMeta.y;
    const uPos = aMeta.z;
    // Subtle twinkling + gentle occasional traveling warm wave along some eaves
    const tw = sin(uTime.mul(lrad(sd.mul(1.8).add(0.9))).add(sd.mul(62.8))).mul(0.24).add(0.84);
    const wavePhase = fract(uTime.mul(lcyc(0.16)).add(strand.mul(7.0)));
    const waveDist = abs(uPos.sub(wavePhase.mul(1.6).sub(0.3)));
    const wave = smoothstep(0.22, 0.0, waveDist).mul(step(0.55, strand)).mul(0.55);
    bMat.colorNode = attribute('aCol', 'vec3').mul(tw.add(wave)).mul(2.35);
    scene.add(bMesh);
  }

  return { houses, smokeSpots, lightSpills, eaveAnchors };
}
