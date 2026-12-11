import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Block, CHUNK_SIZE, TerrainGenerator, WATER_LEVEL, chunkKey, decodeChunkPacket, decodeEntities, decodePose,
  encodeChunkPacket, encodeEntities, encodePose, rleDecode, rleEncode, stepCommander, toArrayBuffer, toChunk, toLocal, voxelIndex,
} from '../src/index';

test('chunk math handles negatives', () => {
  assert.equal(toChunk(-1), -1);
  assert.equal(toLocal(-1), 15);
  assert.equal(toChunk(16), 1);
  assert.equal(toLocal(16), 0);
  assert.equal(chunkKey(-2, 0, 3), '-2,0,3');
});

test('RLE round-trips generated chunks', () => {
  const gen = new TerrainGenerator(1234);
  for (const [cx, cy, cz] of [[0, 1, 0], [-3, 2, 5], [7, 0, -9], [0, 4, 0]] as const) {
    const data = gen.generateChunk(cx, cy, cz);
    const rle = rleEncode(data);
    assert.deepEqual(rleDecode(rle), data);
    const pkt = decodeChunkPacket(toArrayBuffer(encodeChunkPacket(cx, cy, cz, rle)));
    assert.deepEqual([pkt.cx, pkt.cy, pkt.cz], [cx, cy, cz]);
    assert.deepEqual(pkt.data, data);
  }
});

test('terrain is deterministic per seed and differs across seeds', () => {
  const a = new TerrainGenerator(42).generateChunk(3, 1, -2);
  const b = new TerrainGenerator(42).generateChunk(3, 1, -2);
  const c = new TerrainGenerator(43).generateChunk(3, 1, -2);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('terrain is terraced: most neighbouring columns share height, cliffs are 3-4 tall', () => {
  const gen = new TerrainGenerator(7);
  let same = 0, cliffs = 0, steps = 0, total = 0, other = 0;
  for (let x = -200; x < 200; x++) {
    for (let z = -200; z < 200; z += 3) {
      const a = gen.column(x, z), b = gen.column(x + 1, z);
      if (a.waterTop >= 0 || b.waterTop >= 0) continue;
      const d = Math.abs(a.top - b.top);
      total++;
      if (d === 0) same++;
      else if (d === 1) steps++;
      else if (d === 3 || d === 4) cliffs++;
      else other++;
    }
  }
  assert.ok(same / total > 0.85, `flat ratio ${same / total}`);
  assert.ok(cliffs > 50, `cliffs ${cliffs}`);
  assert.ok(steps > 50, `ramp steps ${steps}`);
  assert.ok(other / total < 0.03, `irregular ratio ${other / total}`);
});

test('world contains water, trees and grass', () => {
  const gen = new TerrainGenerator(99);
  const counts = new Map<number, number>();
  for (let cx = -6; cx < 6; cx++)
    for (let cz = -6; cz < 6; cz++)
      for (let cy = 0; cy < 4; cy++) for (const b of gen.generateChunk(cx, cy, cz)) counts.set(b, (counts.get(b) ?? 0) + 1);
  for (const b of [Block.GRASS, Block.SOIL, Block.SANDSTONE, Block.WATER, Block.LOG, Block.LEAVES])
    assert.ok((counts.get(b) ?? 0) > 0, `missing block ${b}`);
  assert.ok(WATER_LEVEL > 0);
});

test('entity + pose binary frames round-trip', () => {
  const ents = [{ id: 1, x: 1.5, y: 20, z: -3.25, yaw: 1.25, state: 1, hp: 1 }, { id: 2, x: -100.5, y: 33, z: 7, yaw: -2, state: 2, hp: 0.5 }];
  const d = decodeEntities(toArrayBuffer(encodeEntities(77, ents)));
  assert.equal(d.tick, 77);
  assert.deepEqual(d.entities, ents);
  assert.deepEqual(decodePose(toArrayBuffer(encodePose(1.5, 2, 3, 0.5, 1))), { x: 1.5, y: 2, z: 3, yaw: 0.5, state: 1 });
});

test('commander physics lands on ground and is blocked by walls', () => {
  const ground = 10;
  const get = (x: number, y: number, _z: number) => (y <= ground || (x === 5 && y <= ground + 2) ? Block.SANDSTONE : Block.AIR);
  const pos = { x: 0.5, y: 15, z: 0.5 }, vel = { x: 0, y: 0, z: 0 };
  let onGround = false;
  for (let i = 0; i < 120; i++) onGround = stepCommander(get, pos, vel, 1 / 60);
  assert.ok(onGround);
  assert.ok(Math.abs(pos.y - (ground + 1)) < 1e-6, `y=${pos.y}`);
  for (let i = 0; i < 120; i++) {
    vel.x = 6;
    stepCommander(get, pos, vel, 1 / 60);
  }
  assert.ok(pos.x < 5 && pos.x > 4.5, `x=${pos.x}`);
  assert.equal(CHUNK_SIZE, 16);
  assert.equal(voxelIndex(1, 1, 1), 1 + 16 + 256);
});

test('raid size grows gently with town size and days survived', async () => {
  const { raidSize, isNightTime, NIGHT_START } = await import('../src/index');
  assert.equal(raidSize(5, 50, 1), 3);
  assert.ok(raidSize(20, 600, 10) > raidSize(5, 50, 1));
  assert.ok(raidSize(1000, 100000, 1000) <= 14);
  assert.equal(isNightTime(NIGHT_START - 0.01), false);
  assert.equal(isNightTime(NIGHT_START), true);
});
