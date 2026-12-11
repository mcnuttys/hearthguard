import * as THREE from 'three';
import { BLOCKS, Block } from '@hearthguard/shared';

/**
 * Terrain material: Lambert lighting plus a small shader layer that makes voxels look hand-made rather than
 * flat-shaded cubes:
 *  - convex edges (flagged per face by the mesher) are bevelled by bending the normal and catching a little light,
 *    so block silhouettes read as softly rounded while flat ground stays seamless;
 *  - a faint 8x8 "painted" grain per face;
 *  - grass sides get a ragged turf lip hanging over the soil with a soft shadow beneath it;
 *  - baked ambient occlusion from the mesher.
 */
export function createTerrainMaterial(): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const grassSide = new THREE.Color().setHex(BLOCKS[Block.GRASS]!.side);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGrassSide = { value: grassSide };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec3 fx;
varying vec3 vFx;
varying vec3 vWPos;
varying vec3 vONormal;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vFx = fx;
vWPos = (modelMatrix * vec4(position, 1.0)).xyz;
vONormal = normal;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 uGrassSide;
varying vec3 vFx;
varying vec3 vWPos;
varying vec3 vONormal;
float hgBit(float m, float k) { return mod(floor(m / k + 0.01), 2.0); }
float hgHash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }`)
      .replace('#include <color_fragment>', `
vec3 col = vColor;
float mask = vFx.x;
float b1 = hgBit(mask, 1.0), b2 = hgBit(mask, 2.0), b4 = hgBit(mask, 4.0), b8 = hgBit(mask, 8.0);
float grassSide = hgBit(mask, 16.0), flatF = hgBit(mask, 32.0), plank = hgBit(mask, 64.0), brick = hgBit(mask, 128.0), bark = hgBit(mask, 256.0), strata = hgBit(mask, 512.0);
vec3 an = abs(vONormal);
vec3 cell = floor(vWPos - vONormal * 0.5);
vec3 lp = clamp(vWPos - cell, 0.0, 1.0);
float c1, c2; vec3 e1, e2;
if (an.x > 0.5) { c1 = lp.y; c2 = lp.z; e1 = vec3(0., 1., 0.); e2 = vec3(0., 0., 1.); }
else if (an.y > 0.5) { c1 = lp.z; c2 = lp.x; e1 = vec3(0., 0., 1.); e2 = vec3(1., 0., 0.); }
else { c1 = lp.x; c2 = lp.y; e1 = vec3(1., 0., 0.); e2 = vec3(0., 1., 0.); }
const float BW = 0.13;
float r1m = b1 * (1.0 - smoothstep(0.0, BW, c1));
float r1p = b2 * (1.0 - smoothstep(0.0, BW, 1.0 - c1));
float r2m = b4 * (1.0 - smoothstep(0.0, BW, c2));
float r2p = b8 * (1.0 - smoothstep(0.0, BW, 1.0 - c2));
vec3 hgBend = (e1 * (r1p - r1m) + e2 * (r2p - r2m)) * (1.0 - flatF);
float rim = max(max(r1m, r1p), max(r2m, r2p)) * (1.0 - flatF);
if (grassSide > 0.5) {
  float h = an.x > 0.5 ? vWPos.z : vWPos.x;
  float px = floor(h * 8.0);
  float thr = 0.8 - hgHash13(vec3(px, cell.y, an.x > 0.5 ? cell.x : cell.z)) * 0.26;
  float g = step(thr, lp.y);
  col = mix(col, uGrassSide * vFx.z, g);
  col *= 1.0 - 0.3 * (1.0 - g) * (1.0 - smoothstep(0.0, 0.1, thr - lp.y));
}
// Material patterns: boards on planks, coursed stones on masonry, bark and rings on logs.
float seam = 1.0;
if (plank > 0.5) {
  float row = an.y > 0.5 ? lp.x : lp.y;
  float across = an.y > 0.5 ? lp.z : (an.x > 0.5 ? lp.z : lp.x);
  float r = floor(row * 4.0);
  float d = abs(fract(row * 4.0 + 0.5) - 0.5) / 4.0;
  float joint = fract(hgHash13(vec3(r, cell.y, cell.x + cell.z)) + 0.35);
  float dj = abs(across - joint);
  seam = min(smoothstep(0.0, 0.022, d), mix(1.0, smoothstep(0.0, 0.02, dj), step(0.5, hgHash13(cell + r))));
  col *= 0.95 + 0.1 * hgHash13(vec3(r, cell.xz));
}
if (brick > 0.5) {
  float a = an.y > 0.5 ? lp.x : lp.y;
  float b = an.y > 0.5 ? lp.z : (an.x > 0.5 ? lp.z : lp.x);
  float r = floor(a * 2.0);
  float bb = b + mod(r + cell.y, 2.0) * 0.5;
  float da = abs(fract(a * 2.0 + 0.5) - 0.5) / 2.0;
  float db = abs(fract(bb * 2.0 + 0.5) - 0.5) / 2.0;
  seam = smoothstep(0.0, 0.035, min(da, db));
  col *= 0.9 + 0.2 * hgHash13(vec3(r, floor(bb * 2.0), cell.x * 3.0 + cell.z + cell.y * 7.0));
}
if (bark > 0.5) {
  if (an.y > 0.5) {
    float d = length(lp.xz - 0.5);
    col *= mix(0.86, 1.0, smoothstep(0.35, 0.5, abs(fract(d * 6.0) - 0.5) * 2.0)) * mix(0.72, 1.0, smoothstep(0.42, 0.38, d));
  } else {
    float h = an.x > 0.5 ? lp.z : lp.x;
    col *= 0.82 + 0.22 * hgHash13(vec3(floor(h * 6.0), floor(lp.y * 2.0 + hgHash13(vec3(floor(h * 6.0), cell.xz)) ), cell.x + cell.z));
  }
}
// Cliff strata: soft horizontal bands that wander a little along the face, plus the odd embedded pebble.
if (strata > 0.5 && an.y < 0.5) {
  float hz = an.x > 0.5 ? vWPos.z : vWPos.x;
  float yy = vWPos.y + 0.18 * sin(hz * 0.7) + 0.1 * sin(hz * 1.9 + cell.y);
  float band = fract(yy * 0.5);
  col *= mix(0.86, 1.06, smoothstep(0.35, 0.65, band));
  vec3 pc = floor(vec3(hz * 4.0, vWPos.y * 4.0, cell.x + cell.z));
  col *= mix(1.0, 1.22, step(0.93, hgHash13(pc)));
}
col *= mix(0.62, 1.0, seam);
vec3 q = floor(lp * 7.999) * (1.0 - an) + cell * 8.0;
col *= mix(1.0, 0.94 + 0.12 * hgHash13(q), 1.0 - flatF);
col *= vFx.y;
col *= 1.0 + rim * 0.12;
diffuseColor.rgb *= col;`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
normal = normalize(normal + (viewMatrix * vec4(hgBend * 0.85, 0.0)).xyz);`);
  };
  mat.customProgramCacheKey = () => 'hg-terrain-v1';
  return mat;
}
