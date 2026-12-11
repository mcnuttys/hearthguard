import * as THREE from 'three';
import {
  Block, CHUNK_SIZE, CHUNK_VOLUME, WORLD_CHUNKS_Y, chunkKey, toChunk, toLocal, voxelIndex,
} from '@hearthguard/shared';
import { UNKNOWN, buildChunkMesh } from './mesher';
import { createTerrainMaterial } from './terrainMaterial';

interface ClientChunk {
  cx: number;
  cy: number;
  cz: number;
  data: Uint8Array;
  opaque: THREE.Mesh | null;
  water: THREE.Mesh | null;
  glow?: THREE.Mesh | null;
  dirty: boolean;
}

/** Client-side copy of the streamed world: chunk storage, block queries and incremental re-meshing. */
export class ClientWorld {
  private readonly chunks = new Map<string, ClientChunk>();
  private readonly dirty = new Set<ClientChunk>();
  readonly group = new THREE.Group();
  readonly terrainMaterial = createTerrainMaterial();
  /** Unlit: mana veins glow in the dark. */
  readonly glowMaterial = new THREE.MeshBasicMaterial({ vertexColors: true });
  readonly waterMaterial = new THREE.MeshLambertMaterial({
    vertexColors: true, transparent: true, opacity: 0.72, depthWrite: false, side: THREE.DoubleSide,
  });
  private readonly padded = new Uint8Array(18 * 18 * 18);

  get chunkCount(): number {
    return this.chunks.size;
  }

  get pendingMeshes(): number {
    return this.dirty.size;
  }

  isLoaded(cx: number, cy: number, cz: number): boolean {
    return this.chunks.has(chunkKey(cx, cy, cz));
  }

  /** Block at world coordinate. Unloaded chunks read as air; callers gate physics on isLoaded. */
  getBlock = (x: number, y: number, z: number): number => {
    const cy = toChunk(y);
    if (cy < 0) return Block.BEDROCK;
    if (cy >= WORLD_CHUNKS_Y) return Block.AIR;
    const c = this.chunks.get(chunkKey(toChunk(x), cy, toChunk(z)));
    return c ? c.data[voxelIndex(toLocal(x), toLocal(y), toLocal(z))]! : Block.AIR;
  };

  addChunk(cx: number, cy: number, cz: number, data: Uint8Array): void {
    const key = chunkKey(cx, cy, cz);
    const existing = this.chunks.get(key);
    if (existing) this.disposeMeshes(existing);
    const c: ClientChunk = { cx, cy, cz, data, opaque: null, water: null, dirty: false };
    this.chunks.set(key, c);
    this.markDirty(c);
    for (const [dx, dy, dz] of NEIGHBOURS_26) {
      const n = this.chunks.get(chunkKey(cx + dx, cy + dy, cz + dz));
      if (n) this.markDirty(n);
    }
  }

  removeChunk(cx: number, cy: number, cz: number): void {
    const key = chunkKey(cx, cy, cz);
    const c = this.chunks.get(key);
    if (!c) return;
    this.disposeMeshes(c);
    this.dirty.delete(c);
    this.chunks.delete(key);
  }

  /** Returns the previous block id, or -1 if the chunk is not loaded. */
  setBlock(x: number, y: number, z: number, b: number): number {
    const cx = toChunk(x), cy = toChunk(y), cz = toChunk(z);
    const c = this.chunks.get(chunkKey(cx, cy, cz));
    if (!c) return -1;
    const i = voxelIndex(toLocal(x), toLocal(y), toLocal(z));
    const prev = c.data[i]!;
    if (prev === b) return prev;
    c.data[i] = b;
    // Re-mesh every chunk whose padded border (faces + AO) can see this voxel.
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const n = this.chunks.get(chunkKey(toChunk(x + dx), toChunk(y + dy), toChunk(z + dz)));
          if (n) this.markDirty(n, true);
        }
    return prev;
  }

  private urgent = new Set<ClientChunk>();

  private markDirty(c: ClientChunk, urgent = false): void {
    c.dirty = true;
    this.dirty.add(c);
    if (urgent) this.urgent.add(c);
  }

  /** Re-mesh dirty chunks, block edits first, then nearest to the camera, within a time budget. */
  update(budgetMs: number, focus: THREE.Vector3): void {
    const start = performance.now();
    for (const c of this.urgent) this.remesh(c);
    this.urgent.clear();
    if (this.dirty.size === 0) return;
    const fx = focus.x / CHUNK_SIZE, fy = focus.y / CHUNK_SIZE, fz = focus.z / CHUNK_SIZE;
    const list = [...this.dirty].sort(
      (a, b) => (a.cx - fx) ** 2 + (a.cy - fy) ** 2 + (a.cz - fz) ** 2 - ((b.cx - fx) ** 2 + (b.cy - fy) ** 2 + (b.cz - fz) ** 2),
    );
    for (const c of list) {
      this.remesh(c);
      if (performance.now() - start > budgetMs) break;
    }
  }

  private remesh(c: ClientChunk): void {
    this.dirty.delete(c);
    c.dirty = false;
    if (!this.chunks.has(chunkKey(c.cx, c.cy, c.cz))) return;
    this.fillPadded(c);
    const { opaque, water, glow } = buildChunkMesh(this.padded, c.cx * CHUNK_SIZE, c.cy * CHUNK_SIZE, c.cz * CHUNK_SIZE);
    this.disposeMeshes(c);
    const ox = c.cx * CHUNK_SIZE, oy = c.cy * CHUNK_SIZE, oz = c.cz * CHUNK_SIZE;
    if (opaque) {
      c.opaque = new THREE.Mesh(opaque, this.terrainMaterial);
      c.opaque.position.set(ox, oy, oz);
      c.opaque.castShadow = true;
      c.opaque.receiveShadow = true;
      c.opaque.matrixAutoUpdate = false;
      c.opaque.updateMatrix();
      this.group.add(c.opaque);
    }
    if (glow) {
      c.glow = new THREE.Mesh(glow, this.glowMaterial);
      c.glow.position.set(ox, oy, oz);
      c.glow.matrixAutoUpdate = false;
      c.glow.updateMatrix();
      this.group.add(c.glow);
    }
    if (water) {
      c.water = new THREE.Mesh(water, this.waterMaterial);
      c.water.position.set(ox, oy, oz);
      c.water.receiveShadow = true;
      c.water.renderOrder = 1;
      c.water.matrixAutoUpdate = false;
      c.water.updateMatrix();
      this.group.add(c.water);
    }
  }

  private disposeMeshes(c: ClientChunk): void {
    for (const m of [c.opaque, c.water, c.glow]) {
      if (!m) continue;
      this.group.remove(m);
      m.geometry.dispose();
    }
    c.opaque = c.water = c.glow = null;
  }

  /** Copy the chunk plus a 1-voxel border from its 26 neighbours into an 18^3 array. */
  private fillPadded(c: ClientChunk): void {
    const P = this.padded;
    const S = CHUNK_SIZE;
    const neighbours: Array<Uint8Array | null> = [];
    for (let dy = -1; dy <= 1; dy++)
      for (let dz = -1; dz <= 1; dz++)
        for (let dx = -1; dx <= 1; dx++) {
          const ny = c.cy + dy;
          neighbours.push(ny < 0 ? BEDROCK_CHUNK : ny >= WORLD_CHUNKS_Y ? AIR_CHUNK : this.chunks.get(chunkKey(c.cx + dx, ny, c.cz + dz))?.data ?? null);
        }
    for (let py = 0; py < 18; py++) {
      const ly = py - 1, sy = ly < 0 ? 0 : ly >= S ? 2 : 1, my = (ly + S) % S;
      for (let pz = 0; pz < 18; pz++) {
        const lz = pz - 1, sz = lz < 0 ? 0 : lz >= S ? 2 : 1, mz = (lz + S) % S;
        for (let px = 0; px < 18; px++) {
          const lx = px - 1, sx = lx < 0 ? 0 : lx >= S ? 2 : 1, mx = (lx + S) % S;
          const src = neighbours[sx + sz * 3 + sy * 9];
          P[px + pz * 18 + py * 324] = src ? src[voxelIndex(mx, my, mz)]! : UNKNOWN;
        }
      }
    }
  }
}

const AIR_CHUNK = new Uint8Array(CHUNK_VOLUME);
const BEDROCK_CHUNK = new Uint8Array(CHUNK_VOLUME).fill(Block.BEDROCK);
const NEIGHBOURS_26: Array<[number, number, number]> = [];
for (let dx = -1; dx <= 1; dx++)
  for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) if (dx || dy || dz) NEIGHBOURS_26.push([dx, dy, dz]);
