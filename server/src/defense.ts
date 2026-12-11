import {
  CLEAVE, COMMANDER_STATS, DAY_LENGTH_SECONDS, FOOTMAN_STATS, Item, Job, NIGHT_START, RAIDER_STATS, REVIVE, VANGUARD_AURA,
  VillagerState, isNightTime, raidSize, type ChassisId, type HitEvent, type ServerMessage, type Stockpile,
  ARCHER_STATS, Block, GATE_HP, KNIGHT_STATS, TOOL_PROMOTION, VANGUARD_RIG, WARHORN, cellKey, commanderOverlapsCell, isSoldier,
  type UnitStats,
} from '@hearthguard/shared';
import { Nav, findPath, type Cell } from './nav';
import type { Town, Villager } from './town';

/** The parts of a connected Commander that combat needs (the Room's Player satisfies this). */
export interface Commander {
  id: number;
  name: string;
  x: number; y: number; z: number; yaw: number;
  hp: number;
  maxHp: number;
  chassis: ChassisId;
  warhornReadyAt: number;
  downed: boolean;
  downedAt: number;
  lastDamageAt: number;
  nextAttackAt: number;
  cleaveReadyAt: number;
}

export interface DefenseHost {
  town: Town;
  stockpile: Stockpile;
  commanders(): Commander[];
  broadcast(msg: ServerMessage): void;
  broadcastStockpile(): void;
  onDowned(c: Commander): void;
  setBlock(x: number, y: number, z: number, b: number): void;
  getBlock(x: number, y: number, z: number): number;
  chassisTier(): number;
  log(msg: string): void;
}

const RAIDER_ID_BASE = 100_000;
const RAIDER_AGGRO = 9;
const FOOTMAN_GUARD_RADIUS = 14;
const PATROL_RADIUS = 10;
const PATROL_POINTS = 8;
const CLOCK_BROADCAST_MS = 5000;
const REGEN_DELAY_MS = 7000;

type Target =
  | { kind: 'c'; c: Commander }
  | { kind: 'v'; v: Villager }
  | { kind: 'hearth' };

/**
 * Phase 4 defense layer: the day/night clock, nightly goblin raids, the Town Bell, Footman patrols and rallies,
 * and server-authoritative melee between Commanders, Footmen, villagers and raiders.
 * It drives units through Town.control so villagers keep their Phase 3 behaviour whenever nothing is happening.
 */
export class Defense {
  /** Time of day 0..1. 0 = dawn, NIGHT_START = dusk. */
  time = 0.06;
  /** Debug: stop the clock (keeps long automated tests in daylight). */
  frozen = false;
  day = 1;
  alert = false;
  private raidActive = false;
  private raidKilled = 0;
  private nextRaiderId = RAIDER_ID_BASE;
  private lastClockAt = 0;
  private hits: HitEvent[] = [];
  private readonly lastHurt = new Map<number, number>();
  private readonly patrol = new Map<number, { idx: number; restUntil: number }>();
  private readonly gateHp = new Map<string, number>();
  private nextGateSync = 0;
  /** Soldiers walking to pick up new gear (Knight Plate / Archer Bow): soldier id -> item id. */
  private readonly gearRun = new Map<number, number>();

  constructor(private readonly host: DefenseHost) {
    host.town.control = (v, dt, now) => this.control(v, dt, now);
  }

  get night(): boolean {
    return isNightTime(this.time);
  }

  clockMessage(): ServerMessage {
    return { t: 'clock', time: this.time, dayLength: DAY_LENGTH_SECONDS, night: this.night, day: this.day };
  }

  // ---------------------------------------------------------------- clock & raids

  /** Advance the clock and regen; call once per tick while players are present. */
  update(dt: number, now: number): void {
    const wasNight = this.night;
    if (!this.frozen) this.time += dt / DAY_LENGTH_SECONDS;
    if (this.time >= 1) {
      this.time -= 1;
      this.day++;
      this.dawn();
    }
    if (!wasNight && this.night) this.dusk();
    if (wasNight !== this.night || now - this.lastClockAt > CLOCK_BROADCAST_MS) {
      this.lastClockAt = now;
      this.host.broadcast(this.clockMessage());
    }
    this.regen(dt, now);
    if (now >= this.nextGateSync) { this.nextGateSync = now + 500; this.syncGates(); }
    if (this.hits.length) {
      this.host.broadcast({ t: 'hits', hits: this.hits });
      this.hits = [];
    }
  }

  setTime(t: number): void {
    this.time = t;
    this.lastClockAt = 0;
  }

  private dusk(): void {
    const town = this.host.town;
    const n = raidSize(town.villagers.size, town.wealth, this.day);
    let spawned = 0;
    for (let i = 0; i < n; i++) if (this.spawnRaider(i, n)) spawned++;
    this.raidActive = spawned > 0;
    this.raidKilled = 0;
    this.host.log(`night ${this.day}: ${spawned}/${n} goblin raiders spawned`);
    if (spawned > 0) this.host.broadcast({ t: 'raid', count: spawned, day: this.day });
  }

  private dawn(): void {
    const fled = this.host.town.raiders.size;
    for (const r of [...this.host.town.raiders.values()]) this.host.town.raiders.delete(r.id);
    if (this.raidActive) this.host.broadcast({ t: 'raidOver', defeated: this.raidKilled, fled });
    this.raidActive = false;
    if (this.alert) this.setAlert(false, 'Dawn');
  }

  /** Raiders arrive in a loose band 26-34 voxels out from the hearth, only where a path to town exists. */
  private spawnRaider(i: number, n: number): boolean {
    const town = this.host.town;
    const [hx, hy, hz] = town.hearth;
    const base = (this.day * 2.399 + (i / Math.max(1, n)) * 1.1) % (Math.PI * 2); // a war-band comes from one side
    for (let attempt = 0; attempt < 24; attempt++) {
      const a = base + (attempt % 2 ? 1 : -1) * attempt * 0.35;
      const d = 26 + ((i * 7 + attempt * 3) % 9);
      const x = Math.floor(hx + Math.cos(a) * d), z = Math.floor(hz + Math.sin(a) * d);
      const y = this.groundAt(x, hy, z, 14);
      if (y === null) continue;
      const goal = (gx: number, gy: number, gz: number) => Math.abs(gx - hx) <= 3 && Math.abs(gz - hz) <= 3 && Math.abs(gy - hy) <= 2;
      const { path } = findPath(town.nav, [x, y, z], town.hearth, goal, 9000);
      // Walled towns: once most spots have been tried, accept any open ground (the band will lay siege to the gates).
      if (!path && attempt < 16) continue;
      const id = this.nextRaiderId++;
      const r: Villager = {
        id, name: 'Goblin', job: Job.RAIDER, hp: RAIDER_STATS.maxHp, maxHp: RAIDER_STATS.maxHp, nextAttack: 0, rally: null,
        patrolIdx: 0, taunt: null, repathAt: 0, sheltered: false, stunUntil: 0, buffUntil: 0, x: x + 0.5, y, z: z + 0.5, yaw: 0, state: VillagerState.MOVING,
        carried: Item.NONE, task: null, path: null, pathIdx: 1, want: null, timer: 0, lastProgress: Date.now(), lastPos: [x, y, z],
      };
      town.raiders.set(id, r);
      return true;
    }
    return false;
  }

  /** Debug/test helper: one goblin a few voxels from a point (still a real raider in every other way). */
  spawnRaiderNear(x: number, y: number, z: number): boolean {
    const town = this.host.town;
    for (const [dx, dz] of [[3, 0], [0, 3], [-3, 0], [0, -3], [2, 2], [-2, -2]]) {
      const cx = Math.floor(x) + dx!, cz = Math.floor(z) + dz!;
      const cy = this.groundAt(cx, Math.floor(y), cz, 3);
      if (cy === null) continue;
      const id = this.nextRaiderId++;
      town.raiders.set(id, {
        id, name: 'Goblin', job: Job.RAIDER, hp: RAIDER_STATS.maxHp, maxHp: RAIDER_STATS.maxHp, nextAttack: Date.now() + 1500, rally: null,
        patrolIdx: 0, taunt: null, repathAt: 0, sheltered: false, stunUntil: 0, buffUntil: 0, x: cx + 0.5, y: cy, z: cz + 0.5, yaw: 0, state: VillagerState.IDLE,
        carried: Item.NONE, task: null, path: null, pathIdx: 0, want: null, timer: 0, lastProgress: Date.now(), lastPos: [cx, cy, cz],
      });
      this.raidActive = true;
      return true;
    }
    return false;
  }

  /** Highest walkable node in the column within +-range of y. */
  private groundAt(x: number, y: number, z: number, range: number): number | null {
    const nav = this.host.town.nav;
    for (let yy = y + range; yy >= y - range; yy--) if (nav.node(x, yy, z) === Nav.WALKABLE) return yy;
    return null;
  }

  // ---------------------------------------------------------------- bell

  setAlert(on: boolean, by: string): void {
    if (this.alert === on) return;
    this.alert = on;
    this.host.broadcast({ t: 'bell', alert: on, by });
    this.host.log(`town bell ${on ? 'rung' : 'silenced'} by ${by}`);
    this.syncGates();
    if (!on) {
      for (const v of this.host.town.villagers.values()) {
        if (v.sheltered) { v.sheltered = false; v.path = null; v.want = null; v.state = VillagerState.IDLE; }
      }
    }
  }

  /** Town Gates lock while the bell rings and open again after. A gate cell someone is standing in waits. */
  private syncGates(): void {
    const town = this.host.town;
    const want = this.alert ? Block.GATE_CLOSED : Block.GATE_OPEN;
    const get = this.host.getBlock;
    for (const k of [...town.gates]) {
      const [x, y, z] = k.split(',').map(Number) as Cell;
      if (get(x, y, z) === want) continue;
      if (want === Block.GATE_CLOSED) {
        const occupied = this.host.commanders().some((c) => commanderOverlapsCell(c, x, y, z))
          || [...town.villagers.values(), ...town.raiders.values()].some((v) => commanderOverlapsCell(v, x, y, z));
        if (occupied) continue;
      }
      this.host.setBlock(x, y, z, want);
    }
  }

  // ---------------------------------------------------------------- unit control

  private control(v: Villager, dt: number, now: number): boolean {
    if (v.job === Job.RAIDER) { this.raider(v, dt, now); return true; }
    if (isSoldier(v.job)) { this.footman(v, dt, now); return true; }
    if (this.alert) { this.shelter(v, dt, now); return true; }
    return false;
  }

  /** Walk toward (tx,ty,tz) on the nav graph, re-planning as the target moves. Returns true when within radius. */
  private moveTo(v: Villager, tx: number, ty: number, tz: number, radius: number, dt: number, now: number, onFail?: () => void): boolean {
    if (Math.hypot(tx - v.x, tz - v.z) <= radius && Math.abs(ty - v.y) < 2.5) { v.path = null; return true; }
    if (v.path) {
      const end = v.path[v.path.length - 1]!;
      const stale = Math.hypot(end[0] + 0.5 - tx, end[2] + 0.5 - tz) > radius + 1.5;
      if (!(stale && now >= v.repathAt)) {
        v.state = v.state === VillagerState.FIGHTING || v.state === VillagerState.SHELTERING ? VillagerState.MOVING : v.state === VillagerState.IDLE ? VillagerState.MOVING : v.state;
        if (this.host.town.followPath(v, dt, now)) v.path = null;
        return false;
      }
      v.path = null;
    }
    if (!v.want && now >= v.repathAt) {
      v.repathAt = now + 1200;
      const r2 = radius * radius;
      v.want = {
        target: [Math.floor(tx), Math.floor(ty), Math.floor(tz)],
        goal: (x, y, z) => (x + 0.5 - tx) ** 2 + (z + 0.5 - tz) ** 2 <= r2 && Math.abs(y - ty) < 2.5,
        onFail: () => { v.repathAt = Date.now() + 2500; onFail?.(); },
        // Goblins never walk through a Town Gate: they have to smash it.
        ...(v.job === Job.RAIDER ? { avoid: (x: number, y: number, z: number) => this.host.town.gates.has(cellKey(x, y, z)) } : {}),
      };
    }
    return false;
  }

  private face(v: Villager, x: number, z: number): void {
    v.yaw = Math.atan2(x - v.x, z - v.z);
  }

  private shelter(v: Villager, dt: number, now: number): void {
    const town = this.host.town;
    if (v.task) town.endTask(v);
    const [hx, hy, hz] = town.hearth;
    const slot = (v.id * 2.399) % (Math.PI * 2);
    const sx = hx + 0.5 + Math.cos(slot) * 2.6, sz = hz + 0.5 + Math.sin(slot) * 2.6;
    if (this.moveTo(v, sx, hy, sz, 1.2, dt, now)) {
      v.sheltered = true;
      v.state = VillagerState.SHELTERING;
      this.face(v, hx + 0.5, hz + 0.5);
    } else {
      v.state = VillagerState.MOVING;
    }
  }

  private footman(v: Villager, dt: number, now: number): void {
    const town = this.host.town;
    if (v.task) town.endTask(v);
    // Engage: any raider close to the footman (or anywhere in town while the bell is ringing).
    const anchor = this.anchorOf(v);
    const reach = this.alert ? 48 : FOOTMAN_GUARD_RADIUS;
    let foe: Villager | null = null, best = Infinity;
    for (const r of town.raiders.values()) {
      const d = Math.min(Math.hypot(r.x - v.x, r.z - v.z), Math.hypot(r.x - anchor[0], r.z - anchor[2]));
      if (d < reach && d < best) { best = d; foe = r; }
    }
    const st = soldierStats(v.job);
    const horn = v.buffUntil > now;
    if (foe) {
      this.gearRun.delete(v.id);
      return this.fight(v, { kind: 'v', v: foe }, st.damage * this.auraMult(v, 'damage') * (horn ? WARHORN.damageMult : 1), st.range, st.cooldown * (horn ? WARHORN.cooldownMult : 1), dt, now);
    }
    // Peace-time: a Footman fetches new gear from the Rune Forge (Knight Plate / Archer Bow).
    if (v.job === Job.FOOTMAN && !this.alert && this.fetchGear(v, dt, now)) return;

    if (v.rally && 'by' in v.rally) {
      const c = this.host.commanders().find((c) => c.id === (v.rally as { by: number }).by);
      if (!c) { v.rally = null; return; }
      const slot = (v.id * 2.399) % (Math.PI * 2);
      if (this.moveTo(v, c.x + Math.cos(slot) * 1.8, c.y, c.z + Math.sin(slot) * 1.8, 1.4, dt, now)) { v.state = VillagerState.IDLE; this.face(v, c.x, c.z); }
      return;
    }
    if (v.rally && 'point' in v.rally) {
      const [px, py, pz] = v.rally.point;
      const slot = (v.id * 2.399) % (Math.PI * 2);
      if (this.moveTo(v, px + 0.5 + Math.cos(slot) * 1.3, py, pz + 0.5 + Math.sin(slot) * 1.3, 1.2, dt, now)) v.state = VillagerState.IDLE;
      return;
    }
    // Peace-time patrol: walk a ring of posts around the hearth.
    let p = this.patrol.get(v.id);
    if (!p) { p = { idx: v.id % PATROL_POINTS, restUntil: 0 }; this.patrol.set(v.id, p); }
    if (now < p.restUntil) { v.state = VillagerState.IDLE; return; }
    const [hx, hy, hz] = town.hearth;
    const a = (p.idx / PATROL_POINTS) * Math.PI * 2;
    const px = Math.floor(hx + Math.cos(a) * PATROL_RADIUS), pz = Math.floor(hz + Math.sin(a) * PATROL_RADIUS);
    const py = this.groundAt(px, hy, pz, 6);
    if (py === null || (v.repathAt > now + 2000)) { p.idx = (p.idx + 1) % PATROL_POINTS; return; }
    if (this.moveTo(v, px + 0.5, py, pz + 0.5, 1.5, dt, now)) {
      p.idx = (p.idx + 1) % PATROL_POINTS;
      p.restUntil = now + 1500 + ((v.id * 977) % 2000);
      v.state = VillagerState.IDLE;
      this.face(v, hx + 0.5, hz + 0.5);
    }
  }

  private fetchGear(v: Villager, dt: number, now: number): boolean {
    const town = this.host.town;
    let id = this.gearRun.get(v.id);
    let it = id !== undefined ? town.items.get(id) : undefined;
    if (!it) {
      this.gearRun.delete(v.id);
      for (const cand of town.items.values()) {
        if (TOOL_PROMOTION[cand.item]?.from.includes(Job.FOOTMAN) && town.claimItem(cand.id, v)) { it = cand; break; }
      }
      if (!it) return false;
      id = it.id;
      this.gearRun.set(v.id, id);
    }
    if (this.moveTo(v, it.x, it.y, it.z, 1.4, dt, now, () => { this.gearRun.delete(v.id); town.releaseClaims(v); })) {
      const promo = TOOL_PROMOTION[it.item]!;
      town.removeItem(it.id);
      town.releaseClaims(v);
      this.gearRun.delete(v.id);
      town.promote(v, promo.job, it.item);
    }
    return true;
  }

  /** Where a footman considers "home": its rally commander, its hold point, or the hearth. */
  private anchorOf(v: Villager): [number, number, number] {
    if (v.rally && 'by' in v.rally) {
      const c = this.host.commanders().find((c) => c.id === (v.rally as { by: number }).by);
      if (c) return [c.x, c.y, c.z];
    }
    if (v.rally && 'point' in v.rally) return [v.rally.point[0] + 0.5, v.rally.point[1], v.rally.point[2] + 0.5];
    const h = this.host.town.hearth;
    return [h[0] + 0.5, h[1], h[2] + 0.5];
  }

  /** Vanguard-Rig aura for footmen rallied to a Vanguard who is close by. */
  private auraMult(v: Villager, kind: 'damage' | 'taken'): number {
    if (!v.rally || !('by' in v.rally)) return 1;
    const by = v.rally.by;
    const c = this.host.commanders().find((c) => c.id === by);
    if (!c || c.downed || c.chassis !== 'vanguard' || Math.hypot(c.x - v.x, c.z - v.z) > VANGUARD_AURA.radius) return 1;
    return kind === 'damage' ? VANGUARD_AURA.damageMult : VANGUARD_AURA.damageTakenMult;
  }

  private raider(r: Villager, dt: number, now: number): void {
    if (r.stunUntil > now) { r.path = null; r.state = VillagerState.IDLE; return; }
    const target = this.pickRaiderTarget(r, now);
    // Siege: no way into town except through a gate, so smash the nearest one.
    if (target.kind === 'hearth' && r.patrolIdx > 0 && this.host.town.gates.size > 0) return this.siege(r, dt, now);
    this.fight(r, target, RAIDER_STATS.damage, RAIDER_STATS.range, RAIDER_STATS.cooldown, dt, now);
  }

  private siege(r: Villager, dt: number, now: number): void {
    const town = this.host.town;
    let best: Cell | null = null, bd = Infinity;
    for (const k of town.gates) {
      const c = k.split(',').map(Number) as Cell;
      const d = Math.hypot(c[0] + 0.5 - r.x, c[2] + 0.5 - r.z) + Math.abs(c[1] - r.y) * 2;
      if (d < bd) { bd = d; best = c; }
    }
    if (!best) { r.patrolIdx = 0; return; }
    const [gx, gy, gz] = best;
    if (bd <= 1.9) {
      r.path = null;
      this.face(r, gx + 0.5, gz + 0.5);
      r.state = VillagerState.FIGHTING;
      if (now < r.nextAttack) return;
      r.nextAttack = now + RAIDER_STATS.cooldown * 1000;
      this.damageGate(best, RAIDER_STATS.damage);
      return;
    }
    this.moveTo(r, gx + 0.5, gy, gz + 0.5, 1.6, dt, now, () => { r.patrolIdx = 0; });
  }

  /** A blow against a gate voxel; when it breaks, the whole gate column it belongs to falls. */
  private damageGate(c: Cell, amount: number): void {
    const k = cellKey(...c);
    const hp = (this.gateHp.get(k) ?? GATE_HP) - amount;
    this.hits.push({ kind: 'g', id: 0, amount, x: c[0] + 0.5, y: c[1] + 1, z: c[2] + 0.5, killed: hp <= 0 });
    if (hp > 0) { this.gateHp.set(k, hp); return; }
    this.gateHp.delete(k);
    const town = this.host.town;
    for (let dy = -3; dy <= 3; dy++) {
      const kk = cellKey(c[0], c[1] + dy, c[2]);
      if (town.gates.has(kk)) { this.gateHp.delete(kk); this.host.setBlock(c[0], c[1] + dy, c[2], Block.AIR); }
    }
    this.host.broadcast({ t: 'notice', code: 'TOWN', message: 'Goblins smashed through a Town Gate!' });
    this.host.log('goblins broke a gate');
  }

  private pickRaiderTarget(r: Villager, now: number): Target {
    const cs = this.host.commanders();
    if (r.taunt) {
      const c = r.taunt.until > now ? cs.find((c) => c.id === r.taunt!.by && !c.downed) : undefined;
      if (c) return { kind: 'c', c };
      r.taunt = null;
    }
    let best: Target = { kind: 'hearth' }, bd = RAIDER_AGGRO;
    for (const c of cs) {
      if (c.downed) continue;
      const d = Math.hypot(c.x - r.x, c.z - r.z);
      if (d < bd && Math.abs(c.y - r.y) < 4) { bd = d; best = { kind: 'c', c }; }
    }
    for (const v of this.host.town.villagers.values()) {
      if (v.sheltered) continue; // the Hearth's ward protects villagers who answered the bell
      const d = Math.hypot(v.x - r.x, v.z - r.z);
      if (d < bd && Math.abs(v.y - r.y) < 4) { bd = d; best = { kind: 'v', v }; }
    }
    return best;
  }

  /** Chase a target and strike it on cooldown once in range. */
  private fight(u: Villager, t: Target, damage: number, range: number, cooldown: number, dt: number, now: number): void {
    let tx: number, ty: number, tz: number;
    if (t.kind === 'c') { tx = t.c.x; ty = t.c.y; tz = t.c.z; }
    else if (t.kind === 'v') { tx = t.v.x; ty = t.v.y; tz = t.v.z; }
    else { const h = this.host.town.hearth; tx = h[0] + 0.5; ty = h[1]; tz = h[2] + 0.5; range = 1.9; }
    const d = Math.hypot(tx - u.x, tz - u.z);
    if (d <= range && Math.abs(ty - u.y) < (range > 4 ? 5 : 1.8)) {
      u.path = null;
      this.face(u, tx, tz);
      u.state = VillagerState.FIGHTING;
      if (now < u.nextAttack) return;
      u.nextAttack = now + cooldown * 1000;
      const ranged = range > 4;
      if (t.kind === 'c') this.damageCommander(t.c, damage, now);
      else if (t.kind === 'v') this.damageUnit(t.v, damage, now, u, ranged ? [u.x, u.y + 1.3, u.z] : undefined);
      else this.plunder(u);
      return;
    }
    this.moveTo(u, tx, ty, tz, Math.max(0.9, range - 0.4), dt, now, u.job === Job.RAIDER && t.kind === 'hearth' ? () => { u.patrolIdx = 1; } : undefined);
  }

  /** A goblin at the hearth steals from the stockpile, and drops the loot if it is killed. */
  private plunder(r: Villager): void {
    const sp = this.host.stockpile;
    const res = sp.wood >= sp.stone ? 'wood' : 'stone';
    if (sp[res] <= 0) return;
    sp[res]--;
    r.carried = res === 'wood' ? Item.LOG : Item.STONE;
    r.timer++; // loot count
    this.host.broadcastStockpile();
    const h = this.host.town.hearth;
    this.hits.push({ kind: 'r', id: r.id, amount: 0, x: h[0] + 0.5, y: h[1] + 1, z: h[2] + 0.5 });
  }

  // ---------------------------------------------------------------- damage

  damageCommander(c: Commander, amount: number, now: number): void {
    if (c.downed) return;
    const dmg = Math.max(1, Math.round(amount * (c.chassis === 'vanguard' ? VANGUARD_RIG.damageTakenMult : 1)));
    c.hp = Math.max(0, c.hp - dmg);
    c.lastDamageAt = now;
    this.hits.push({ kind: 'c', id: c.id, amount: dmg, x: c.x, y: c.y + 1.9, z: c.z, killed: c.hp <= 0 });
    if (c.hp <= 0) {
      c.downed = true;
      c.downedAt = now;
      this.host.broadcast({ t: 'downed', id: c.id, name: c.name });
      this.host.log(`${c.name} was downed`);
      this.host.onDowned(c);
    }
  }

  damageUnit(v: Villager, amount: number, now: number, attacker?: Villager | Commander, from?: [number, number, number]): void {
    const town = this.host.town;
    const isRaider = v.job === Job.RAIDER;
    const dmg = Math.max(1, Math.round(amount * (isRaider ? 1 : this.auraMult(v, 'taken'))));
    v.hp = Math.max(0, v.hp - dmg);
    this.lastHurt.set(v.id, now);
    this.hits.push({ kind: isRaider ? 'r' : 'v', id: v.id, amount: dmg, x: v.x, y: v.y + 1.6, z: v.z, killed: v.hp <= 0, ...(from ? { from } : {}) });
    if (v.hp > 0) {
      // Footmen fight back; workers bolt for the hearth.
      if (!isRaider && !isSoldier(v.job) && attacker && 'job' in attacker && !this.alert && v.task) town.endTask(v);
      return;
    }
    if (isRaider) {
      town.raiders.delete(v.id);
      this.raidKilled++;
      for (let i = 0; i < v.timer && v.carried !== Item.NONE; i++) town.dropItem(v.carried, v.x, v.y, v.z);
      if (this.raidActive && town.raiders.size === 0) {
        this.raidActive = false;
        this.host.broadcast({ t: 'raidOver', defeated: this.raidKilled, fled: 0 });
        this.host.log(`raid defeated (${this.raidKilled} goblins)`);
      }
    } else {
      town.endTask(v);
      town.villagers.delete(v.id);
      this.patrol.delete(v.id);
      this.gearRun.delete(v.id);
      this.host.broadcast({ t: 'villagerDied', id: v.id, name: v.name });
      this.host.log(`${v.name} was killed by raiders`);
    }
  }

  private regen(dt: number, now: number): void {
    for (const c of this.host.commanders()) {
      if (!c.downed && c.hp < c.maxHp && now - c.lastDamageAt > REGEN_DELAY_MS) c.hp = Math.min(c.maxHp, c.hp + 4 * dt);
    }
    for (const v of this.host.town.villagers.values()) {
      if (v.hp < v.maxHp && now - (this.lastHurt.get(v.id) ?? 0) > REGEN_DELAY_MS) v.hp = Math.min(v.maxHp, v.hp + 1.5 * dt);
    }
  }

  // ---------------------------------------------------------------- commander actions

  /** Melee strike. Returns false if on cooldown or nothing to hit. */
  commanderAttack(c: Commander, targetId: number | undefined, now: number): boolean {
    if (c.downed || now < c.nextAttackAt) return false;
    const slack = 0.7; // clients see raiders ~100ms in the past
    let target: Villager | null = null;
    const raiders = this.host.town.raiders;
    const inRange = (r: Villager) => Math.hypot(r.x - c.x, r.z - c.z) <= COMMANDER_STATS.range + slack && Math.abs(r.y - c.y) < 2.2;
    if (targetId !== undefined) { const r = raiders.get(targetId); if (r && inRange(r)) target = r; }
    if (!target) {
      let best = Infinity;
      const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
      for (const r of raiders.values()) {
        if (!inRange(r)) continue;
        const dx = r.x - c.x, dz = r.z - c.z, d = Math.hypot(dx, dz);
        const facing = d < 0.8 ? 1 : (dx * fx + dz * fz) / d;
        const score = d - facing * 1.5; // prefer what's in front
        if (score < best) { best = score; target = r; }
      }
    }
    c.nextAttackAt = now + COMMANDER_STATS.cooldown * 1000;
    if (!target) return false;
    this.damageUnit(target, COMMANDER_STATS.damage * (1 + 0.1 * this.host.chassisTier()), now, c);
    return true;
  }

  /** Vanguard Shield Bash / Cleave: hits, stuns and knocks back every goblin around the Commander and taunts the rest of the band. */
  cleave(c: Commander, now: number): string | null {
    if (c.downed) return null;
    if (c.chassis !== 'vanguard') return 'Cleave and Taunt need the Vanguard-Rig chassis (press C to switch).';
    if (now < c.cleaveReadyAt) return null;
    c.cleaveReadyAt = now + CLEAVE.cooldown * 1000;
    for (const r of [...this.host.town.raiders.values()]) {
      const d = Math.hypot(r.x - c.x, r.z - c.z);
      if (d <= CLEAVE.tauntRadius) r.taunt = { by: c.id, until: now + CLEAVE.tauntSeconds * 1000 };
      if (d <= CLEAVE.radius && Math.abs(r.y - c.y) < 2.5) {
        r.stunUntil = now + VANGUARD_RIG.stunSeconds * 1000;
        this.knockback(r, c, VANGUARD_RIG.knockback);
        this.damageUnit(r, CLEAVE.damage * (1 + 0.1 * this.host.chassisTier()), now, c);
      }
    }
    this.hits.push({ kind: 'c', id: c.id, amount: 0, x: c.x, y: c.y + 0.2, z: c.z });
    return null;
  }

  /** Shove a goblin away from the Commander, stopping at the last walkable cell. */
  private knockback(r: Villager, c: Commander, dist: number): void {
    const nav = this.host.town.nav;
    const dx = r.x - c.x, dz = r.z - c.z, d = Math.hypot(dx, dz) || 1;
    let bx = r.x, bz = r.z;
    for (let s = 0.5; s <= dist; s += 0.5) {
      const nx = r.x + (dx / d) * s, nz = r.z + (dz / d) * s;
      if (!nav.node(Math.floor(nx), Math.round(r.y), Math.floor(nz))) break;
      bx = nx; bz = nz;
    }
    r.x = bx; r.z = bz; r.path = null;
  }

  /** Vanguard Warhorn: soldiers nearby fight harder and faster for a while. Returns buffed ids, or null on cooldown. */
  warhorn(c: Commander, now: number): number[] | string | null {
    if (c.downed) return null;
    if (c.chassis !== 'vanguard') return 'The Warhorn needs the Vanguard-Rig chassis.';
    if (now < c.warhornReadyAt) return null;
    c.warhornReadyAt = now + WARHORN.cooldown * 1000;
    const ids: number[] = [];
    for (const v of this.host.town.villagers.values()) {
      if (!isSoldier(v.job) || Math.hypot(v.x - c.x, v.z - c.z) > WARHORN.radius) continue;
      v.buffUntil = now + WARHORN.seconds * 1000;
      ids.push(v.id);
    }
    return ids;
  }

  /** F: toggle nearby Footmen following this Commander. Returns the ids now following. */
  rally(c: Commander): number[] {
    const fm = [...this.host.town.villagers.values()].filter((v) => isSoldier(v.job));
    const mine = fm.filter((v) => v.rally && 'by' in v.rally && v.rally.by === c.id);
    if (mine.length > 0) {
      for (const v of mine) { v.rally = null; v.path = null; }
      return [];
    }
    let near = fm.filter((v) => Math.hypot(v.x - c.x, v.z - c.z) <= 20);
    if (near.length === 0) near = fm; // a lone Commander can always call the garrison
    for (const v of near) { v.rally = { by: c.id }; v.path = null; v.repathAt = 0; }
    return near.map((v) => v.id);
  }

  /** Strategic-map click: this Commander's Footmen (or the whole garrison) hold a point. */
  rallyPoint(c: Commander, x: number, y: number, z: number): { ids: number[]; point: Cell } | string {
    const fx = Math.floor(x), fz = Math.floor(z);
    const gy = this.groundAt(fx, Math.floor(y), fz, 6);
    if (gy === null) return 'Footmen cannot stand there.';
    const point: Cell = [fx, gy, fz];
    const fm = [...this.host.town.villagers.values()].filter((v) => isSoldier(v.job));
    let mine = fm.filter((v) => v.rally && 'by' in v.rally && v.rally.by === c.id);
    if (mine.length === 0) mine = fm.filter((v) => !v.rally || 'point' in v.rally);
    if (mine.length === 0) return 'The town has no Footmen yet. Craft a Footman Sword at the workbench.';
    for (const v of mine) { v.rally = { point }; v.path = null; v.repathAt = 0; }
    return { ids: mine.map((v) => v.id), point };
  }

  get raidInProgress(): boolean {
    return this.raidActive;
  }
}

const soldierStats = (job: number): UnitStats => (job === Job.KNIGHT ? KNIGHT_STATS : job === Job.ARCHER ? ARCHER_STATS : FOOTMAN_STATS);

export { REVIVE, NIGHT_START };
