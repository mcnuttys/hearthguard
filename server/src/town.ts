import {
  BLOCK_COST, Block, HARVEST_YIELD, ITEM_RESOURCE, Item, Job, RECIPES, VILLAGER_NAMES, VillagerState, cellKey,
  VILLAGER_STATS, FOOTMAN_STATS, KNIGHT_STATS, ARCHER_STATS, MASON_RIG, STEWARD_RIG, MAX_CHASSIS_TIER, MINE_YIELD, RESOURCE_LIST, TOOL_PROMOTION,
  canMine, isDiggable, isGate, isSoldier, stationOf, JOB_NAMES, ITEM_NAMES,
  commanderOverlapsCell, hash2, isTool, type CraftOrder, type ItemId, type JobId, type RecipeId, type ServerMessage, type StationKind,
  type ChassisId,
  type Stockpile, type TownInfo, type VillagerInfo, type VillagerTransform, type WorldItem,
} from '@hearthguard/shared';
import type { ActiveBlueprint, BlueprintManager } from './blueprints';
import { Nav, NavGraph, findPath, RAIDER_CLIMB, VILLAGER_CLIMB, type Cell } from './nav';
import type { ServerWorld } from './world';

const WALK_SPEED = 3.3;
const CLIMB_SPEED = 2.2;
/** Max distance from a villager's eye to the centre of a block it builds or harvests. */
const VILLAGER_REACH = 3.5;
const PATHS_PER_TICK = 6;
const PATH_BUDGET = 5000;
const FAIL_COOLDOWN_MS = 8000;
const STARTING_VILLAGERS = 5;
const GROWTH_INTERVAL_MS = 60_000;
const MAX_MARKS = 1024;

type Task =
  | { kind: 'promote'; itemId: number }
  | { kind: 'craft'; orderId: number; phase: 'withdraw' | 'bench' | 'work' }
  | { kind: 'build'; bp: number; cell: Cell; block: number; phase: 'withdraw' | 'place' | 'work' }
  | { kind: 'haul'; itemId: number; phase: 'pickup' | 'deposit' }
  | { kind: 'harvest'; cell: Cell; phase: 'goto' | 'work' }
  | { kind: 'wander'; phase: 'walk' | 'rest' };

export interface Villager {
  id: number;
  hp: number;
  maxHp: number;
  nextAttack: number;
  /** Footmen: follow a Commander, or hold a point. */
  rally: { by: number } | { point: Cell } | null;
  patrolIdx: number;
  /** Raiders: forced target from a Vanguard taunt. */
  taunt: { by: number; until: number } | null;
  repathAt: number;
  sheltered: boolean;
  /** Raiders: stunned by a Shield Bash until. */
  stunUntil: number;
  /** Soldiers: Warhorn buff until. */
  buffUntil: number;
  name: string;
  job: JobId;
  x: number; y: number; z: number; yaw: number;
  state: number;
  carried: ItemId;
  task: Task | null;
  path: Cell[] | null;
  pathIdx: number;
  /** Pending path request: target + goal predicate. */
  want: { target: Cell; goal: (x: number, y: number, z: number) => boolean; onFail?: () => void; avoid?: (x: number, y: number, z: number) => boolean } | null;
  timer: number;
  lastProgress: number;
  lastPos: [number, number, number];
}

export interface TownSnapshot {
  hearth: Cell;
  stockpileCells: Cell[];
  stations: Array<{ kind: StationKind; at: Cell }>;
  chassisTier: number;
  villagers: Array<{ id: number; name: string; job: JobId; x: number; y: number; z: number; hp: number; maxHp: number }>;
  items: WorldItem[];
  marks: string[];
  orders: CraftOrder[];
  next: { villager: number; item: number; order: number };
}

export interface TownHost {
  world: ServerWorld;
  blueprints: BlueprintManager;
  stockpile: Stockpile;
  broadcast(msg: ServerMessage): void;
  broadcastStockpile(): void;
  /** Apply a block change through the room (broadcast, nav invalidation, blueprint completion...). */
  setBlock(x: number, y: number, z: number, b: number, by: number): void;
  commanders(): Array<{ x: number; y: number; z: number; chassis: ChassisId; downed: boolean }>;
  /** A Rune-Core was forged: raise every Commander's chassis tier. */
  onChassisTier(tier: number): void;
  log(msg: string): void;
}

/** The Town Hearth, stockpile, workbenches, crafting queue, dropped items and the villagers who work them. */
export class Town {
  readonly nav: NavGraph;
  hearth: Cell = [0, 0, 0];
  stockpileCells: Cell[] = [];
  readonly workbenches = new Map<string, Cell>();
  /** Every crafting station (workbench, Mason's Workbench, Rune Forge) by cell key. */
  readonly stations = new Map<string, { kind: StationKind; at: Cell }>();
  /** Town Gate voxels (open or locked). */
  readonly gates = new Set<string>();
  chassisTier = 0;
  readonly villagers = new Map<number, Villager>();
  readonly raiders = new Map<number, Villager>();
  /** Phase 4 hook: returns true when defense logic controls this unit this tick. */
  control: ((v: Villager, dt: number, now: number) => boolean) | null = null;
  readonly items = new Map<number, WorldItem>();
  readonly marks = new Set<string>();
  private orders: CraftOrder[] = [];
  private readonly claims = new Map<string, number>();
  private readonly cooldown = new Map<string, number>();
  private readonly itemFailures = new Map<number, number>();
  private nextVillagerId = 1;
  private nextItemId = 1;
  private nextOrderId = 1;
  private lastGrowth = Date.now();
  private pathCursor = 0;

  constructor(private readonly host: TownHost) {
    this.nav = new NavGraph(host.world.getBlock, (x, y, z) => host.blueprints.isScaffolding(x, y, z));
  }

  // ---------------------------------------------------------------- setup & state

  /** Everything needed to resume this town after a server restart. */
  snapshot(): TownSnapshot {
    return {
      hearth: this.hearth, stockpileCells: this.stockpileCells, stations: [...this.stations.values()], chassisTier: this.chassisTier,
      villagers: [...this.villagers.values()].map((v) => ({ id: v.id, name: v.name, job: v.job, x: v.x, y: v.y, z: v.z, hp: v.hp, maxHp: v.maxHp })),
      items: this.itemList(), marks: [...this.marks],
      orders: this.orders.map((o) => ({ ...o, status: 'queued' as const, villager: undefined })),
      next: { villager: this.nextVillagerId, item: this.nextItemId, order: this.nextOrderId },
    };
  }

  restore(s: TownSnapshot): void {
    this.hearth = s.hearth;
    this.stockpileCells = s.stockpileCells;
    for (const st of s.stations) {
      this.stations.set(cellKey(...st.at), st);
      if (st.kind === 'workbench') this.workbenches.set(cellKey(...st.at), st.at);
    }
    this.chassisTier = s.chassisTier ?? 0;
    for (const sv of s.villagers) {
      this.villagers.set(sv.id, {
        id: sv.id, name: sv.name, job: sv.job, x: sv.x, y: sv.y, z: sv.z, yaw: 0, hp: sv.hp, maxHp: sv.maxHp,
        nextAttack: 0, rally: null, patrolIdx: sv.id, taunt: null, repathAt: 0, sheltered: false, stunUntil: 0, buffUntil: 0,
        state: VillagerState.IDLE, carried: Item.NONE, task: null, path: null, pathIdx: 0, want: null, timer: 1,
        lastProgress: Date.now(), lastPos: [sv.x, sv.y, sv.z],
      });
    }
    for (const it of s.items) this.items.set(it.id, it);
    for (const m of s.marks) this.marks.add(m);
    this.orders = s.orders;
    this.nextVillagerId = s.next.villager;
    this.nextItemId = s.next.item;
    this.nextOrderId = s.next.order;
  }

  /** Re-scan the world for Town Gates (after a restore). */
  indexGates(cells: Iterable<[number, number, number]>): void {
    for (const c of cells) if (isGate(this.host.world.getBlock(...c))) this.gates.add(cellKey(...c));
  }

  /** Lay out the town around the spawn meadow and settle the first workers. */
  found(spawn: [number, number, number]): void {
    const sx = Math.floor(spawn[0]), sy = Math.floor(spawn[1]), sz = Math.floor(spawn[2]);
    const w = this.host.world;
    this.hearth = [sx - 2, sy, sz + 2];
    w.setBlock(...this.hearth, Block.HEARTH);
    for (let x = sx + 1; x <= sx + 3; x++)
      for (let z = sz + 1; z <= sz + 3; z++) { w.setBlock(x, sy - 1, z, Block.STOCKPILE); this.stockpileCells.push([x, sy - 1, z]); }
    const bench: Cell = [sx - 2, sy, sz - 2];
    w.setBlock(...bench, Block.WORKBENCH);
    this.workbenches.set(cellKey(...bench), bench);
    this.stations.set(cellKey(...bench), { kind: 'workbench', at: bench });
    for (let i = 0; i < STARTING_VILLAGERS; i++) this.spawnVillager(2 + (i % 3));
  }

  townInfo(): TownInfo {
    return {
      hearth: this.hearth, stockpile: this.stockpileCells, workbenches: [...this.workbenches.values()],
      stations: [...this.stations.values()], chassisTier: this.chassisTier,
    };
  }

  villagerInfo(): VillagerInfo[] {
    return [...this.villagers.values()].map((v) => ({ id: v.id, name: v.name, job: v.job }));
  }

  itemList(): WorldItem[] {
    return [...this.items.values()];
  }

  markList(): number[] {
    return [...this.marks].flatMap((k) => k.split(',').map(Number));
  }

  orderList(): CraftOrder[] {
    return this.orders.map((o) => ({ ...o }));
  }

  transforms(): VillagerTransform[] {
    return [...this.villagers.values(), ...this.raiders.values()].map((v) => ({
      id: v.id, x: v.x, y: v.y, z: v.z, yaw: v.yaw, job: v.job, state: v.state, carried: v.carried, hp: v.hp / v.maxHp,
    }));
  }

  villagerOverlaps(x: number, y: number, z: number): boolean {
    for (const v of this.villagers.values()) if (commanderOverlapsCell(v, x, y, z)) return true;
    return false;
  }

  spawnVillager(radius: number): Villager | null {
    const [hx, hy, hz] = this.hearth;
    const seed = this.nextVillagerId * 7919;
    for (let attempt = 0; attempt < 40; attempt++) {
      const a = hash2(seed, attempt, 1) * Math.PI * 2;
      const r = radius + hash2(seed, attempt, 2) * 2;
      const x = Math.floor(hx + Math.cos(a) * r), z = Math.floor(hz + Math.sin(a) * r);
      for (let dy = 3; dy >= -3; dy--) {
        if (this.nav.node(x, hy + dy, z) !== Nav.WALKABLE) continue;
        const id = this.nextVillagerId++;
        const name = VILLAGER_NAMES[(id - 1) % VILLAGER_NAMES.length]! + (id > VILLAGER_NAMES.length ? ` ${Math.ceil(id / VILLAGER_NAMES.length)}` : '');
        const v: Villager = {
          hp: VILLAGER_STATS.maxHp, maxHp: VILLAGER_STATS.maxHp, nextAttack: 0, rally: null, patrolIdx: id, taunt: null, repathAt: 0, sheltered: false, stunUntil: 0, buffUntil: 0,
          id, name, job: Job.WORKER, x: x + 0.5, y: hy + dy, z: z + 0.5, yaw: a, state: VillagerState.IDLE, carried: Item.NONE,
          task: null, path: null, pathIdx: 0, want: null, timer: 0, lastProgress: Date.now(), lastPos: [x, hy + dy, z],
        };
        this.villagers.set(id, v);
        return v;
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- player commands

  /** Mark or unmark harvestable blocks inside a box. A single clicked log marks its whole tree. */
  designate(min: Cell, max: Cell, mark: boolean, mine = false): void {
    const get = this.host.world.getBlock;
    const added: number[] = [], removed: number[] = [];
    let cells: Cell[] = [];
    if (min.every((v, i) => v === max[i]) && get(...min) === Block.LOG) cells = this.treeLogs(min);
    else for (let y = min[1]; y <= max[1]; y++) for (let z = min[2]; z <= max[2]; z++) for (let x = min[0]; x <= max[0]; x++) cells.push([x, y, z]);
    for (const c of cells) {
      const k = cellKey(...c);
      if (mark) {
        if (this.marks.size >= MAX_MARKS || this.marks.has(k) || !this.markable(get(...c), mine)) continue;
        if (this.host.blueprints.ownerOfCell(...c)) continue;
        this.marks.add(k);
        added.push(...c);
      } else if (this.marks.delete(k)) removed.push(...c);
    }
    if (added.length || removed.length) this.host.broadcast({ t: 'harvestMarks', added, removed });
  }

  /** Harvest marks take trees and rock; mine marks (M) take anything diggable so tunnels can be cut. */
  private markable(b: number, mine: boolean): boolean {
    if (!mine) return HARVEST_YIELD[b] !== undefined;
    return isDiggable(b) && stationOf(b) === null && !isGate(b) && b !== Block.LEAVES;
  }

  queueOrder(recipe: RecipeId, bench: Cell): string | null {
    const st = this.stations.get(cellKey(...bench));
    if (!st) return 'That is not a crafting station.';
    if (RECIPES[recipe].station !== st.kind) return `${RECIPES[recipe].name} is not made here.`;
    if (this.orders.length >= 12) return 'The crafting queue is full (12 orders).';
    this.orders.push({ id: this.nextOrderId++, recipe, bench, status: 'queued' });
    this.broadcastOrders();
    return null;
  }

  cancelOrder(id: number): void {
    const o = this.orders.find((o) => o.id === id);
    if (!o || o.status === 'crafting') return;
    this.orders = this.orders.filter((x) => x !== o);
    this.broadcastOrders();
  }

  private broadcastOrders(): void {
    this.host.broadcast({ t: 'orders', orders: this.orderList() });
  }

  /** Called by the room after any block change. */
  onBlockChanged(x: number, y: number, z: number, b: number): void {
    this.nav.invalidate(x, y, z);
    const k = cellKey(x, y, z);
    if (this.marks.has(k) && !isDiggable(b)) {
      this.marks.delete(k);
      this.host.broadcast({ t: 'harvestMarks', added: [], removed: [x, y, z] });
    }
    if (isGate(b)) this.gates.add(k);
    else this.gates.delete(k);
    const kind = stationOf(b);
    if (kind && this.stations.get(k)?.kind !== kind) {
      this.stations.set(k, { kind, at: [x, y, z] });
      if (kind === 'workbench') this.workbenches.set(k, [x, y, z]);
      this.host.broadcast({ t: 'town', town: this.townInfo() });
    } else if (!kind && this.stations.has(k)) {
      this.stations.delete(k);
      this.workbenches.delete(k);
      const before = this.orders.length;
      this.orders = this.orders.filter((o) => cellKey(...o.bench) !== k || o.status === 'crafting');
      if (this.orders.length !== before) this.broadcastOrders();
      this.host.broadcast({ t: 'town', town: this.townInfo() });
    }
  }

  onScaffoldingChanged(cells: number[]): void {
    for (let i = 0; i < cells.length; i += 3) this.nav.invalidate(cells[i]!, cells[i + 1]!, cells[i + 2]!);
  }

  // ---------------------------------------------------------------- simulation

  update(dt: number): void {
    const now = Date.now();
    for (const v of [...this.villagers.values()]) this.updateVillager(v, dt, now);
    for (const r of [...this.raiders.values()]) this.control?.(r, dt, now);
    // Path requests are rationed per tick so a burst of failed searches can't stall the 20 Hz loop.
    const waiting = [...this.villagers.values(), ...this.raiders.values()].filter((v) => v.want);
    void PATH_BUDGET;
    for (let i = 0; i < Math.min(PATHS_PER_TICK, waiting.length); i++) {
      const v = waiting[(this.pathCursor + i) % waiting.length]!;
      const want = v.want!;
      v.want = null;
      const { path } = findPath(this.nav, [Math.floor(v.x), Math.floor(v.y + 0.05), Math.floor(v.z)], want.target, want.goal, PATH_BUDGET, want.avoid, v.job === Job.RAIDER ? RAIDER_CLIMB : VILLAGER_CLIMB);
      if (path) { v.path = path; v.pathIdx = 1; v.lastProgress = now; }
      else if (want.onFail) want.onFail();
      else this.failTask(v, now);
    }
    this.pathCursor++;
    // Organic growth: a new settler arrives when the town's wealth outgrows its population.
    if (now - this.lastGrowth > GROWTH_INTERVAL_MS) {
      this.lastGrowth = now;
      const wealth = this.wealth;
      if (wealth >= 15 * this.villagers.size) {
        const v = this.spawnVillager(7);
        if (v) {
          this.host.broadcast({ t: 'villagerSpawned', villager: { id: v.id, name: v.name, job: v.job } });
          this.host.log(`settler ${v.name} arrived (wealth ${wealth}, population ${this.villagers.size})`);
        }
      }
    }
  }

  private updateVillager(v: Villager, dt: number, now: number): void {
    // Standing on nothing (e.g. scaffolding cleared under a climber): fall to the ground below.
    if (!v.path && this.nav.node(Math.floor(v.x), Math.round(v.y), Math.floor(v.z)) === Nav.NONE) {
      const x = Math.floor(v.x), z = Math.floor(v.z);
      let ground = Math.round(v.y) - 1;
      while (ground > 1 && this.nav.passable(x, ground - 1, z) && this.nav.node(x, ground, z) === Nav.NONE) ground--;
      v.y = Math.max(ground, v.y - 12 * dt);
      if (v.y > ground) return;
      v.y = ground;
    }
    if (this.control?.(v, dt, now)) return;
    if (!v.task) this.decide(v, now);
    if (!v.task) return;
    if (v.want) return; // waiting for a path
    if (v.path) {
      if (this.followPath(v, dt, now)) { v.path = null; this.arrive(v, now); }
      return;
    }
    if (v.timer > 0) {
      v.timer -= dt;
      if (v.timer <= 0) this.finishWork(v, now);
    }
  }

  /** Advance along the path. Returns true on arrival. */
  followPath(v: Villager, dt: number, now: number): boolean {
    const path = v.path!;
    if (v.pathIdx >= path.length) { v.path = null; return true; }
    const [wx, wy, wz] = path[v.pathIdx]!;
    if (!this.nav.node(wx, wy, wz)) { // world changed under us: re-plan
      v.path = null;
      if (v.task) this.requestPathForTask(v);
      return false;
    }
    const tx = wx + 0.5, tz = wz + 0.5;
    const dx = tx - v.x, dy = wy - v.y, dz = tz - v.z;
    const horiz = Math.hypot(dx, dz);
    const climbing = horiz < 0.05 && Math.abs(dy) > 0;
    let step = (climbing ? CLIMB_SPEED : WALK_SPEED) * dt;
    if (horiz > 0.05) v.yaw = Math.atan2(dx, dz);
    const dist = Math.hypot(horiz, dy);
    if (dist <= step) {
      v.x = tx; v.y = wy; v.z = tz;
      v.pathIdx++;
      v.lastProgress = now;
      step -= dist;
    } else {
      const k = step / dist;
      v.x += dx * k; v.z += dz * k;
      // Hop up steps quickly, ease down.
      v.y += dy > 0 ? Math.min(dy, step * 1.6) : dy * k;
    }
    if (now - v.lastProgress > 6000) { v.path = null; if (v.task) this.failTask(v, now); return false; }
    return v.pathIdx >= path.length;
  }

  // ---------------------------------------------------------------- decisions

  private claim(key: string, v: Villager): boolean {
    if (this.claims.has(key) || (this.cooldown.get(key) ?? 0) > Date.now()) return false;
    this.claims.set(key, v.id);
    return true;
  }

  private release(v: Villager): void {
    for (const [k, id] of this.claims) if (id === v.id) this.claims.delete(k);
  }

  private decide(v: Villager, now: number): void {
    v.state = VillagerState.IDLE;
    // 1. Promotion: an idle villager picks up a tool for its next guild (saw, sword, chisel, hammer).
    for (const it of this.items.values()) {
      const promo = TOOL_PROMOTION[it.item];
      if (!promo || isSoldier(promo.job) && promo.job !== Job.FOOTMAN || !promo.from.includes(v.job)) continue;
      // Keep at least one of each crafting guild: the last Carpenter does not wander off to become a Mason, etc.
      if (v.job !== Job.WORKER && [...this.villagers.values()].filter((o) => o.job === v.job).length <= 1) continue;
      if (this.claim(`item:${it.id}`, v)) return this.start(v, { kind: 'promote', itemId: it.id });
    }
    // 2. Crafting: carpenters work the queue; workers may make saws while the town has no carpenter.
    const hasCarpenter = [...this.villagers.values()].some((o) => o.job === Job.CARPENTER);
    for (const o of this.orders) {
      if (o.status !== 'queued') continue;
      const r = RECIPES[o.recipe];
      const allowed = v.job === r.crafter || (v.job === Job.WORKER && r.workerCanCraft && !hasCarpenter);
      if (!allowed || !this.canAfford(r.cost)) continue;
      if (this.claim(`order:${o.id}`, v)) return this.start(v, { kind: 'craft', orderId: o.id, phase: 'withdraw' });
    }
    if (canMine(v.job)) {
      // 3. Building: the lowest unbuilt layer of each active blueprint, if the town can pay for the voxel.
      const bp = v.job === Job.WORKER ? this.pickBuildCell(v) : null;
      if (bp) return this.start(v, { kind: 'build', bp: bp.bp.id, cell: bp.cell, block: bp.block, phase: 'withdraw' });
      // 4a. Harvest designated trees / rock.
      const mark = this.nearest([...this.marks].map((k) => k.split(',').map(Number) as Cell), v, (c) => `mark:${cellKey(...c)}`);
      // 4b. Haul loose resources lying around.
      const item = this.nearestItem(v);
      if (item && (!mark || dist2(item, v) <= dist2({ x: mark[0], y: mark[1], z: mark[2] }, v))) {
        if (this.claim(`item:${item.id}`, v)) return this.start(v, { kind: 'haul', itemId: item.id, phase: 'pickup' });
      }
      if (mark && this.claim(`mark:${cellKey(...mark)}`, v)) return this.start(v, { kind: 'harvest', cell: mark, phase: 'goto' });
      if (item && this.claim(`item:${item.id}`, v)) return this.start(v, { kind: 'haul', itemId: item.id, phase: 'pickup' });
    } else {
      const item = this.nearestItem(v);
      if (item && this.claim(`item:${item.id}`, v)) return this.start(v, { kind: 'haul', itemId: item.id, phase: 'pickup' });
    }
    // 5. Wander near the hearth.
    if (v.timer > 0) { v.timer -= 1 / 20; return; }
    this.start(v, { kind: 'wander', phase: 'walk' });
    void now;
  }

  private nearestItem(v: Villager): WorldItem | null {
    let best: WorldItem | null = null;
    for (const it of this.items.values()) {
      if (isTool(it.item) || this.claims.has(`item:${it.id}`) || (this.cooldown.get(`item:${it.id}`) ?? 0) > Date.now()) continue;
      if (!best || dist2(it, v) < dist2(best, v)) best = it;
    }
    return best;
  }

  private nearest(cells: Cell[], v: Villager, keyOf: (c: Cell) => string): Cell | null {
    let best: Cell | null = null, bd = Infinity;
    const now = Date.now();
    for (const c of cells) {
      const k = keyOf(c);
      if (this.claims.has(k) || (this.cooldown.get(k) ?? 0) > now) continue;
      const d = (c[0] - v.x) ** 2 + (c[1] - v.y) ** 2 + (c[2] - v.z) ** 2;
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }

  private pickBuildCell(v: Villager): { bp: ActiveBlueprint; cell: Cell; block: number } | null {
    const sp = this.host.stockpile;
    const get = this.host.world.getBlock;
    const now = Date.now();
    for (const bp of this.host.blueprints.all()) {
      let layer = Infinity;
      for (const c of bp.cells) if (get(c.x, c.y, c.z) !== c.block) { layer = c.y; break; } // cells are sorted bottom-to-top
      if (layer === Infinity) continue;
      let best: { cell: Cell; block: number; d: number } | null = null;
      for (const c of bp.cells) {
        if (c.y !== layer || get(c.x, c.y, c.z) === c.block) continue;
        const k = `voxel:${cellKey(c.x, c.y, c.z)}`;
        if (this.claims.has(k) || (this.cooldown.get(k) ?? 0) > now) continue;
        const res = BLOCK_COST[c.block];
        if (res && sp[res] <= 0) continue;
        const d = (c.x - v.x) ** 2 + (c.z - v.z) ** 2;
        if (!best || d < best.d) best = { cell: [c.x, c.y, c.z], block: c.block, d };
      }
      if (best && this.claim(`voxel:${cellKey(...best.cell)}`, v)) return { bp, cell: best.cell, block: best.block };
    }
    return null;
  }

  private start(v: Villager, task: Task): void {
    v.task = task;
    v.timer = 0;
    this.requestPathForTask(v);
  }

  /** Where the current task phase needs the villager to stand. */
  private requestPathForTask(v: Villager): void {
    const t = v.task!;
    const bps = this.host.blueprints;
    const reach = (c: Cell, notInside = false) => (x: number, y: number, z: number) => {
      // Never stand in the block being worked, nor on top of it (digging your own floor drops you into the hole).
      if (notInside && x === c[0] && z === c[2] && (y === c[1] || y + 1 === c[1] || y - 1 === c[1])) return false;
      // Never stand inside an unbuilt blueprint cell (that would block its construction).
      if (bps.ownerOfCell(x, y, z) || bps.ownerOfCell(x, y + 1, z)) return false;
      return Math.hypot(x + 0.5 - (c[0] + 0.5), y + 1.5 - (c[1] + 0.5), z + 0.5 - (c[2] + 0.5)) <= VILLAGER_REACH;
    };
    const near = (c: Cell, r = 1.6) => (x: number, y: number, z: number) => Math.hypot(x - c[0], z - c[2]) <= r && Math.abs(y - c[1]) <= 1.5;
    const stockpile = () => {
      const [cx, cy, cz] = this.stockpileCells[4] ?? this.stockpileCells[0]!;
      const target: Cell = [cx, cy + 1, cz];
      return { target, goal: (x: number, y: number, z: number) => this.stockpileCells.some(([px, py, pz]) => Math.abs(x - px) <= 2 && Math.abs(z - pz) <= 2 && Math.abs(y - (py + 1)) <= 1) };
    };
    let want: Villager['want'] = null;
    v.state = VillagerState.MOVING;
    switch (t.kind) {
      case 'promote': {
        const it = this.items.get(t.itemId);
        if (!it) return this.endTask(v);
        const c: Cell = [Math.floor(it.x), Math.floor(it.y), Math.floor(it.z)];
        want = { target: c, goal: near(c) };
        break;
      }
      case 'haul':
        if (t.phase === 'pickup') {
          const it = this.items.get(t.itemId);
          if (!it) return this.endTask(v);
          const c: Cell = [Math.floor(it.x), Math.floor(it.y), Math.floor(it.z)];
          want = { target: c, goal: near(c) };
        } else { want = stockpile(); v.state = VillagerState.HAULING; }
        break;
      case 'craft': {
        const o = this.orders.find((o) => o.id === t.orderId);
        if (!o) return this.endTask(v);
        if (t.phase === 'withdraw') want = stockpile();
        else { want = { target: o.bench, goal: near(o.bench, 2) }; v.state = VillagerState.HAULING; }
        break;
      }
      case 'build':
        if (t.phase === 'withdraw') want = stockpile();
        else { want = { target: t.cell, goal: reach(t.cell, true) }; v.state = VillagerState.HAULING; }
        break;
      case 'harvest':
        want = { target: t.cell, goal: reach(t.cell, true) };
        break;
      case 'wander': {
        const [hx, hy, hz] = this.hearth;
        const a = Math.random() * Math.PI * 2, r = 2 + Math.random() * 5;
        const c: Cell = [Math.floor(hx + Math.cos(a) * r), hy, Math.floor(hz + Math.sin(a) * r)];
        want = { target: c, goal: near(c, 1.5) };
        break;
      }
    }
    v.want = want;
  }

  private failTask(v: Villager, now: number): void {
    const t = v.task;
    if (t) {
      const key = t.kind === 'build' ? `voxel:${cellKey(...t.cell)}` : t.kind === 'harvest' ? `mark:${cellKey(...t.cell)}`
        : t.kind === 'haul' || t.kind === 'promote' ? `item:${t.itemId}` : t.kind === 'craft' ? `order:${t.orderId}` : null;
      if (key) this.cooldown.set(key, now + FAIL_COOLDOWN_MS);
      // An item nobody can reach (e.g. it fell into a pit) rolls back to the edge of town after 3 failed attempts.
      if (t.kind === 'haul' && t.phase === 'pickup') {
        const n = (this.itemFailures.get(t.itemId) ?? 0) + 1;
        this.itemFailures.set(t.itemId, n);
        const it = this.items.get(t.itemId);
        if (n >= 3 && it) {
          this.removeItem(it.id);
          const [hx, hy, hz] = this.hearth;
          this.dropItem(it.item, hx + 0.5, hy, hz + 0.5, true);
        }
      }
    }
    this.endTask(v);
  }

  /** End the current task, refunding anything carried that belongs to the stockpile. */
  endTask(v: Villager): void {
    const t = v.task;
    if (t && v.carried !== Item.NONE) {
      if (t.kind === 'build') this.refund(BLOCK_COST[t.block]);
      else if (t.kind === 'craft') { const o = this.orders.find((o) => o.id === t.orderId); if (o && o.status === 'crafting') { this.refundRecipe(o.recipe); o.status = 'queued'; this.broadcastOrders(); } }
      else if (t.kind === 'haul') this.dropItem(v.carried, v.x, v.y, v.z); // put it back down
    }
    v.carried = Item.NONE;
    this.release(v);
    v.task = null;
    v.path = null;
    v.want = null;
    v.state = VillagerState.IDLE;
    v.timer = 1 + Math.random() * 2; // brief pause before the next decision
  }

  private refund(res: keyof Stockpile | undefined): void {
    if (!res) return;
    this.host.stockpile[res]++;
    this.host.broadcastStockpile();
  }

  private refundRecipe(r: RecipeId): void {
    const c = RECIPES[r].cost;
    for (const k of RESOURCE_LIST) this.host.stockpile[k] += c[k];
    this.host.broadcastStockpile();
  }

  private canAfford(c: Stockpile): boolean {
    return RESOURCE_LIST.every((k) => this.host.stockpile[k] >= c[k]);
  }

  get wealth(): number {
    const s = this.host.stockpile;
    return s.wood + s.stone + s.iron * 2 + s.mana * 3;
  }

  /** Is a Commander with this chassis close by (Mason-Rig build aura, Steward-Rig yield)? */
  private rigNear(v: { x: number; z: number }, chassis: ChassisId, r: number): boolean {
    return this.host.commanders().some((c) => c.chassis === chassis && !c.downed && Math.hypot(c.x - v.x, c.z - v.z) <= r);
  }

  // ---------------------------------------------------------------- arrivals & work

  private arrive(v: Villager, now: number): void {
    const t = v.task!;
    const sp = this.host.stockpile;
    switch (t.kind) {
      case 'promote': {
        const it = this.items.get(t.itemId);
        if (!it) return this.endTask(v);
        const promo = TOOL_PROMOTION[it.item];
        if (!promo || !promo.from.includes(v.job)) return this.endTask(v);
        this.removeItem(it.id);
        this.promote(v, promo.job, it.item);
        return this.endTask(v);
      }
      case 'haul':
        if (t.phase === 'pickup') {
          const it = this.items.get(t.itemId);
          if (!it) return this.endTask(v);
          this.removeItem(it.id);
          v.carried = it.item;
          t.phase = 'deposit';
          return this.requestPathForTask(v);
        } else {
          const res = ITEM_RESOURCE[v.carried];
          if (res) { sp[res]++; this.host.broadcastStockpile(); }
          v.carried = Item.NONE;
          return this.endTask(v);
        }
      case 'craft': {
        const o = this.orders.find((o) => o.id === t.orderId);
        if (!o) return this.endTask(v);
        if (t.phase === 'withdraw') {
          const r = RECIPES[o.recipe];
          if (!this.canAfford(r.cost)) return this.failTask(v, now);
          for (const k of RESOURCE_LIST) sp[k] -= r.cost[k];
          this.host.broadcastStockpile();
          o.status = 'crafting'; o.villager = v.id;
          this.broadcastOrders();
          v.carried = Item.PLANK;
          t.phase = 'bench';
          return this.requestPathForTask(v);
        }
        t.phase = 'work';
        v.state = VillagerState.CRAFTING;
        v.yaw = Math.atan2(o.bench[0] + 0.5 - v.x, o.bench[2] + 0.5 - v.z);
        // Steward-Rig: town-wide crafting speed while a Steward is online.
        v.timer = RECIPES[o.recipe].seconds / (this.host.commanders().some((c) => c.chassis === 'steward') ? STEWARD_RIG.craftSpeedMult : 1);
        return;
      }
      case 'build': {
        if (t.phase === 'withdraw') {
          const res = BLOCK_COST[t.block];
          if (res) {
            if (sp[res] <= 0) return this.failTask(v, now);
            sp[res]--;
            this.host.broadcastStockpile();
          }
          v.carried = t.block === Block.COBBLE ? Item.STONE : Item.PLANK;
          t.phase = 'place';
          return this.requestPathForTask(v);
        }
        t.phase = 'work';
        v.state = VillagerState.BUILDING;
        v.yaw = Math.atan2(t.cell[0] + 0.5 - v.x, t.cell[2] + 0.5 - v.z);
        v.timer = this.rigNear(v, 'mason', MASON_RIG.auraRadius) ? 0.7 / MASON_RIG.auraBuildMult : 0.7;
        return;
      }
      case 'harvest':
        t.phase = 'work';
        v.state = VillagerState.HARVESTING;
        v.yaw = Math.atan2(t.cell[0] + 0.5 - v.x, t.cell[2] + 0.5 - v.z);
        v.timer = this.host.world.getBlock(...t.cell) === Block.LOG ? 2.2 : 1.6;
        return;
      case 'wander':
        if (t.phase === 'walk') { t.phase = 'rest'; v.state = VillagerState.IDLE; v.timer = 2 + Math.random() * 4; }
        return;
    }
  }

  private finishWork(v: Villager, now: number): void {
    const t = v.task!;
    const get = this.host.world.getBlock;
    switch (t.kind) {
      case 'wander':
        return this.endTask(v);
      case 'craft': {
        const o = this.orders.find((o) => o.id === t.orderId);
        if (!o) return this.endTask(v);
        const r = RECIPES[o.recipe];
        if (r.output === Item.RUNE_CORE) {
          // Rune-Cores are slotted straight into the Hearth's chassis bay.
          this.chassisTier = Math.min(MAX_CHASSIS_TIER, this.chassisTier + 1);
          this.host.onChassisTier(this.chassisTier);
          this.host.broadcast({ t: 'town', town: this.townInfo() });
        } else for (let i = 0; i < r.count; i++) this.dropItem(r.output, o.bench[0] + 0.5, o.bench[1], o.bench[2] + 0.5, true);
        this.orders = this.orders.filter((x) => x !== o);
        this.broadcastOrders();
        this.host.log(`${v.name} crafted ${r.name}`);
        v.carried = Item.NONE;
        return this.endTask(v);
      }
      case 'build': {
        const [x, y, z] = t.cell;
        const blocked = this.host.commanders().some((c) => commanderOverlapsCell(c, x, y, z))
          || [...this.villagers.values()].some((o) => o !== v && commanderOverlapsCell(o, x, y, z));
        if (get(x, y, z) === t.block || !this.host.blueprints.get(t.bp)) return this.endTask(v); // refunds the carried block
        if (blocked) return this.failTask(v, now);
        v.carried = Item.NONE;
        this.host.setBlock(x, y, z, t.block, -v.id);
        return this.endTask(v);
      }
      case 'harvest': {
        const [x, y, z] = t.cell;
        const b = get(x, y, z);
        const yieldItem = MINE_YIELD[b];
        if (!isDiggable(b) || !this.marks.has(cellKey(x, y, z))) return this.endTask(v);
        let drops: Array<[number, number, number]> = [];
        if (b === Block.LOG) drops = this.fellTree(t.cell);
        else {
          this.unmark(x, y, z);
          this.host.setBlock(x, y, z, Block.AIR, -v.id);
          if (yieldItem !== undefined) drops = [[x, y, z]];
          // Steward-Rig nearby: double yield.
          if (drops.length && this.rigNear(v, 'steward', 12)) drops.push([x, y, z]);
        }
        const ids = drops.map(([dx, dy, dz]) => this.dropItem(yieldItem ?? Item.STONE, dx + 0.5, dy, dz + 0.5));
        // Carry one straight back to the stockpile.
        this.release(v);
        const first = ids.find((id) => id !== null);
        if (first != null && this.claim(`item:${first}`, v)) {
          const it = this.items.get(first)!;
          this.removeItem(first);
          v.carried = it.item;
          v.task = { kind: 'haul', itemId: first, phase: 'deposit' };
          return this.requestPathForTask(v);
        }
        return this.endTask(v);
      }
      default:
        return this.endTask(v);
    }
  }

  private unmark(x: number, y: number, z: number): void {
    if (this.marks.delete(cellKey(x, y, z))) this.host.broadcast({ t: 'harvestMarks', added: [], removed: [x, y, z] });
  }

  /** Connected logs of a tree (26-neighbourhood, bounded). */
  private treeLogs(start: Cell): Cell[] {
    const get = this.host.world.getBlock;
    const seen = new Set<string>([cellKey(...start)]);
    const out: Cell[] = [];
    const queue: Cell[] = [start];
    while (queue.length && out.length < 48) {
      const c = queue.shift()!;
      out.push(c);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const n: Cell = [c[0] + dx, c[1] + dy, c[2] + dz];
        const k = cellKey(...n);
        if (seen.has(k)) continue;
        seen.add(k);
        if (get(...n) === Block.LOG) queue.push(n);
      }
    }
    return out;
  }

  /** Fell the whole tree: logs become dropped items around the base, leaves fall away. */
  private fellTree(cell: Cell): Cell[] {
    const get = this.host.world.getBlock;
    const logs = this.treeLogs(cell);
    const leaves = new Set<string>();
    for (const [x, y, z] of logs)
      for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (let dz = -2; dz <= 2; dz++)
        if (get(x + dx, y + dy, z + dz) === Block.LEAVES) leaves.add(cellKey(x + dx, y + dy, z + dz));
    for (const [x, y, z] of logs) { this.unmark(x, y, z); this.host.setBlock(x, y, z, Block.AIR, 0); }
    for (const k of leaves) { const [x, y, z] = k.split(',').map(Number) as Cell; this.host.setBlock(x, y, z, Block.AIR, 0); }
    const base = logs.reduce((a, b) => (b[1] < a[1] ? b : a));
    return logs.map((_, i) => {
      const a = (i / logs.length) * Math.PI * 2;
      return [Math.floor(base[0] + Math.cos(a) * 1.6), base[1] + 1, Math.floor(base[2] + Math.sin(a) * 1.6)] as Cell;
    });
  }

  /** Change a villager's guild (tool pickup), adjusting its health pool. */
  promote(v: Villager, job: JobId, tool: ItemId): void {
    v.job = job;
    const stats = job === Job.FOOTMAN ? FOOTMAN_STATS : job === Job.KNIGHT ? KNIGHT_STATS : job === Job.ARCHER ? ARCHER_STATS : VILLAGER_STATS;
    const frac = v.hp / v.maxHp;
    v.maxHp = stats.maxHp;
    v.hp = Math.max(1, Math.round(stats.maxHp * Math.max(frac, 0.8)));
    this.host.broadcast({ t: 'villagerPromoted', id: v.id, job, name: v.name });
    this.host.log(`${v.name} picked up a ${ITEM_NAMES[tool]} and became a ${JOB_NAMES[job]}`);
  }

  /** Claim an item for a unit outside the task system (soldiers fetching gear). */
  claimItem(id: number, v: Villager): boolean {
    return this.claim(`item:${id}`, v);
  }

  releaseClaims(v: Villager): void {
    this.release(v);
  }

  // ---------------------------------------------------------------- items

  /** Drop an item, settling it on walkable ground near (x, y, z). Returns its id. */
  dropItem(item: ItemId, x: number, y: number, z: number, beside = false): number | null {
    let cx = Math.floor(x), cy = Math.floor(y), cz = Math.floor(z);
    const candidates: Cell[] = [];
    const rings = beside ? [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]] : [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, -1]];
    for (const [dx, dz] of rings) for (let dy = 2; dy >= -6; dy--) candidates.push([cx + dx!, cy + dy, cz + dz!]);
    // Settle on real ground (never on a canopy or log) so villagers can reach it.
    const get = this.host.world.getBlock;
    const spot = candidates.find((c) => this.nav.node(...c) === Nav.WALKABLE && get(c[0], c[1] - 1, c[2]) !== Block.LEAVES && get(c[0], c[1] - 1, c[2]) !== Block.LOG)
      ?? candidates.find((c) => this.nav.node(...c) === Nav.WALKABLE);
    if (spot) [cx, cy, cz] = spot;
    const id = this.nextItemId++;
    const jitter = (n: number) => (hash2(id, n, 3) - 0.5) * 0.5;
    const it: WorldItem = { id, item, x: cx + 0.5 + jitter(1), y: cy, z: cz + 0.5 + jitter(2) };
    this.items.set(id, it);
    this.host.broadcast({ t: 'items', added: [it], removed: [] });
    return id;
  }

  removeItem(id: number): void {
    if (this.items.delete(id)) this.host.broadcast({ t: 'items', added: [], removed: [id] });
  }

  get population(): number {
    return this.villagers.size;
  }
}

const dist2 = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
