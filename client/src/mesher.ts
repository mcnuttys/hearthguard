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

const AO_LEVELS = [0.42, 0.62, 0.8, 1.0];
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

/** Per-face flags packed into the `fx.x` attribute and decoded by the terrain shader. */
export const FX_GRASS_SIDE = 16;
/** Faces drawn flat (decorations, gate bars): no bevel, no grain. */
export const FX_FLAT = 32;

class Buffers {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  /** (edge/flag mask, ambient occlusion, per-voxel tint) per vertex. */
  fx: number[] = [];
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

/** Smooth 2D value noise in [0,1) for broad colour patches (meadows, autumn groves). */
function patch(seed: number, x: number, z: number, scale: number): number {
  const fx = x / scale, fz = z / scale;
  const x0 = Math.floor(fx), z0 = Math.floor(fz);
  let tx = fx - x0, tz = fz - z0;
  tx = tx * tx * (3 - 2 * tx); tz = tz * tz * (3 - 2 * tz);
  const a = hash2(seed, x0, z0), b = hash2(seed, x0 + 1, z0), c = hash2(seed, x0, z0 + 1), d = hash2(seed, x0 + 1, z0 + 1);
  return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
}

const mix3 = (a: number[], b: number[], t: number): number[] => [a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t, a[2]! + (b[2]! - a[2]!) * t];
const GRASS_DRY = linear(0xa2b44c);
const GRASS_LUSH = linear(0x3f8a34);
const LEAF_GOLD = linear(0xe0a23a);
const LEAF_RUST = linear(0xc8642e);
const LEAF_LIGHT = linear(0x7fb84a);
const TUFT = linear(0x9cc858);
const TUFT_DRY = linear(0xd6d070);
const FLOWERS = [0xfff4e0, 0xffd34d, 0xf49ac1, 0xb9a2ff, 0xff7a5c].map(linear);
const STEM = linear(0x4f8a34);
const PEBBLE = linear(0x9c968c);

/**
 * Per-voxel base colour: block palette with broad, low-frequency hue patches (lush and dry meadow, autumn groves,
 * mottled stone) so large areas read as painted rather than flat.
 */
function voxelTint(id: number, rgb: number[], wx: number, wy: number, wz: number): number[] {
  if (id === Block.GRASS) {
    const p = patch(11, wx, wz, 9) * 0.7 + patch(12, wx, wz, 3.5) * 0.3;
    return p > 0.5 ? mix3(rgb, GRASS_DRY, (p - 0.5) * 0.9) : mix3(rgb, GRASS_LUSH, (0.5 - p) * 1.1);
  }
  if (id === Block.LEAVES) {
    // Whole trees share a tint: most are green, a few blaze gold or rust.
    const g = hash2(77, Math.floor(wx / 5), Math.floor(wz / 5));
    const base = g > 0.88 ? LEAF_RUST : g > 0.74 ? LEAF_GOLD : g > 0.5 ? mix3(rgb, LEAF_LIGHT, 0.6) : rgb;
    return mix3(base, LEAF_LIGHT, hash2(78, wx * 3 + wy, wz) * 0.25);
  }
  if (id === Block.STONE || id === Block.COBBLE) return mix3(rgb, [rgb[0]! * 0.8, rgb[1]! * 0.85, rgb[2]! * 0.95], patch(13, wx + wy, wz - wy, 4));
  return rgb;
}

/**
 * Face-culled mesher with per-vertex ambient occlusion, painted colour variation, convex-edge flags for the bevel
 * shader, and small grass tufts / wildflowers on open meadow. Input: 18^3 padded voxel array (chunk + 1-voxel border)
 * and the chunk's world origin. Output: opaque, water and glow geometries in chunk-local space.
 */
export function buildChunkMesh(padded: Uint8Array, ox = 0, oy = 0, oz = 0): { opaque: THREE.BufferGeometry | null; water: THREE.BufferGeometry | null; glow: THREE.BufferGeometry | null } {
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
        const wx = ox + x, wy = oy + y, wz = oz + z;
        if (id === Block.LEAVES) {
          emitLeaves(padded, lit, x, y, z, wx, wy, wz, voxelTint(id, pal.top, wx, wy, wz));
          continue;
        }
        // Mana veins are drawn unlit so they glow in tunnels and at night.
        const solid = BLOCKS[id]?.glow ? glow : lit;
        const jitter = 0.92 + hash2(id * 31, wx * 73 + wy * 19, wz * 37 + wy * 11) * 0.14;
        const top = voxelTint(id, pal.top, wx, wy, wz);
        const side = id === Block.GRASS ? pal.sideLow : voxelTint(id, pal.side, wx, wy, wz);
        const sideLow = id === Block.GRASS ? pal.sideLow : voxelTint(id, pal.sideLow, wx, wy, wz);
        for (const f of FACES) {
          const nb = padded[pidx(x + f.n[0], y + f.n[1], z + f.n[2])]!;
          if (nb === UNKNOWN || isOpaque(nb)) continue;
          const base = solid.pos.length / 3;
          // Convex edges: the in-plane neighbour is open, so this face rounds over onto the next one.
          const ax = f.n[0] !== 0 ? 0 : f.n[1] !== 0 ? 1 : 2;
          const a1 = (ax + 1) % 3, a2 = (ax + 2) % 3;
          let mask = 0;
          const open = (axis: number, s: number) => {
            const d = [0, 0, 0]; d[axis] = s;
            const v = padded[pidx(x + d[0]!, y + d[1]!, z + d[2]!)]!;
            return v !== UNKNOWN && !isOpaque(v);
          };
          if (open(a1, -1)) mask |= 1;
          if (open(a1, 1)) mask |= 2;
          if (open(a2, -1)) mask |= 4;
          if (open(a2, 1)) mask |= 8;
          // Grass sides get a ragged turf lip over soil (drawn by the shader).
          if (id === Block.GRASS && f.kind === 'side' && !isOpaque(padded[pidx(x, y + 1, z)]!)) mask |= FX_GRASS_SIDE;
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
          }
          const grassLip = (mask & FX_GRASS_SIDE) !== 0;
          if (grassLip) {
            // Grass side: a crisp band of turf over soil, as two flat-coloured quads (no texture).
            const LIP = 0.75;
            for (const [y0, y1, rgb] of [[0, LIP, sideLow], [LIP, 1, GRASS_SIDE]] as const) {
              const b0 = solid.pos.length / 3;
              f.corners.forEach((c, ci) => {
                const cy = c[1] === 1 ? y1 : y0;
                const k = (cy === 0 || cy === 1 ? AO_LEVELS[ao[ci]!]! : 1) * jitter;
                solid.pos.push(x + c[0], y + cy, z + c[2]);
                solid.nor.push(f.n[0], f.n[1], f.n[2]);
                solid.col.push(rgb[0]! * k, rgb[1]! * k, rgb[2]! * k);
              });
              solid.idx.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3);
            }
            emitTurfDrips(solid, x, y, z, f.n, wx, wy, wz);
            continue;
          }
          f.corners.forEach((c, ci) => {
            const rgb = f.kind === 'top' ? top : f.kind === 'bottom' ? pal.bottom : c[1] === 1 ? side : sideLow;
            const k = AO_LEVELS[ao[ci]!]! * jitter;
            solid.pos.push(x + c[0], y + c[1], z + c[2]);
            solid.nor.push(f.n[0], f.n[1], f.n[2]);
            solid.col.push(rgb[0]! * k, rgb[1]! * k, rgb[2]! * k);
          });
          // Flip the quad diagonal to avoid anisotropic AO artefacts.
          if (ao[0]! + ao[2]! < ao[1]! + ao[3]!) solid.idx.push(base + 1, base + 2, base + 3, base + 1, base + 3, base);
          else solid.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
        if (id === Block.GRASS && padded[pidx(x, y + 1, z)] === Block.AIR) emitMeadowDecor(lit, x, y + 1, z, wx, wy, wz, top);
      }
    }
  }
  return { opaque: lit.toGeometry(), water: water.toGeometry(), glow: glow.toGeometry() };
}

/**
 * Leaves are sculpted from 2x2x2 smaller cubes instead of one big block: exposed corners are sometimes nibbled away
 * and outer lobes puff out a little, so canopies read as lumpy, hand-shaped foliage with a finer voxel grain.
 * Lower lobes are shaded darker and upper ones sun-kissed, like a painted tree.
 */
function emitLeaves(padded: Uint8Array, out: Buffers, x: number, y: number, z: number, wx: number, wy: number, wz: number, rgb: number[]): void {
  const open = (dx: number, dy: number, dz: number) => {
    const v = padded[pidx(x + dx, y + dy, z + dz)]!;
    return v !== UNKNOWN && !isOpaque(v);
  };
  const skip = new Set<number>();
  for (let i = 0; i < 8; i++) {
    const sx = i & 1, sy = (i >> 1) & 1, sz = (i >> 2) & 1;
    // Nibble only true outer corners (open on all three sides), never more than two per voxel.
    if (skip.size < 2 && open(sx ? 1 : -1, 0, 0) && open(0, sy ? 1 : -1, 0) && open(0, 0, sz ? 1 : -1) && hash2(201 + i, wx * 5 + wy, wz * 3 - wy) < 0.4) skip.add(i);
  }
  for (let i = 0; i < 8; i++) {
    if (skip.has(i)) continue;
    const sx = i & 1, sy = (i >> 1) & 1, sz = (i >> 2) & 1;
    const h = hash2(211 + i, wx * 7 + wy * 3, wz * 11 + wy);
    const puff = 0.06 * h;
    const a: [number, number, number] = [sx * 0.5, sy * 0.5, sz * 0.5];
    const b: [number, number, number] = [a[0] + 0.5, a[1] + 0.5, a[2] + 0.5];
    // Push outer faces out slightly so lobes overlap into a lumpy silhouette.
    if (sx && open(1, 0, 0)) b[0] += puff; if (!sx && open(-1, 0, 0)) a[0] -= puff;
    if (sy && open(0, 1, 0)) b[1] += puff * 0.6; if (!sy && open(0, -1, 0)) a[1] -= puff * 0.4;
    if (sz && open(0, 0, 1)) b[2] += puff; if (!sz && open(0, 0, -1)) a[2] -= puff;
    const k = (sy ? 1.06 : 0.84) * (0.9 + h * 0.2);
    const col = [rgb[0]! * k, rgb[1]! * k, rgb[2]! * k];
    for (const f of FACES) {
      const d = f.n[0] + f.n[1] + f.n[2];
      const ax = f.n[0] !== 0 ? 0 : f.n[1] !== 0 ? 1 : 2;
      const sub = [sx, sy, sz][ax]!;
      const outward = (d > 0 && sub === 1) || (d < 0 && sub === 0);
      if (outward) {
        if (!open(f.n[0], f.n[1], f.n[2])) continue;
      } else {
        // Internal face: only visible where the neighbouring lobe was nibbled away.
        const j = i ^ (1 << ax);
        if (!skip.has(j)) continue;
      }
      const base = out.pos.length / 3;
      const shade = f.kind === 'top' ? 1 : f.kind === 'bottom' ? 0.6 : 0.88;
      for (const c of f.corners) {
        out.pos.push(x + (c[0] ? b[0] : a[0]), y + (c[1] ? b[1] : a[1]), z + (c[2] ? b[2] : a[2]));
        out.nor.push(f.n[0], f.n[1], f.n[2]);
        out.col.push(col[0]! * shade, col[1]! * shade, col[2]! * shade);
        out.fx.push(FX_FLAT, 1, 1);
      }
      out.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
}

const GRASS_SIDE = linear(BLOCKS[Block.GRASS]!.side);

/** One or two little voxel tufts of turf hanging just below the grass band on a cliff edge (real geometry). */
function emitTurfDrips(out: Buffers, x: number, y: number, z: number, n: [number, number, number], wx: number, wy: number, wz: number): void {
  const count = Math.floor(hash2(301, wx * 3 + n[0], wz * 5 + n[2] + wy) * 3);
  for (let i = 0; i < count; i++) {
    const t = Math.floor(hash2(302 + i, wx + n[2] * 7, wz + n[0] * 7) * 7) / 8;
    const h = 0.125 * (1 + Math.floor(hash2(310 + i, wx, wz + wy) * 2));
    const a: [number, number, number] = [0, 0.75 - h, 0], b: [number, number, number] = [1, 0.75, 1];
    const along = n[0] !== 0 ? 2 : 0, across = n[0] !== 0 ? 0 : 2;
    a[along] = t; b[along] = t + 0.125;
    if (n[across]! > 0) { a[across] = 1; b[across] = 1.03; } else { a[across] = -0.03; b[across] = 0; }
    emitBox(out, x, y, z, a, b, GRASS_SIDE, 1);
  }
}

/** Purely cosmetic grass tufts, wildflowers and pebbles on open grass (no collision; gone when the cell is built on). */
function emitMeadowDecor(out: Buffers, x: number, y: number, z: number, wx: number, wy: number, wz: number, grass: number[]): void {
  const r = hash2(91, wx * 7 + wy, wz * 13 - wy);
  const meadow = patch(14, wx, wz, 6);
  if (r < 0.06 + meadow * 0.1) {
    // A tuft of three to five blades.
    const n = 3 + Math.floor(hash2(92, wx, wz) * 3);
    const col = mix3(mix3(grass, TUFT, 0.6), TUFT_DRY, patch(11, wx, wz, 9) > 0.55 ? 0.5 : 0);
    const cx = 0.25 + hash2(93, wx, wz) * 0.5, cz = 0.25 + hash2(94, wx, wz) * 0.5;
    for (let i = 0; i < n; i++) {
      const bx = cx + (hash2(95 + i, wx, wz) - 0.5) * 0.3, bz = cz + (hash2(99 + i, wx, wz) - 0.5) * 0.3;
      const h = 0.1 + hash2(103 + i, wx, wz) * 0.16;
      emitBox(out, x, y, z, [bx - 0.045, 0, bz - 0.03], [bx + 0.045, h, bz + 0.03], col, 1.45);
    }
  } else if (r < 0.085 + meadow * 0.08) {
    const petal = FLOWERS[Math.floor(hash2(96, wx, wz) * FLOWERS.length)]!;
    const cx = 0.3 + hash2(97, wx, wz) * 0.4, cz = 0.3 + hash2(98, wx, wz) * 0.4;
    emitBox(out, x, y, z, [cx - 0.025, 0, cz - 0.025], [cx + 0.025, 0.2, cz + 0.025], STEM, 1);
    emitBox(out, x, y, z, [cx - 0.07, 0.2, cz - 0.07], [cx + 0.07, 0.28, cz + 0.07], petal, 1.1);
  } else if (r > 0.985) {
    const cx = 0.3 + hash2(97, wx, wz) * 0.4, cz = 0.3 + hash2(98, wx, wz) * 0.4;
    emitBox(out, x, y, z, [cx - 0.1, 0, cz - 0.08], [cx + 0.1, 0.08, cz + 0.08], PEBBLE, 1);
  }
}

/** Axis-aligned box (in-cell coordinates) with plain per-face shading; used for gate bars. */
function emitBox(out: Buffers, x: number, y: number, z: number, a: [number, number, number], b: [number, number, number], rgb: number[], bright = 1): void {
  for (const f of FACES) {
    if (f.kind === 'bottom' && a[1] === 0) continue;
    const base = out.pos.length / 3;
    const shade = (f.kind === 'top' ? 1 : f.kind === 'bottom' ? 0.55 : f.n[0] !== 0 ? 0.85 : 0.75) * bright;
    for (const c of f.corners) {
      out.pos.push(x + (c[0] ? b[0] : a[0]), y + (c[1] ? b[1] : a[1]), z + (c[2] ? b[2] : a[2]));
      out.nor.push(f.n[0], f.n[1], f.n[2]);
      out.col.push(rgb[0]! * shade, rgb[1]! * shade, rgb[2]! * shade);
      out.fx.push(FX_FLAT, 1, 1);
    }
    out.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

/**
 * Town Gate voxels: a portcullis of vertical bars. Locked gates fill the cell; open ones are hauled up
 * so only a short crossbar band shows and units can walk underneath.
 */
function emitGate(padded: Uint8Array, out: Buffers, x: number, y: number, z: number, open: boolean): void {
  const wood = PALETTE.get(Block.GATE_OPEN)!.side as number[];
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
