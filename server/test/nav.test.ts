import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Block, cellKey } from '@hearthguard/shared';
import { Nav, NavGraph, findPath, RAIDER_CLIMB, VILLAGER_CLIMB, type Cell } from '../src/nav';

/** Tiny voxel world for tests: a set of solid cells. */
function world(solid: Cell[], scaffold: Cell[] = []) {
  const s = new Set(solid.map((c) => cellKey(...c)));
  const sc = new Set(scaffold.map((c) => cellKey(...c)));
  const get = (x: number, y: number, z: number) => (s.has(cellKey(x, y, z)) ? Block.SANDSTONE : Block.AIR);
  return { nav: new NavGraph(get, (x, y, z) => sc.has(cellKey(x, y, z))), s, sc };
}
const floor = (x0: number, x1: number, y: number, z0: number, z1: number): Cell[] => {
  const out: Cell[] = [];
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) out.push([x, y, z]);
  return out;
};
const at = (c: Cell) => (x: number, y: number, z: number) => x === c[0] && y === c[1] && z === c[2];

test('walkable nodes need ground below and headroom', () => {
  const { nav } = world([...floor(0, 5, 10, 0, 5), [2, 12, 2]]);
  assert.equal(nav.node(1, 11, 1), Nav.WALKABLE);
  assert.equal(nav.node(1, 12, 1), Nav.NONE); // nothing below
  assert.equal(nav.node(2, 11, 2), Nav.NONE); // block overhead at y=12 leaves no headroom
});

test('steps 1-voxel terraces, clambers 2-voxel ledges, but 3-voxel cliffs block', () => {
  const steps = [...floor(0, 2, 10, 0, 0), ...floor(3, 5, 11, 0, 0), ...floor(3, 5, 10, 0, 0), ...floor(6, 8, 14, 0, 0)];
  for (let x = 6; x <= 8; x++) for (let y = 10; y <= 13; y++) steps.push([x, y, 0]);
  const { nav } = world(steps);
  assert.ok(findPath(nav, [0, 11, 0], [5, 12, 0], at([5, 12, 0])).path, 'one-step terrace');
  assert.ok(findPath(nav, [5, 12, 0], [0, 11, 0], at([0, 11, 0])).path, 'step down');
  assert.equal(findPath(nav, [0, 11, 0], [7, 15, 0], at([7, 15, 0])).path, null, '3-high cliff is impassable');
  // A 2-deep quarry pit: miners can clamber back out.
  const pit = [...floor(0, 4, 10, 0, 0), ...floor(0, 1, 11, 0, 0), ...floor(3, 4, 11, 0, 0), ...floor(0, 1, 12, 0, 0), ...floor(3, 4, 12, 0, 0)];
  const { nav: pn } = world(pit);
  assert.ok(findPath(pn, [2, 11, 0], [0, 13, 0], at([0, 13, 0])).path, 'climbs out of a 2-deep pit');
});

test('goblins refuse to path through cells they avoid (Town Gates)', () => {
  const { nav } = world(floor(0, 6, 10, -1, 1));
  const gate = (x: number, _y: number, z: number) => x === 3;
  assert.ok(findPath(nav, [0, 11, 0], [6, 11, 0], at([6, 11, 0])).path, 'open path');
  assert.equal(findPath(nav, [0, 11, 0], [6, 11, 0], at([6, 11, 0]), 4000, gate).path, null, 'gate line blocks goblins');
});

test('climbs scaffolding to reach an upper ledge, and walks through a tunnel', () => {
  // Ground at y=10 for x 0..3; a tall pillar at x=4 with a ledge on top at y=15; scaffolding column at x=3.
  const solid = [...floor(0, 3, 10, 0, 0)];
  for (let y = 10; y <= 15; y++) solid.push([4, y, 0]);
  solid.push([5, 15, 0]);
  const scaffold: Cell[] = [];
  for (let y = 11; y <= 15; y++) scaffold.push([3, y, 0]);
  const { nav } = world(solid, scaffold);
  assert.equal(nav.node(3, 13, 0), Nav.CLIMBABLE);
  const r = findPath(nav, [0, 11, 0], [5, 16, 0], at([5, 16, 0]));
  assert.ok(r.path, 'path via scaffolding');
  assert.ok(r.path!.some(([x, y]) => x === 3 && y === 14), 'climbed the scaffold column');
  // Without scaffolding it is unreachable.
  const { nav: bare } = world(solid);
  assert.equal(findPath(bare, [0, 11, 0], [5, 16, 0], at([5, 16, 0])).path, null);

  // Tunnel: solid rock with a 2-high corridor carved through at y=21..22.
  const rock: Cell[] = [];
  for (let x = 0; x <= 8; x++) for (let y = 20; y <= 24; y++) if (!(y === 21 || y === 22)) rock.push([x, y, 0]);
  const { nav: tun } = world(rock);
  assert.ok(findPath(tun, [0, 21, 0], [8, 21, 0], at([8, 21, 0])).path, 'walk through tunnel under an overhang');
});

test('expansion budget bounds failed searches', () => {
  const { nav } = world(floor(-60, 60, 10, -60, 60));
  const r = findPath(nav, [0, 11, 0], [999, 11, 999], at([999, 11, 999]), 500);
  assert.equal(r.path, null);
  assert.ok(r.expanded <= 500);
});

test('invalidation rebuilds only touched chunks lazily', () => {
  const solid = floor(0, 5, 10, 0, 5);
  const { nav, s } = world(solid);
  assert.equal(nav.node(1, 11, 1), Nav.WALKABLE);
  s.add(cellKey(1, 11, 1));
  assert.equal(nav.node(1, 11, 1), Nav.WALKABLE, 'stale until invalidated');
  nav.invalidate(1, 11, 1);
  assert.equal(nav.node(1, 11, 1), Nav.NONE);
  assert.equal(nav.node(1, 12, 1), Nav.WALKABLE);
});

test('villagers can hop down from a roof once its scaffolding is gone (but never climb back up)', () => {
  const solid = [...floor(0, 6, 10, 0, 0)];
  for (let y = 11; y <= 16; y++) solid.push([3, y, 0]); // a 6-high pillar; its top is a "roof" at y=17
  const { nav } = world(solid);
  assert.ok(findPath(nav, [3, 17, 0], [0, 11, 0], at([0, 11, 0])).path, 'drop off the pillar');
  assert.equal(findPath(nav, [0, 11, 0], [3, 17, 0], at([3, 17, 0])).path, null, 'cannot climb a pillar without scaffolding');
});

test('villagers scramble up a 3-voxel terrace step; goblins cannot', () => {
  const steps = [...floor(0, 2, 10, 0, 0), ...floor(3, 5, 11, 0, 0), ...floor(3, 5, 10, 0, 0)];
  for (let x = 6; x <= 8; x++) for (let y = 10; y <= 14; y++) steps.push([x, y, 0]);
  const { nav } = world(steps);
  assert.equal(findPath(nav, [0, 11, 0], [7, 15, 0], at([7, 15, 0]), 4000, undefined, RAIDER_CLIMB).path, null, 'goblin blocked by a 3-high ledge');
  assert.ok(findPath(nav, [0, 11, 0], [7, 15, 0], at([7, 15, 0]), 4000, undefined, VILLAGER_CLIMB).path, 'villager scrambles up');
  assert.ok(findPath(nav, [7, 15, 0], [0, 11, 0], at([0, 11, 0]), 4000, undefined, VILLAGER_CLIMB).path, 'and back down');
});
