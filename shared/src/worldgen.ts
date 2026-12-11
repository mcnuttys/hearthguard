import { Block } from './blocks';
import { voxelIndex } from './chunk';
import { CHUNK_SIZE, CHUNK_VOLUME, WORLD_HEIGHT } from './constants';
import { fbm2, hash2, valueNoise2, valueNoise3 } from './noise';

/**
 * Deterministic terraced-meadow terrain.
 *
 * A smooth height field is quantised into wide plateau tiers (3-4 voxels tall, chosen per tier from the seed),
 * giving flat buildable ground separated by vertical sandstone cliffs. Inside "ramp zones" (a low-frequency mask)
 * the upper part of each tier is replaced by a 1-voxel staircase so tiers connect with walkable stepped ramps.
 */
export const WATER_LEVEL = 19;

export interface Column {
  /** Y of the topmost solid block. */
  top: number;
  /** Y of the topmost water block, or -1. */
  waterTop: number;
  /** True if the column is a flat plateau (not ramp, not pond, not under water). */
  flat: boolean;
  ramp: boolean;
}

interface Tree {
  x: number;
  z: number;
  base: number; // y of first trunk block
  trunk: number;
  seed: number;
  /** 0 round oak, 1 tiered pine, 2 bush, 3 broad old oak. */
  kind: number;
}

export class TerrainGenerator {
  readonly seed: number;
  /** Tier floor heights (ascending). tiers[i+1] - tiers[i] is 3 or 4. */
  private readonly tiers: number[] = [];
  private readonly columnCache = new Map<string, Column[]>();

  constructor(seed: number) {
    this.seed = seed >>> 0;
    let h = 4;
    for (let i = 0; h < WORLD_HEIGHT; i++) {
      this.tiers.push(h);
      h += hash2(this.seed ^ 0x51a7, i, 7) < 0.5 ? 3 : 4;
    }
  }

  /** Continuous (pre-terrace) height. */
  private rawHeight(x: number, z: number): number {
    const s = this.seed;
    // Domain warp keeps plateau edges organic rather than blobby.
    const wx = x + (valueNoise2(s + 11, x / 48, z / 48) - 0.5) * 36;
    const wz = z + (valueNoise2(s + 23, x / 48, z / 48) - 0.5) * 36;
    const continent = fbm2(s + 101, wx / 220, wz / 220, 2);
    const hills = fbm2(s + 202, wx / 90, wz / 90, 3);
    return 14 + continent * 22 + hills * 16;
  }

  private tierOf(raw: number): number {
    const t = this.tiers;
    let lo = 0;
    let hi = t.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (t[mid]! <= raw) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private isRampZone(x: number, z: number): boolean {
    return valueNoise2(this.seed + 303, x / 14, z / 14) > 0.64;
  }

  /** Column surface info for world column (x, z). Pure function of seed. */
  column(x: number, z: number): Column {
    const raw = this.rawHeight(x, z);
    const ti = this.tierOf(raw);
    const floor = this.tiers[ti]!;
    const next = this.tiers[ti + 1] ?? floor + 4;
    const tierH = next - floor;
    const frac = (raw - floor) / tierH;
    let top = floor;
    let ramp = false;
    if (this.isRampZone(x, z) && frac > 0.35) {
      // Staircase climbing toward the next tier, one voxel per step.
      top = floor + Math.min(tierH - 1, Math.floor(((frac - 0.35) / 0.65) * tierH));
      ramp = top !== floor;
    }
    let waterTop = -1;
    let flat = !ramp;
    // Pond pockets sit in the middle of plateaus, never at a cliff edge.
    if (!ramp && frac > 0.2 && frac < 0.8) {
      const pond = valueNoise2(this.seed + 404, x / 11, z / 11);
      if (pond > 0.8) {
        const depth = pond > 0.88 ? 2 : 1;
        waterTop = top;
        top -= depth;
        flat = false;
      }
    }
    if (top < WATER_LEVEL) {
      waterTop = Math.max(waterTop, WATER_LEVEL);
      flat = false;
    }
    return { top, waterTop, flat, ramp };
  }

  /** Surface height (first non-solid y) — useful for spawning. */
  surfaceY(x: number, z: number): number {
    return this.column(x, z).top + 1;
  }

  /** 18x18 column grid (chunk + 1-column border) so cliff edges can be detected. */
  private chunkColumns(cx: number, cz: number): Column[] {
    const key = `${cx},${cz}`;
    let cols = this.columnCache.get(key);
    if (cols) return cols;
    cols = new Array(18 * 18);
    for (let pz = 0; pz < 18; pz++)
      for (let px = 0; px < 18; px++) cols[px + pz * 18] = this.column(cx * CHUNK_SIZE + px - 1, cz * CHUNK_SIZE + pz - 1);
    if (this.columnCache.size > 512) this.columnCache.clear();
    this.columnCache.set(key, cols);
    return cols;
  }

  /** Tree whose anchor cell is (gx, gz) on the 5x5 jittered tree grid, if any. */
  private treeInCell(gx: number, gz: number): Tree | null {
    const s = this.seed;
    const CELL = 5;
    const forest = valueNoise2(s + 505, gx / 6, gz / 6);
    const r = hash2(s + 606, gx, gz);
    const chance = forest > 0.58 ? 0.8 : 0.04; // clustered groves + rare lone trees
    if (r >= chance) return null;
    const x = gx * CELL + 1 + Math.floor(hash2(s + 707, gx, gz) * 3);
    const z = gz * CELL + 1 + Math.floor(hash2(s + 808, gx, gz) * 3);
    const c = this.column(x, z);
    if (!c.flat) return null;
    // Keep trees off cliff edges: canopy footprint must be on the same plateau.
    for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]] as const) {
      const n = this.column(x + dx, z + dz);
      if (n.top !== c.top || !n.flat) return null;
    }
    const k = hash2(s + 1101, gx, gz);
    const kind = k < 0.4 ? 0 : k < 0.68 ? 1 : k < 0.84 ? 2 : 3;
    const trunk = kind === 2 ? 1 : kind === 1 ? 5 + Math.floor(hash2(s + 909, gx, gz) * 3) : 4 + Math.floor(hash2(s + 909, gx, gz) * 3);
    return { x, z, base: c.top + 1, trunk, seed: hash2(s + 1001, gx, gz) * 1e9, kind };
  }

  generateChunk(cx: number, cy: number, cz: number): Uint8Array {
    const data = new Uint8Array(CHUNK_VOLUME);
    const y0 = cy * CHUNK_SIZE;
    const cols = this.chunkColumns(cx, cz);
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const c = cols[lx + 1 + (lz + 1) * 18]!;
        // Columns on a cliff edge show warm sandstone straight under the grass; inland columns keep rich soil.
        let lowest = c.top;
        for (const o of [-1, 1, -18, 18]) lowest = Math.min(lowest, cols[lx + 1 + (lz + 1) * 18 + o]!.top);
        const soilDepth = c.top - lowest >= 2 ? 0 : 2;
        for (let ly = 0; ly < CHUNK_SIZE; ly++) {
          const y = y0 + ly;
          let b: number = Block.AIR;
          if (y === 0) b = Block.BEDROCK;
          else if (y < c.top - 14) b = Block.STONE;
          else if (y < c.top - soilDepth) b = Block.SANDSTONE;
          else if (y < c.top) b = Block.SOIL;
          else if (y === c.top) b = c.waterTop >= 0 ? (c.top < WATER_LEVEL ? Block.SAND : Block.SOIL) : Block.GRASS;
          else if (y <= c.waterTop) b = Block.WATER;
          if (b === Block.STONE || b === Block.SANDSTONE) b = this.ore(cx * CHUNK_SIZE + lx, y, cz * CHUNK_SIZE + lz, c.top - y, soilDepth === 0, b);
          if (b !== Block.AIR) data[voxelIndex(lx, ly, lz)] = b;
        }
      }
    }
    this.stampTrees(data, cx, cy, cz);
    return data;
  }

  /**
   * Ore veins inside the plateaus: blue Mana-Shard veins (deeper, rarer) and Iron Ore pockets. Cliff columns let
   * veins come right up to the rock face so players can spot them and tunnel in.
   */
  private ore(x: number, y: number, z: number, depth: number, cliff: boolean, rock: number): number {
    if (depth < (cliff ? 1 : 3)) return rock;
    const s = this.seed;
    const mana = valueNoise3(s + 7717, x / 4.5, y / 3.5, z / 4.5);
    if (mana > 0.915 - Math.min(depth, 20) * 0.0015) return Block.MANA_ORE;
    const iron = valueNoise3(s + 4243, x / 3.5, y / 3, z / 3.5);
    if (iron > 0.875) return Block.IRON_ORE;
    return rock;
  }

  private stampTrees(data: Uint8Array, cx: number, cy: number, cz: number): void {
    const CELL = 5;
    const minX = cx * CHUNK_SIZE - 3;
    const minZ = cz * CHUNK_SIZE - 3;
    const maxX = cx * CHUNK_SIZE + CHUNK_SIZE + 3;
    const maxZ = cz * CHUNK_SIZE + CHUNK_SIZE + 3;
    const y0 = cy * CHUNK_SIZE;
    const set = (x: number, y: number, z: number, b: number, overwrite: boolean) => {
      const lx = x - cx * CHUNK_SIZE;
      const ly = y - y0;
      const lz = z - cz * CHUNK_SIZE;
      if (lx < 0 || ly < 0 || lz < 0 || lx >= CHUNK_SIZE || ly >= CHUNK_SIZE || lz >= CHUNK_SIZE) return;
      const i = voxelIndex(lx, ly, lz);
      if (overwrite || data[i] === Block.AIR) data[i] = b;
    };
    for (let gx = Math.floor(minX / CELL); gx <= Math.floor(maxX / CELL); gx++) {
      for (let gz = Math.floor(minZ / CELL); gz <= Math.floor(maxZ / CELL); gz++) {
        const t = this.treeInCell(gx, gz);
        if (!t) continue;
        const topY = t.base + t.trunk - 1;
        if (topY + 3 < y0 || t.base - 1 > y0 + CHUNK_SIZE) continue;
        // Canopy silhouettes vary by kind so groves read as a mix of shapes: (dy, radius, cut-corner chance) layers.
        const layers: Array<[number, number, number]> =
          t.kind === 1 ? [[-4, 2, 0.5], [-3, 1, 0], [-2, 2, 0.9], [-1, 1, 0.3], [0, 1, 1], [1, 0, 0], [2, 0, 0]]
          : t.kind === 2 ? [[0, 1, 0.5], [1, 1, 1]]
          : t.kind === 3 ? [[-3, 2, 0.7], [-2, 3, 1], [-1, 3, 1], [0, 2, 0.6], [1, 1, 1]]
          : [[-2, 2, 0.6], [-1, 2, 0.6], [0, 1, 0], [1, 1, 1]];
        for (const [dy, r, cut] of layers) {
          for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
              if (r === 3 && Math.abs(dx) + Math.abs(dz) > 4) continue; // round off the broad layers
              const corner = r > 0 && Math.abs(dx) === r && Math.abs(dz) === r;
              if (corner && hash2(t.seed | 0, dx * 7 + dy, dz * 13) < cut) continue;
              set(t.x + dx, topY + dy, t.z + dz, Block.LEAVES, false);
            }
          }
        }
        for (let y = t.base; y <= topY; y++) set(t.x, y, t.z, Block.LOG, true);
        set(t.x, t.base - 1, t.z, Block.SOIL, true);
      }
    }
  }

  /** True if a 7x7 patch around (x, z) is flat, dry and free of trees for 6 voxels up. */
  private openArea(x: number, top: number, z: number, isClear: (x: number, y: number, z: number) => boolean): boolean {
    for (let dx = -3; dx <= 3; dx++)
      for (let dz = -3; dz <= 3; dz++) {
        const c = this.column(x + dx, z + dz);
        if (c.top !== top || c.waterTop >= 0) return false;
        for (let dy = 1; dy <= 6; dy++) if (!isClear(x + dx, top + dy, z + dz)) return false;
      }
    return true;
  }

  /** A dry, flat, open meadow spawn point near the origin. */
  findSpawn(isClear: (x: number, y: number, z: number) => boolean = () => true): [number, number, number] {
    for (let r = 0; r < 200; r += 2) {
      for (let a = 0; a < 8; a++) {
        const x = Math.round(Math.cos((a / 8) * Math.PI * 2) * r) + 8;
        const z = Math.round(Math.sin((a / 8) * Math.PI * 2) * r) + 8;
        const c = this.column(x, z);
        // Avoid spawning inside a tree trunk/canopy.
        if (c.flat && c.waterTop < 0 && this.openArea(x, c.top, z, isClear)) {
          return [x + 0.5, c.top + 1, z + 0.5];
        }
      }
    }
    return [8.5, this.surfaceY(8, 8) + 8, 8.5];
  }
}
