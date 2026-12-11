import { Block, CHUNK_SIZE, WORLD_HEIGHT, chunkKey, isSolid, toChunk, toLocal, voxelIndex } from '@hearthguard/shared';

/** Navigation node types. */
export const Nav = { NONE: 0, WALKABLE: 1, CLIMBABLE: 2 } as const;

export type Cell = [number, number, number];
type BlockGetter = (x: number, y: number, z: number) => number;

/**
 * Sparse 3D navigation graph, cached per 16^3 chunk.
 *  - WALKABLE: a non-solid, non-water cell with a solid block beneath and non-solid headroom above
 *    (works for tunnels, overhangs and multi-storey interiors).
 *  - CLIMBABLE: a scaffolding overlay cell with headroom.
 * Edits invalidate only the chunks touching the changed cell's column (y-1..y+1); chunks rebuild lazily on query.
 */
export class NavGraph {
  private readonly chunks = new Map<string, Uint8Array>();
  rebuilds = 0;

  constructor(private readonly get: BlockGetter, private readonly isScaffold: (x: number, y: number, z: number) => boolean) {}

  passable(x: number, y: number, z: number): boolean {
    const b = this.get(x, y, z);
    return !isSolid(b) && b !== Block.WATER;
  }

  private classify(x: number, y: number, z: number): number {
    if (y <= 0 || y >= WORLD_HEIGHT - 1) return Nav.NONE;
    if (!this.passable(x, y, z) || !this.passable(x, y + 1, z)) return Nav.NONE;
    if (this.isScaffold(x, y, z)) return Nav.CLIMBABLE;
    return isSolid(this.get(x, y - 1, z)) ? Nav.WALKABLE : Nav.NONE;
  }

  node(x: number, y: number, z: number): number {
    if (y <= 0 || y >= WORLD_HEIGHT - 1) return Nav.NONE;
    const cx = toChunk(x), cy = toChunk(y), cz = toChunk(z);
    const key = chunkKey(cx, cy, cz);
    let data = this.chunks.get(key);
    if (!data) {
      data = new Uint8Array(CHUNK_SIZE ** 3);
      const ox = cx * CHUNK_SIZE, oy = cy * CHUNK_SIZE, oz = cz * CHUNK_SIZE;
      for (let ly = 0; ly < CHUNK_SIZE; ly++)
        for (let lz = 0; lz < CHUNK_SIZE; lz++)
          for (let lx = 0; lx < CHUNK_SIZE; lx++) data[voxelIndex(lx, ly, lz)] = this.classify(ox + lx, oy + ly, oz + lz);
      this.chunks.set(key, data);
      this.rebuilds++;
      if (this.chunks.size > 4000) this.chunks.delete(this.chunks.keys().next().value!);
    }
    return data[voxelIndex(toLocal(x), toLocal(y), toLocal(z))]!;
  }

  /** A block or scaffolding cell changed: nodes at y-1..y+1 in this column may change. */
  invalidate(x: number, y: number, z: number): void {
    for (let dy = -1; dy <= 1; dy++) this.chunks.delete(chunkKey(toChunk(x), toChunk(y + dy), toChunk(z)));
  }

  get cachedChunks(): number {
    return this.chunks.size;
  }

  private clamber(x: number, y: number, z: number, nx: number, nz: number, climb: number, out: Array<[number, number, number, number]>): boolean {
    // Headroom above our own head all the way up, then the ledge itself.
    for (let h = 2; h <= climb; h++) {
      if (!this.passable(x, y + h + 1, z) || !this.passable(x, y + h, z)) return false;
      if (this.node(nx, y + h, nz)) { out.push([nx, y + h, nz, 2 * h]); return true; }
    }
    return false;
  }

  /** Neighbour nodes reachable in one step from node (x, y, z), with move costs. */
  neighbours(x: number, y: number, z: number, out: Array<[number, number, number, number]>, climb = 2): void {
    out.length = 0;
    const here = this.node(x, y, z);
    if (here === Nav.NONE) return;
    for (const [dx, dz] of DIRS4) {
      const nx = x + dx, nz = z + dz;
      if (this.node(nx, y, nz)) out.push([nx, y, nz, 1]);
      // Step up one voxel (terraced ramps, stairs): needs headroom above our head.
      else if (this.node(nx, y + 1, nz) && this.passable(x, y + 2, z)) out.push([nx, y + 1, nz, 1.4]);
      // Clamber up a ledge (2 voxels for everyone: out of a quarry pit or trench; villagers scramble up to
      // `climb` voxels so a natural terrace step never strands them). Slow, so normal ramps are preferred.
      else if (this.clamber(x, y, z, nx, nz, climb, out)) { /* pushed */ }
      // Step down one voxel: the cell beside us (and its headroom) must be open.
      else if (this.passable(nx, y, nz) && this.passable(nx, y + 1, nz) && this.node(nx, y - 1, nz)) out.push([nx, y - 1, nz, 1.2]);
      // Hop down off a ledge (up to MAX_DROP voxels), e.g. off a finished roof once scaffolding is gone. One-way.
      else if (this.passable(nx, y, nz) && this.passable(nx, y + 1, nz)) {
        for (let d = 2; d <= MAX_DROP; d++) {
          if (!this.passable(nx, y - d + 1, nz)) break;
          // A drop deeper than this walker can climb back is one-way: allowed, but only as a last resort.
          if (this.node(nx, y - d, nz)) { out.push([nx, y - d, nz, 2 + d + (d > climb ? ONE_WAY_PENALTY : 0)]); break; }
        }
      }
    }
    // Diagonals on flat ground, without cutting corners.
    for (const [dx, dz] of DIAG) {
      if (this.node(x + dx, y, z + dz) && this.node(x + dx, y, z) && this.node(x, y, z + dz)) out.push([x + dx, y, z + dz, 1.414]);
    }
    // Vertical moves along scaffolding (and stepping off its top onto a ledge is covered by the 4-way moves).
    if (here === Nav.CLIMBABLE || this.node(x, y + 1, z) === Nav.CLIMBABLE) {
      if (this.node(x, y + 1, z)) out.push([x, y + 1, z, 1.5]);
    }
    if (this.node(x, y - 1, z) === Nav.CLIMBABLE || (here === Nav.CLIMBABLE && this.node(x, y - 1, z))) out.push([x, y - 1, z, 1.3]);
  }
}

const MAX_DROP = 12;
const ONE_WAY_PENALTY = 40;
/** Villagers scramble up natural terrace steps; goblins only manage 2, so a 3-high wall still stops them. */
export const VILLAGER_CLIMB = 4;
export const RAIDER_CLIMB = 2;
const DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

const key = (x: number, y: number, z: number) => (x + 32768) * 131072 * 128 + (z + 32768) * 128 + y;

/**
 * Bounded 3D A*. `isGoal` decides success (e.g. "within reach of the target"); `target` drives the heuristic.
 * Expands at most `budget` nodes so a failed query never stalls the server tick.
 */
export function findPath(
  nav: NavGraph, start: Cell, target: Cell, isGoal: (x: number, y: number, z: number) => boolean, budget = 4000,
  /** Cells this walker refuses to enter (e.g. goblins and Town Gates). Checked for feet and head. */
  avoid?: (x: number, y: number, z: number) => boolean,
  /** Highest ledge this walker can clamber up. */
  climb = 2,
): { path: Cell[] | null; expanded: number } {
  if (!nav.node(...start)) {
    // Standing slightly off-grid (e.g. mid-step): try the cells around us.
    const alt = ([[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] as const)
      .map(([dx, dy, dz]) => [start[0] + dx, start[1] + dy, start[2] + dz] as Cell).find((c) => nav.node(...c));
    if (!alt) return { path: null, expanded: 0 };
    start = alt;
  }
  const h = (x: number, y: number, z: number) => Math.abs(x - target[0]) + Math.abs(z - target[2]) + Math.abs(y - target[1]) * 1.2;
  const open = new MinHeap();
  const g = new Map<number, number>();
  const parent = new Map<number, number>();
  const cells = new Map<number, Cell>();
  const sk = key(...start);
  g.set(sk, 0);
  cells.set(sk, start);
  open.push(sk, h(...start));
  const nb: Array<[number, number, number, number]> = [];
  let expanded = 0;
  while (open.size > 0 && expanded < budget) {
    const k = open.pop();
    const c = cells.get(k)!;
    expanded++;
    if (isGoal(c[0], c[1], c[2])) {
      const path: Cell[] = [c];
      let p = parent.get(k);
      while (p !== undefined) { path.push(cells.get(p)!); p = parent.get(p); }
      path.reverse();
      return { path, expanded };
    }
    nav.neighbours(c[0], c[1], c[2], nb, climb);
    const gc = g.get(k)!;
    for (const [x, y, z, cost] of nb) {
      if (avoid && (avoid(x, y, z) || avoid(x, y + 1, z))) continue;
      const nk = key(x, y, z);
      const ng = gc + cost;
      const old = g.get(nk);
      if (old !== undefined && old <= ng) continue;
      g.set(nk, ng);
      parent.set(nk, k);
      cells.set(nk, [x, y, z]);
      open.push(nk, ng + h(x, y, z));
    }
  }
  return { path: null, expanded };
}

class MinHeap {
  private keys: number[] = [];
  private pri: number[] = [];
  get size() { return this.keys.length; }
  push(k: number, p: number) {
    this.keys.push(k); this.pri.push(p);
    let i = this.keys.length - 1;
    while (i > 0) {
      const par = (i - 1) >> 1;
      if (this.pri[par]! <= this.pri[i]!) break;
      this.swap(i, par); i = par;
    }
  }
  pop(): number {
    const top = this.keys[0]!;
    const lk = this.keys.pop()!, lp = this.pri.pop()!;
    if (this.keys.length > 0) {
      this.keys[0] = lk; this.pri[0] = lp;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < this.keys.length && this.pri[l]! < this.pri[m]!) m = l;
        if (r < this.keys.length && this.pri[r]! < this.pri[m]!) m = r;
        if (m === i) break;
        this.swap(i, m); i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number) {
    [this.keys[a], this.keys[b]] = [this.keys[b]!, this.keys[a]!];
    [this.pri[a], this.pri[b]] = [this.pri[b]!, this.pri[a]!];
  }
}
