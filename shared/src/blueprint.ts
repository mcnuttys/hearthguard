import { Block, isSolid } from './blocks';
import { WORLD_HEIGHT } from './constants';
import type { BlockGetter } from './physics';
import { BLOCK_COST, type ResourceType } from './resources';

/** Buildable voxel types used by blueprints (string names keep exported JSON readable). */
export const VOXEL_TYPES = { WOOD_PLANK: Block.PLANKS, COBBLE_STONE: Block.COBBLE, ROOF_TILE: Block.ROOF_TILE } as const;
export type VoxelType = keyof typeof VOXEL_TYPES;
export const isVoxelType = (v: unknown): v is VoxelType => typeof v === 'string' && v in VOXEL_TYPES;
export const voxelTypeToBlock = (t: VoxelType): number => VOXEL_TYPES[t];
export const voxelTypeCost = (t: VoxelType): ResourceType => BLOCK_COST[VOXEL_TYPES[t]]!;

export interface BlueprintEntry {
  dx: number;
  dy: number;
  dz: number;
  voxelType: VoxelType;
}

export interface BlueprintTemplate {
  id: string;
  name: string;
  author?: string;
  dimensions: { width: number; height: number; depth: number };
  entries: BlueprintEntry[];
}

/** Placed blueprint as held by the server and mirrored to clients. Template is already rotated. */
export interface BlueprintInstance {
  id: number;
  template: BlueprintTemplate;
  origin: [number, number, number];
  ownerId: number;
  /** Flattened [x, y, z, x, y, z, ...] scaffolding cells (non-solid, climbable in Phase 3). */
  scaffolding: number[];
}

export const BLUEPRINT_MAX_DIM = 24;
/** How far from a Commander a blueprint origin may be projected. */
export const BLUEPRINT_PLACE_RANGE = 24;
/** Max distance from a Commander's eye to a blueprint's bounding box for the build-beam. */
export const BEAM_RANGE = 12;
/** Voxels solidified per second per channelling Commander. */
export const BEAM_RATE = 8;
export const MAX_ACTIVE_BLUEPRINTS = 48;

export const cellKey = (x: number, y: number, z: number): string => `${x},${y},${z}`;

export function blueprintCost(t: BlueprintTemplate): { wood: number; stone: number } {
  let wood = 0, stone = 0;
  for (const e of t.entries) voxelTypeCost(e.voxelType) === 'wood' ? wood++ : stone++;
  return { wood, stone };
}

/** Rotate 90° clockwise (seen from above) `turns` times around Y; entries stay in [0, dims). */
export function rotateTemplate(t: BlueprintTemplate, turns: number): BlueprintTemplate {
  let entries = t.entries;
  let { width, height, depth } = t.dimensions;
  const n = ((turns % 4) + 4) % 4;
  for (let i = 0; i < n; i++) {
    const d = depth;
    entries = entries.map((e) => ({ dx: d - 1 - e.dz, dy: e.dy, dz: e.dx, voxelType: e.voxelType }));
    [width, depth] = [depth, width];
  }
  return { ...t, dimensions: { width, height, depth }, entries };
}

/** Build a template from absolute cells, normalised to their minimum (x, y, z) corner. */
export function templateFromCells(
  cells: Array<{ x: number; y: number; z: number; voxelType: VoxelType }>, name: string, author?: string,
): BlueprintTemplate {
  if (cells.length === 0) throw new Error('No voxels in plan');
  const minX = Math.min(...cells.map((c) => c.x)), minY = Math.min(...cells.map((c) => c.y)), minZ = Math.min(...cells.map((c) => c.z));
  const maxX = Math.max(...cells.map((c) => c.x)), maxY = Math.max(...cells.map((c) => c.y)), maxZ = Math.max(...cells.map((c) => c.z));
  return {
    id: `custom-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    name, author,
    dimensions: { width: maxX - minX + 1, height: maxY - minY + 1, depth: maxZ - minZ + 1 },
    entries: cells.map((c) => ({ dx: c.x - minX, dy: c.y - minY, dz: c.z - minZ, voxelType: c.voxelType }))
      .sort((a, b) => a.dy - b.dy || a.dz - b.dz || a.dx - b.dx),
  };
}

/** Strict schema validation for templates coming from the network or a user file. Returns a clean copy. */
export function validateTemplate(raw: unknown): { ok: true; template: BlueprintTemplate } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!raw || typeof raw !== 'object') return fail('Blueprint must be a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== 'string' || o.id.length === 0 || o.id.length > 64) return fail('Missing or invalid "id"');
  if (typeof o.name !== 'string' || o.name.trim().length === 0 || o.name.length > 48) return fail('Missing or invalid "name" (1-48 chars)');
  if (o.author !== undefined && (typeof o.author !== 'string' || o.author.length > 32)) return fail('Invalid "author"');
  const d = o.dimensions as Record<string, unknown> | undefined;
  if (!d || typeof d !== 'object') return fail('Missing "dimensions"');
  const dims = [d.width, d.height, d.depth];
  if (!dims.every((v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= BLUEPRINT_MAX_DIM))
    return fail(`Dimensions must be integers from 1 to ${BLUEPRINT_MAX_DIM}`);
  const [width, height, depth] = dims as number[];
  if (!Array.isArray(o.entries) || o.entries.length === 0) return fail('Blueprint has no entries');
  if (o.entries.length > width! * height! * depth!) return fail('More entries than the dimensions allow');
  const seen = new Set<string>();
  const entries: BlueprintEntry[] = [];
  for (const e of o.entries as Array<Record<string, unknown>>) {
    if (!e || typeof e !== 'object') return fail('Invalid entry');
    const { dx, dy, dz, voxelType } = e;
    if (![dx, dy, dz].every(Number.isInteger)) return fail('Entry coordinates must be integers');
    if ((dx as number) < 0 || (dx as number) >= width! || (dy as number) < 0 || (dy as number) >= height! || (dz as number) < 0 || (dz as number) >= depth!)
      return fail(`Entry (${dx},${dy},${dz}) is outside the dimensions`);
    if (!isVoxelType(voxelType)) return fail(`Unknown voxelType "${String(voxelType)}" (use ${Object.keys(VOXEL_TYPES).join(' or ')})`);
    const k = cellKey(dx as number, dy as number, dz as number);
    if (seen.has(k)) return fail(`Duplicate entry at (${k})`);
    seen.add(k);
    entries.push({ dx: dx as number, dy: dy as number, dz: dz as number, voxelType });
  }
  return {
    ok: true,
    template: {
      id: o.id, name: o.name.trim(), ...(o.author ? { author: o.author as string } : {}),
      dimensions: { width: width!, height: height!, depth: depth! }, entries,
    },
  };
}

/** Absolute cells of a placed template, sorted bottom-to-top (construction order). */
export function instanceCells(t: BlueprintTemplate, origin: [number, number, number]): Array<{ x: number; y: number; z: number; block: number }> {
  const [ox, oy, oz] = origin;
  return t.entries
    .map((e) => ({ x: ox + e.dx, y: oy + e.dy, z: oz + e.dz, block: voxelTypeToBlock(e.voxelType) }))
    .sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
}

/** Origin that centres a template's footprint on a target cell (base resting on that cell's Y). */
export function originForTarget(t: BlueprintTemplate, x: number, y: number, z: number): [number, number, number] {
  return [x - Math.floor(t.dimensions.width / 2), y, z - Math.floor(t.dimensions.depth / 2)];
}

/**
 * Auto-scaffolding: for every column in the outer 1-voxel ring (8-neighbourhood) around the blueprint's
 * columns, stack scaffolding from the ground beneath that column up to (maxBlueprintY - 1).
 * Only AIR cells are used; existing terrain is never overwritten.
 */
export function computeScaffolding(t: BlueprintTemplate, origin: [number, number, number], get: BlockGetter): number[] {
  const cells = instanceCells(t, origin);
  const columns = new Set(cells.map((c) => `${c.x},${c.z}`));
  const maxY = Math.max(...cells.map((c) => c.y));
  const minY = Math.min(...cells.map((c) => c.y));
  const ring = new Set<string>();
  for (const col of columns) {
    const [x, z] = col.split(',').map(Number) as [number, number];
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const k = `${x + dx},${z + dz}`;
        if (!columns.has(k)) ring.add(k);
      }
  }
  const out: number[] = [];
  const top = Math.min(maxY - 1, WORLD_HEIGHT - 1);
  for (const col of ring) {
    const [x, z] = col.split(',').map(Number) as [number, number];
    // Find the ground beneath this perimeter column (search a little below the blueprint base).
    let ground = minY - 1;
    for (let y = top; y >= Math.max(0, minY - 16); y--) {
      if (isSolid(get(x, y, z))) { ground = y; break; }
      ground = y - 1;
    }
    for (let y = Math.max(ground + 1, 0); y <= top; y++) if (get(x, y, z) === Block.AIR) out.push(x, y, z);
  }
  return out;
}

// ---------------- built-in presets ----------------

function buildPreset(id: string, name: string, w: number, h: number, d: number, fill: (x: number, y: number, z: number) => VoxelType | null): BlueprintTemplate {
  const entries: BlueprintEntry[] = [];
  for (let y = 0; y < h; y++)
    for (let z = 0; z < d; z++)
      for (let x = 0; x < w; x++) {
        const v = fill(x, y, z);
        if (v) entries.push({ dx: x, dy: y, dz: z, voxelType: v });
      }
  return { id, name, author: 'Hearthguard', dimensions: { width: w, height: h, depth: d }, entries };
}

const W: VoxelType = 'WOOD_PLANK';
const S: VoxelType = 'COBBLE_STONE';
const R: VoxelType = 'ROOF_TILE';

/** Timber Cottage (2-story), 6 wide x 7 tall x 6 deep. Door faces -Z. */
const COTTAGE = buildPreset('preset-cottage', 'Timber Cottage', 6, 7, 6, (x, y, z) => {
  const edge = x === 0 || x === 5 || z === 0 || z === 5;
  const corner = (x === 0 || x === 5) && (z === 0 || z === 5);
  if (y === 0) return S; // stone foundation
  if (y === 1 || y === 2) {
    if (!edge) return null;
    if (z === 0 && (x === 2 || x === 3)) return null; // 2-wide doorway
    return corner ? S : W;
  }
  if (y === 3) {
    if (edge) return corner ? S : W;
    return x === 4 && z === 4 ? null : W; // second-floor deck with a stair hole
  }
  if (y === 4) {
    if (!edge) return null;
    if ((x === 0 || x === 5) && (z === 2 || z === 3)) return null; // upstairs windows
    return corner ? S : W;
  }
  if (y === 5) return edge ? R : null; // tiled eaves
  return x >= 1 && x <= 4 && z >= 1 && z <= 4 ? R : null; // y === 6: inset tiled roof cap
});

/** Watchtower, 4 x 10 x 4: stone base and corners, timber walls, lookout platform and crenellations. */
const WATCHTOWER = buildPreset('preset-watchtower', 'Watchtower', 4, 10, 4, (x, y, z) => {
  const edge = x === 0 || x === 3 || z === 0 || z === 3;
  const corner = (x === 0 || x === 3) && (z === 0 || z === 3);
  if (y === 0) return S;
  if (y <= 6) {
    if (!edge) return null;
    if (z === 0 && (x === 1 || x === 2) && y <= 2) return null; // doorway
    if (corner || y === 1) return S;
    if ((y === 4) && (x === 0 || x === 3) && (z === 1 || z === 2)) return null; // arrow slits
    return W;
  }
  if (y === 7) return edge ? R : W; // lookout floor with a tiled rim
  if (y === 8) return edge ? ((x + z) % 2 === 0 ? S : W) : null;
  return corner ? S : null; // y === 9 crenellations
});

export const PRESET_BLUEPRINTS: readonly BlueprintTemplate[] = [COTTAGE, WATCHTOWER];
export const presetById = (id: string): BlueprintTemplate | undefined => PRESET_BLUEPRINTS.find((p) => p.id === id);
