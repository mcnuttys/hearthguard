import {
  Block, CHUNK_SIZE, TerrainGenerator, WORLD_CHUNKS_Y, chunkKey, encodeChunkPacket, rleDecode, rleEncode, toChunk, toLocal, voxelIndex,
} from '@hearthguard/shared';

/**
 * Authoritative world for one room. Terrain is regenerated on demand from the seed; only chunks that a
 * player has modified are kept permanently. A small bounded LRU caches generated chunks and their
 * encoded packets so streaming to several clients does not regenerate the same chunk repeatedly.
 */
export class ServerWorld {
  readonly gen: TerrainGenerator;
  private readonly modified = new Map<string, Uint8Array>();
  private readonly cache = new Map<string, Uint8Array>();
  private readonly packetCache = new Map<string, Uint8Array>();
  private static readonly CACHE_LIMIT = 3000;

  constructor(readonly seed: number) {
    this.gen = new TerrainGenerator(seed);
  }

  get modifiedChunkCount(): number {
    return this.modified.size;
  }

  getChunk(cx: number, cy: number, cz: number): Uint8Array {
    const key = chunkKey(cx, cy, cz);
    const mod = this.modified.get(key);
    if (mod) return mod;
    let data = this.cache.get(key);
    if (data) {
      this.cache.delete(key); // refresh LRU position
      this.cache.set(key, data);
      return data;
    }
    data = this.gen.generateChunk(cx, cy, cz);
    this.cache.set(key, data);
    if (this.cache.size > ServerWorld.CACHE_LIMIT) {
      const oldest = this.cache.keys().next().value!;
      this.cache.delete(oldest);
      this.packetCache.delete(oldest);
    }
    return data;
  }

  /** Encoded binary chunk frame, cached until the chunk is edited. */
  getChunkPacket(cx: number, cy: number, cz: number): Uint8Array {
    const key = chunkKey(cx, cy, cz);
    let pkt = this.packetCache.get(key);
    if (!pkt) {
      pkt = encodeChunkPacket(cx, cy, cz, rleEncode(this.getChunk(cx, cy, cz)));
      this.packetCache.set(key, pkt);
      if (this.packetCache.size > ServerWorld.CACHE_LIMIT) this.packetCache.delete(this.packetCache.keys().next().value!);
    }
    return pkt;
  }

  getBlock = (x: number, y: number, z: number): number => {
    const cy = toChunk(y);
    if (cy < 0) return Block.BEDROCK;
    if (cy >= WORLD_CHUNKS_Y) return Block.AIR;
    return this.getChunk(toChunk(x), cy, toChunk(z))[voxelIndex(toLocal(x), toLocal(y), toLocal(z))]!;
  };

  setBlock(x: number, y: number, z: number, b: number): boolean {
    const cx = toChunk(x), cy = toChunk(y), cz = toChunk(z);
    if (cy < 0 || cy >= WORLD_CHUNKS_Y) return false;
    const key = chunkKey(cx, cy, cz);
    let data = this.modified.get(key);
    if (!data) {
      data = this.getChunk(cx, cy, cz).slice();
      this.modified.set(key, data);
      this.cache.delete(key);
    }
    data[voxelIndex(toLocal(x), toLocal(y), toLocal(z))] = b;
    this.packetCache.delete(key);
    return true;
  }

  /** Player-modified chunks as [key, base64 RLE] pairs (unmodified terrain regenerates from the seed). */
  exportModified(): Array<[string, string]> {
    return [...this.modified].map(([k, d]) => [k, Buffer.from(rleEncode(d)).toString('base64')]);
  }

  importModified(list: Array<[string, string]>): void {
    for (const [k, b64] of list) {
      const data = rleDecode(new Uint8Array(Buffer.from(b64, 'base64')));
      this.modified.set(k, data);
      this.cache.delete(k);
      this.packetCache.delete(k);
    }
  }

  findSpawn(): [number, number, number] {
    return this.gen.findSpawn((x, y, z) => this.getBlock(x, y, z) === Block.AIR);
  }

  static readonly CHUNK_SIZE = CHUNK_SIZE;
}
