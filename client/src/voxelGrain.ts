import * as THREE from 'three';

/**
 * Makes a smooth mesh read as hand-placed voxels: the surface is split into small cubic cells (in the mesh's own
 * space) and each cell gets a slightly different shade, with a faint darker seam between cells. Cheap, no textures.
 */
export function addVoxelGrain<T extends THREE.Material>(mat: T, cell = 0.0625, amount = 0.1): T {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGrainPos;\nvarying vec3 vGrainNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGrainPos = position;\nvGrainNormal = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vGrainPos;
varying vec3 vGrainNormal;
float vgHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 an = abs(normalize(vGrainNormal));
  vec3 g = vGrainPos / ${cell.toFixed(4)};
  vec3 c = floor(g + vGrainNormal * 0.01);
  float h = vgHash(c + 17.0);
  vec3 f = abs(fract(g) - 0.5) * 2.0;
  float edge = max(f.x * (1.0 - an.x), max(f.y * (1.0 - an.y), f.z * (1.0 - an.z)));
  diffuseColor.rgb *= (1.0 - ${amount.toFixed(3)} * 0.5 + ${amount.toFixed(3)} * h) * mix(1.0, 0.9, smoothstep(0.82, 0.98, edge));
}`);
  };
  mat.customProgramCacheKey = () => `voxel-grain-${cell}-${amount}`;
  return mat;
}
