import { CHUNK_SIZE, WORLD_CHUNKS_Y } from './constants';

export const chunkKey = (cx: number, cy: number, cz: number): string => `${cx},${cy},${cz}`;

export const parseChunkKey = (key: string): [number, number, number] => {
  const [a, b, c] = key.split(',');
  return [Number(a), Number(b), Number(c)];
};

/** Floor-divide a world coordinate to its chunk coordinate. */
export const toChunk = (v: number): number => Math.floor(v / CHUNK_SIZE);

/** Local (0..15) coordinate inside a chunk, correct for negatives. */
export const toLocal = (v: number): number => ((v % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;

/** Index into a 16^3 chunk array. Layout: x fastest, then z, then y. */
export const voxelIndex = (lx: number, ly: number, lz: number): number => lx + lz * CHUNK_SIZE + ly * CHUNK_SIZE * CHUNK_SIZE;

export const inWorldY = (cy: number): boolean => cy >= 0 && cy < WORLD_CHUNKS_Y;

/** Chunk keys within a horizontal square radius (all vertical layers), nearest first. */
export function chunksAround(cx: number, cz: number, radius: number): Array<[number, number, number]> {
  const out: Array<[number, number, number, number]> = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      if (dx * dx + dz * dz > (radius + 0.5) * (radius + 0.5)) continue;
      for (let cy = 0; cy < WORLD_CHUNKS_Y; cy++) out.push([cx + dx, cy, cz + dz, dx * dx + dz * dz]);
    }
  }
  out.sort((a, b) => a[3] - b[3]);
  return out.map(([x, y, z]) => [x, y, z]);
}
