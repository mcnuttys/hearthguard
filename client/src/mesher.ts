import * as THREE from 'three';
import { BLOCKS, Block, CHUNK_SIZE, hash2, isGate, isOpaque } from '@hearthguard/shared';

/** Marker for voxels in chunks that are not loaded yet: hides faces, casts no ambient occlusion. */
export const UNKNOWN = 255;

const P = 18; // padded size
const pidx = (x: number, y: number, z: number) => x + 1 + (z + 1) * P + (y + 1) * P * P;

interface FaceDef {
  n: [number, number, number];
  corners: Array<[number, number, number]>; // unit-cube corner offsets, CCW from outside
  u: [number, number, number];
  v: [number, number, number];
  kind: 'top' | 'side' | 'bottom';
}

/** Build the six face definitions with winding verified against the normal. */
const FACES: FaceDef[] = (() => {
  const defs: FaceDef[] = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const s of [1, -1]) {
      const n: [number, number, number] = [0, 0, 0];
      n[axis] = s;
      let u: [number, number, number] = [0, 0, 0];
      let v: [number, number, number] = [0, 0, 0];
      u[(axis + 1) % 3] = 1;
      v[(axis + 2) % 3] = 1;
      // cross(u, v) must point along n so (0,0),(1,0),(1,1),(0,1) winds CCW seen from outside.
      const cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      if (cr[axis]! * s < 0) [u, v] = [v, u];
      const base = s > 0 ? 1 : 0;
      const corners = ([[0, 0], [1, 0], [1, 1], [0, 1]] as const).map(([a, b]) => {
        const c: [number, number, number] = [0, 0, 0];
        c[axis] = base;
        for (let k = 0; k < 3; k++) c[k]! += u[k]! * a + v[k]! * b;
        return c;
      });
      defs.push({ n, corners, u, v, kind: axis === 1 ? (s > 0 ? 'top' : 'bottom') : 'side' });
    }
  }
  return defs;
})();

const AO_LEVELS = [0.45, 0.65, 0.82, 1.0];
const WATER_TOP = 0.86;

/** Linear-space RGB for each block face (sRGB hex converted once). */
const linear = (hex: number): [number, number, number] => {
  const c = new THREE.Color().setHex(hex);
  return [c.r, c.g, c.b];
};
const PALETTE = new Map<number, { top: number[]; side: number[]; bottom: number[]; sideLow: number[] }>();
for (const [id, b] of Object.entries(BLOCKS)) {
  PALETTE.set(Number(id), { top: linear(b.top), side: linear(b.side), bottom: linear(b.bottom), sideLow: linear(b.sideLow ?? b.side) });
}

const occludes = (id: number) => id !== UNKNOWN && isOpaque(id);

class Buffers {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  toGeometry(): THREE.BufferGeometry | null {
    if (this.idx.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    return g;
  }
}

/**
 * Face-culled mesher with per-vertex ambient occlusion and a subtle per-voxel colour jitter.
 * Input: 18^3 padded voxel array (chunk + 1-voxel border). Output: opaque and water geometries in chunk-local space.
 */
export function buildChunkMesh(padded: Uint8Array): { opaque: THREE.BufferGeometry | null; water: THREE.BufferGeometry | null; glow: THREE.BufferGeometry | null } {
  const lit = new Buffers();
  const water = new Buffers();
  const glow = new Buffers();
  const S = CHUNK_SIZE;
  for (let y = 0; y < S; y++) {
    for (let z = 0; z < S; z++) {
      for (let x = 0; x < S; x++) {
        const id = padded[pidx(x, y, z)]!;
        if (id === Block.AIR) continue;
        if (id === Block.WATER) {
          emitWater(padded, water, x, y, z);
          continue;
        }
        if (id === Block.GATE_OPEN) {
          emitGate(padded, lit, x, y, z, true);
          continue;
        }
        if (id === Block.GATE_CLOSED) {
          emitGate(padded, lit, x, y, z, false);
          continue;
        }
        const pal = PALETTE.get(id)!;
        // Mana veins are drawn unlit so they glow in tunnels and at night.
        const solid = BLOCKS[id]?.glow ? glow : lit;
        const jitter = 0.93 + hash2(id * 31, x * 73 + y * 19, z * 37 + y * 11) * 0.12;
        for (const f of FACES) {
          const nb = padded[pidx(x + f.n[0], y + f.n[1], z + f.n[2])]!;
          if (nb === UNKNOWN || isOpaque(nb)) continue;
          const base = solid.pos.length / 3;
          const ao: number[] = [];
          for (const c of f.corners) {
            // AO: sample the three voxels touching this corner in the layer in front of the face.
            const lx = x + f.n[0], ly = y + f.n[1], lz = z + f.n[2];
            const cu = (c[0] * f.u[0] + c[1] * f.u[1] + c[2] * f.u[2]) * 2 - 1;
            const cv = (c[0] * f.v[0] + c[1] * f.v[1] + c[2] * f.v[2]) * 2 - 1;
            const s1 = occludes(padded[pidx(lx + f.u[0] * cu, ly + f.u[1] * cu, lz + f.u[2] * cu)]!) ? 1 : 0;
            const s2 = occludes(padded[pidx(lx + f.v[0] * cv, ly + f.v[1] * cv, lz + f.v[2] * cv)]!) ? 1 : 0;
            const cc = occludes(padded[pidx(lx + f.u[0] * cu + f.v[0] * cv, ly + f.u[1] * cu + f.v[1] * cv, lz + f.u[2] * cu + f.v[2] * cv)]!) ? 1 : 0;
            const level = s1 && s2 ? 0 : 3 - (s1 + s2 + cc);
            ao.push(level);
            const rgb = f.kind === 'top' ? pal.top : f.kind === 'bottom' ? pal.bottom : c[1] === 1 ? pal.side : pal.sideLow;
            const k = AO_LEVELS[level]! * jitter;
            solid.pos.push(x + c[0], y + c[1], z + c[2]);
            solid.nor.push(f.n[0], f.n[1], f.n[2]);
            solid.col.push(rgb[0]! * k, rgb[1]! * k, rgb[2]! * k);
          }
          // Flip the quad diagonal to avoid anisotropic AO artefacts.
          if (ao[0]! + ao[2]! < ao[1]! + ao[3]!) solid.idx.push(base + 1, base + 2, base + 3, base + 1, base + 3, base);
          else solid.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      }
    }
  }
  return { opaque: lit.toGeometry(), water: water.toGeometry(), glow: glow.toGeometry() };
}

/** Axis-aligned box (in-cell coordinates) with plain per-face shading; used for gate bars. */
function emitBox(out: Buffers, x: number, y: number, z: number, a: [number, number, number], b: [number, number, number], rgb: number[]): void {
  for (const f of FACES) {
    const base = out.pos.length / 3;
    const shade = f.kind === 'top' ? 1 : f.kind === 'bottom' ? 0.55 : f.n[0] !== 0 ? 0.8 : 0.7;
    for (const c of f.corners) {
      out.pos.push(x + (c[0] ? b[0] : a[0]), y + (c[1] ? b[1] : a[1]), z + (c[2] ? b[2] : a[2]));
      out.nor.push(f.n[0], f.n[1], f.n[2]);
      out.col.push(rgb[0]! * shade, rgb[1]! * shade, rgb[2]! * shade);
    }
    out.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

/**
 * Town Gate voxels: a portcullis of vertical bars. Locked gates fill the cell; open ones are hauled up
 * so only a short crossbar band shows and units can walk underneath.
 */
function emitGate(padded: Uint8Array, out: Buffers, x: number, y: number, z: number, open: boolean): void {
  const wood = PALETTE.get(Block.GATE_OPEN)!.side;
  const iron = [0.12, 0.12, 0.13];
  // Bars run across whichever horizontal axis the wall continues along.
  const alongX = isGate(padded[pidx(x + 1, y, z)]!) || isGate(padded[pidx(x - 1, y, z)]!)
    || (isOpaque(padded[pidx(x + 1, y, z)]!) && isOpaque(padded[pidx(x - 1, y, z)]!));
  const y0 = open ? 0.78 : 0, y1 = 1;
  for (let i = 0; i < 4; i++) {
    const t = 0.06 + i * 0.25;
    if (alongX) emitBox(out, x, y, z, [t, y0, 0.42], [t + 0.12, y1, 0.58], wood);
    else emitBox(out, x, y, z, [0.42, y0, t], [0.58, y1, t + 0.12], wood);
  }
  // Iron crossbars.
  for (const cy of open ? [0.86] : [0.2, 0.62]) {
    if (alongX) emitBox(out, x, y, z, [0, cy, 0.4], [1, cy + 0.1, 0.6], iron);
    else emitBox(out, x, y, z, [0.4, cy, 0], [0.6, cy + 0.1, 1], iron);
  }
}

function emitWater(padded: Uint8Array, out: Buffers, x: number, y: number, z: number): void {
  const pal = PALETTE.get(Block.WATER)!;
  const above = padded[pidx(x, y + 1, z)]!;
  const surface = above !== Block.WATER && !isOpaque(above);
  for (const f of FACES) {
    const nb = padded[pidx(x + f.n[0], y + f.n[1], z + f.n[2])]!;
    // Only faces against open air (water-water and water-solid faces are hidden).
    if (nb !== Block.AIR) continue;
    if (f.kind === 'bottom') continue;
    const base = out.pos.length / 3;
    for (const c of f.corners) {
      const cy = c[1] === 1 && surface ? WATER_TOP : c[1];
      out.pos.push(x + c[0], y + cy, z + c[2]);
      out.nor.push(f.n[0], f.n[1], f.n[2]);
      const k = f.kind === 'top' ? 1 : 0.85;
      out.col.push(pal.top[0]! * k, pal.top[1]! * k, pal.top[2]! * k);
    }
    out.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}
