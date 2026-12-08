// Physically motivated grounding of the ceramic mug on the painted wooden windowsill:
// - Deep, crisp contact crevice AO directly beneath the foot ring & curved lower belly
// - Dual-light soft cast shadows (warm 3000K room lamp + cold winter night window) + handle shadow
// - Subtle warm burgundy glaze bounce reflection on the satin cream sill paint
// - Delicate damp condensation mug-ring catching real specular glints
import * as THREE from 'three/webgpu';
import {
  uv, positionWorld, vec2, vec3, float, mix, smoothstep, clamp, length, dot, exp, max,
  mx_noise_float,
} from 'three/tsl';
import { MUG } from './geometry.js';

export function createGrounding({ handleYaw = 0, sillBackZ = 0.0372, sillFrontZ = 0.204 } = {}) {
  const group = new THREE.Group();
  const planeSize = 0.28;
  const half = planeSize * 0.5;

  const hx = Math.cos(handleYaw);
  const hz = -Math.sin(handleYaw);

  // ---- 1. Contact AO, Dual-Light Soft Cast Shadows, Handle Shadow & Satin Glaze Reflection ----
  {
    const geo = new THREE.PlaneGeometry(planeSize, planeSize, 1, 1);
    geo.rotateX(-Math.PI / 2);

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    const localXZ = uv().sub(0.5).mul(planeSize);
    const r = length(localXZ);

    // Clip cleanly to the flat wooden sill top (never bleed onto sash rail or off front bullnose)
    const sillClip = smoothstep(sillBackZ, sillBackZ + 0.005, positionWorld.z)
      .mul(smoothstep(sillFrontZ, sillFrontZ - 0.008, positionWorld.z));

    // A) Tight dark contact crevice right under the ceramic foot ring + under-belly ambient occlusion
    const underFoot = smoothstep(MUG.footRadius + 0.0045, MUG.footRadius - 0.0020, r);
    const tightCrevice = exp(r.sub(MUG.footRadius).max(0.0).div(0.0075).negate()).mul(0.88);
    const bellyAO = exp(r.div(0.052).pow(2.0).negate()).mul(0.56);

    // B) Primary cast shadow from the warm 3000K tungsten room lamp at (+0.75, +0.46, +1.05)
    // Lamp is front-right-above -> casts soft penumbra toward back-left (-X, -Z)
    const lampDir = vec2(-0.71, -0.70);
    const lampAlong = dot(localXZ, lampDir);
    const lampPerp = length(localXZ.sub(lampDir.mul(lampAlong)));
    const lampBody = smoothstep(0.062, 0.018, lampPerp)
      .mul(smoothstep(-0.024, 0.016, lampAlong))
      .mul(smoothstep(0.125, 0.018, lampAlong));
    const lampShadow = lampBody.mul(0.62);

    // Subtle cast shadow of the mug's ear handle
    const handleCenter = vec2(hx, hz).mul(0.054).add(lampDir.mul(0.032));
    const dHandle = length(localXZ.sub(handleCenter).mul(vec2(1.0, 1.30)));
    const handleShadow = smoothstep(0.030, 0.005, dHandle).mul(0.32);

    // C) Soft cool-tinted diffuse shadow cast forward (+Z, +X) by the cold window light (-0.25, 0.40, -1.0)
    const winDir = vec2(0.24, 0.97);
    const winAlong = dot(localXZ, winDir);
    const winPerp = length(localXZ.sub(winDir.mul(winAlong)));
    const winShadow = smoothstep(0.055, 0.015, winPerp)
      .mul(smoothstep(-0.016, 0.018, winAlong))
      .mul(smoothstep(0.095, 0.014, winAlong))
      .mul(0.30);

    // D) Subtle warm burgundy glaze reflection on the satin painted sill in front-right of the belly
    const reflCenter = vec2(0.020, 0.038);
    const dRefl = length(localXZ.sub(reflCenter).mul(vec2(0.76, 1.08)));
    const glazeBounce = smoothstep(0.056, 0.008, dRefl)
      .mul(smoothstep(MUG.footRadius - 0.001, MUG.footRadius + 0.012, r))
      .mul(0.32);

    const shadowAlpha = clamp(
      max(underFoot.mul(0.95), max(tightCrevice, bellyAO.add(lampShadow).add(handleShadow).add(winShadow))),
      0.0,
      0.95,
    );

    // True linear-HDR dark shadow colors (so AgX tone mapping renders genuine grounded dark crevices!)
    const warmShadowCol = vec3(0.005, 0.0035, 0.0032);
    const coolShadowCol = vec3(0.004, 0.006, 0.012);
    const creviceCol = vec3(0.0018, 0.0014, 0.0014);
    let baseShadowCol = mix(warmShadowCol, coolShadowCol, clamp(winShadow.mul(2.4), 0.0, 0.65));
    baseShadowCol = mix(baseShadowCol, creviceCol, clamp(tightCrevice, 0.0, 1.0));

    // Faint deep burgundy-wine glaze reflection bounced onto the satin cream paint
    const bounceCol = vec3(0.115, 0.016, 0.012);
    const totalAlpha = clamp(shadowAlpha.add(glazeBounce.mul(float(1.0).sub(shadowAlpha))), 0.0, 0.95);
    const finalCol = mix(baseShadowCol, bounceCol, clamp(glazeBounce.div(max(totalAlpha, 0.001)).mul(1.1), 0.0, 0.85));

    const edgeFade = smoothstep(half, half - 0.025, max(localXZ.x.abs(), localXZ.y.abs()));

    mat.colorNode = finalCol;
    mat.opacityNode = totalAlpha.mul(sillClip).mul(edgeFade);

    const shadowMesh = new THREE.Mesh(geo, mat);
    shadowMesh.position.y = 0.00032;
    shadowMesh.renderOrder = 1;
    group.add(shadowMesh);
  }

  // ---- 2. Subtle Damp Condensation Mug-Ring on the Painted Sill ----
  {
    const ringSize = 0.16;
    const geo = new THREE.PlaneGeometry(ringSize, ringSize, 1, 1);
    geo.rotateX(-Math.PI / 2);

    const mat = new THREE.MeshPhysicalNodeMaterial({
      transparent: true,
      depthWrite: false,
      roughness: 0.06,
      metalness: 0.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.035,
      ior: 1.333,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    const pXZ = uv().sub(0.5).mul(ringSize);
    const sillClip = smoothstep(sillBackZ + 0.002, sillBackZ + 0.008, positionWorld.z)
      .mul(smoothstep(sillFrontZ, sillFrontZ - 0.008, positionWorld.z));

    // Slightly offset damp ring in front-right where the mug was set down before (visible in close-up & main!)
    const offsetCenter = vec2(0.024, 0.018);
    const rRing = length(pXZ.sub(offsetCenter));
    const nBreak = mx_noise_float(vec3(pXZ.mul(82.0), float(2.7))).mul(0.5).add(0.5);
    const nMicro = mx_noise_float(vec3(pXZ.mul(195.0), float(5.4))).mul(0.5).add(0.5);

    const distFromFoot = rRing.sub(MUG.footRadius - 0.0005).abs();
    const dampRing = smoothstep(0.0024, 0.00035, distFromFoot)
      .mul(smoothstep(0.28, 0.70, nBreak))
      .mul(mix(0.45, 1.0, nMicro));

    // Very subtle damp halo hugging the mug's current base
    const rCurr = length(pXZ);
    const baseHalo = smoothstep(MUG.footRadius + 0.007, MUG.footRadius + 0.001, rCurr)
      .mul(smoothstep(MUG.footRadius - 0.001, MUG.footRadius + 0.002, rCurr))
      .mul(smoothstep(0.36, 0.76, nBreak))
      .mul(0.65);

    const wetness = clamp(dampRing.add(baseHalo), 0.0, 1.0).mul(sillClip);

    mat.colorNode = vec3(0.11, 0.085, 0.07);
    mat.opacityNode = wetness.mul(0.34);

    const ringMesh = new THREE.Mesh(geo, mat);
    ringMesh.position.y = 0.00052;
    ringMesh.renderOrder = 2;
    group.add(ringMesh);
  }

  return group;
}
