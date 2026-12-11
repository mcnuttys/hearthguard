import * as THREE from 'three';

/**
 * Tiny MagicaVoxel-style model builder: set coloured cells on an integer grid, then mesh it with face culling into
 * one flat-coloured BufferGeometry (each cube face a single solid colour, crisp edges, no textures).
 */
export class VoxelGrid {
  private readonly cells = new Map<string, number>();

  private static key(x: number, y: number, z: number): string {
    return `${x},${y},${z}`;
  }

  set(x: number, y: number, z: number, color: number | null): this {
    if (color === null) this.cells.delete(VoxelGrid.key(x, y, z));
    else this.cells.set(VoxelGrid.key(x, y, z), color);
    return this;
  }

  get(x: number, y: number, z: number): number | undefined {
    return this.cells.get(VoxelGrid.key(x, y, z));
  }

  /** Fill [x0,x1) x [y0,y1) x [z0,z1). `color` may be a function of the cell for hand-placed shading. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number | null | ((x: number, y: number, z: number) => number | null)): this {
    for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) for (let z = z0; z < z1; z++)
      this.set(x, y, z, typeof color === 'function' ? color(x, y, z) : color);
    return this;
  }

  /** Remove the cells along the vertical edges of a box (a voxel "rounded" corner). */
  trimVerticalEdges(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): this {
    for (let y = y0; y < y1; y++) for (const x of [x0, x1 - 1]) for (const z of [z0, z1 - 1]) this.set(x, y, z, null);
    return this;
  }

  /** Remove the cells along the top horizontal edges of a box. */
  trimTopEdges(x0: number, y: number, z0: number, x1: number, z1: number): this {
    for (let x = x0; x < x1; x++) { this.set(x, y, z0, null); this.set(x, y, z1 - 1, null); }
    for (let z = z0; z < z1; z++) { this.set(x0, y, z, null); this.set(x1 - 1, y, z, null); }
    return this;
  }

  /** Face-culled mesh. Grid cell (ox, oy, oz)'s min corner sits at the local origin; `unit` is the voxel size. */
  geometry(unit: number, ox = 0, oy = 0, oz = 0): THREE.BufferGeometry {
    const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
    const c = new THREE.Color();
    for (const [k, hex] of this.cells) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      c.setHex(hex); // linear (ColorManagement converts from sRGB)
      for (const f of FACES) {
        if (this.cells.has(VoxelGrid.key(x + f.n[0], y + f.n[1], z + f.n[2]))) continue;
        const base = pos.length / 3;
        for (const v of f.v) {
          pos.push((x + v[0] - ox) * unit, (y + v[1] - oy) * unit, (z + v[2] - oz) * unit);
          nor.push(f.n[0], f.n[1], f.n[2]);
          col.push(c.r, c.g, c.b);
        }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }
}

/** Unit-cube faces, counter-clockwise seen from outside. */
const FACES: Array<{ n: [number, number, number]; v: Array<[number, number, number]> }> = [
  { n: [1, 0, 0], v: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  { n: [-1, 0, 0], v: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]] },
  { n: [0, 1, 0], v: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
  { n: [0, -1, 0], v: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { n: [0, 0, 1], v: [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]] },
  { n: [0, 0, -1], v: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },
];

/** Deterministic 0..1 hash for hand-placed shading variation. */
export const vhash = (x: number, y: number, z: number, s = 0): number => {
  let h = Math.imul(x + 1013 * s, 374761393) ^ Math.imul(y + 7, 668265263) ^ Math.imul(z + 3, 1440662683);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** Multiply an sRGB hex colour by k (for baked voxel shading). */
export const shade = (hex: number, k: number): number => {
  const r = Math.min(255, Math.round(((hex >> 16) & 255) * k)), g = Math.min(255, Math.round(((hex >> 8) & 255) * k)), b = Math.min(255, Math.round((hex & 255) * k));
  return (r << 16) | (g << 8) | b;
};
