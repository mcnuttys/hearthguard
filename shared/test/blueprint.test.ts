import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Block, PRESET_BLUEPRINTS, blueprintCost, cellKey, computeScaffolding, instanceCells, presetById, rotateTemplate,
  templateFromCells, validateTemplate, type BlueprintTemplate,
} from '../src/index';

const keys = (t: BlueprintTemplate) => new Set(t.entries.map((e) => `${e.dx},${e.dy},${e.dz},${e.voxelType}`));

test('presets have the specified dimensions and validate', () => {
  const cottage = presetById('preset-cottage')!;
  const tower = presetById('preset-watchtower')!;
  assert.deepEqual(cottage.dimensions, { width: 6, height: 7, depth: 6 });
  assert.deepEqual(tower.dimensions, { width: 4, height: 10, depth: 4 });
  for (const p of PRESET_BLUEPRINTS) {
    const v = validateTemplate(JSON.parse(JSON.stringify(p)));
    assert.ok(v.ok, `${p.name}: ${!v.ok && v.error}`);
    const c = blueprintCost(p);
    assert.ok(c.wood > 0 && c.stone > 0);
  }
  // Cottage: stone foundation, doorway gap at the front.
  assert.ok(cottage.entries.filter((e) => e.dy === 0).every((e) => e.voxelType === 'COBBLE_STONE'));
  assert.ok(!cottage.entries.some((e) => e.dy === 1 && e.dz === 0 && (e.dx === 2 || e.dx === 3)));
});

test('rotation swaps width/depth, stays in bounds, and 4 turns is identity', () => {
  const t = templateFromCells([
    { x: 0, y: 0, z: 0, voxelType: 'COBBLE_STONE' }, { x: 3, y: 0, z: 0, voxelType: 'COBBLE_STONE' },
    { x: 3, y: 2, z: 1, voxelType: 'WOOD_PLANK' },
  ], 'L');
  assert.deepEqual(t.dimensions, { width: 4, height: 3, depth: 2 });
  const r1 = rotateTemplate(t, 1);
  assert.deepEqual(r1.dimensions, { width: 2, height: 3, depth: 4 });
  assert.ok(validateTemplate(r1).ok);
  assert.deepEqual(keys(rotateTemplate(t, 4)), keys(t));
  assert.deepEqual(keys(rotateTemplate(r1, 3)), keys(t));
  assert.notDeepEqual(keys(r1), keys(t));
});

test('validation rejects malformed templates', () => {
  const good = templateFromCells([{ x: 5, y: 5, z: 5, voxelType: 'WOOD_PLANK' }], 'One');
  assert.ok(validateTemplate(good).ok);
  const bad = (patch: Record<string, unknown>) => validateTemplate({ ...good, ...patch }).ok;
  assert.equal(bad({ name: '' }), false);
  assert.equal(bad({ dimensions: { width: 25, height: 1, depth: 1 } }), false);
  assert.equal(bad({ entries: [{ dx: 1, dy: 0, dz: 0, voxelType: 'WOOD_PLANK' }] }), false); // out of bounds
  assert.equal(bad({ entries: [{ dx: 0, dy: 0, dz: 0, voxelType: 'GOLD' }] }), false);
  assert.equal(bad({ entries: [good.entries[0], good.entries[0]] }), false); // duplicate
  assert.equal(validateTemplate('nope').ok, false);
});

test('scaffolding rings the blueprint from the ground up to maxY-1, only in air', () => {
  const ground = 10;
  const tree = cellKey(-1, 11, 0); // a solid obstacle inside the ring
  const get = (x: number, y: number, z: number) => (y <= ground || cellKey(x, y, z) === tree ? Block.SANDSTONE : Block.AIR);
  const tower = presetById('preset-watchtower')!;
  const origin: [number, number, number] = [0, ground + 1, 0];
  const s = computeScaffolding(tower, origin, get);
  const cells: string[] = [];
  for (let i = 0; i < s.length; i += 3) cells.push(cellKey(s[i]!, s[i + 1]!, s[i + 2]!));
  const bpCells = new Set(instanceCells(tower, origin).map((c) => cellKey(c.x, c.y, c.z)));
  const maxY = ground + 1 + 9;
  for (let i = 0; i < s.length; i += 3) {
    const [x, y, z] = [s[i]!, s[i + 1]!, s[i + 2]!];
    assert.ok(x === -1 || x === 4 || z === -1 || z === 4, `not on ring: ${x},${z}`);
    assert.ok(y > ground && y <= maxY - 1);
    assert.equal(get(x, y, z), Block.AIR);
    assert.ok(!bpCells.has(cellKey(x, y, z)));
  }
  assert.ok(!cells.includes(tree));
  // 20 ring columns x 9 levels, minus the one obstacle
  assert.equal(cells.length, 20 * 9 - 1);
});
