import {
  CLEAVE, COMMANDER_STATS, DAY_LENGTH_SECONDS, FOOTMAN_STATS, Item, Job, NIGHT_START, RAIDER_STATS, REVIVE, VANGUARD_AURA,
  VillagerState, isNightTime, raidSize, type ChassisId, type HitEvent, type ServerMessage, type Stockpile,
} from '@hearthguard/shared';
import { Nav, findPath, type Cell } from './nav';
import type { Town, Villager } from './town';

/** The parts of a connected Commander that combat needs (the Room's Player satisfies this). */
export interface Commander {
  id: number;
  name: string;
  x: number; y: number; z: number; yaw: number;
  hp: number;
  chassis: ChassisId;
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
    const wealth = this.host.stockpile.wood + this.host.stockpile.stone;
    const n = raidSize(town.villagers.size, wealth, this.day);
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
      if (!path) continue;
      const id = this.nextRaiderId++;
      const r: Villager = {
        id, name: 'Goblin', job: Job.RAIDER, hp: RAIDER_STATS.maxHp, maxHp: RAIDER_STATS.maxHp, nextAttack: 0, rally: null,
        patrolIdx: 0, taunt: null, repathAt: 0, sheltered: false, x: x + 0.5, y, z: z + 0.5, yaw: 0, state: VillagerState.MOVING,
        carried: Item.NONE, task: null, path, pathIdx: 1, want: null, timer: 0, lastProgress: Date.now(), lastPos: [x, y, z],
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
        patrolIdx: 0, taunt: null, repathAt: 0, sheltered: false, x: cx + 0.5, y: cy, z: cz + 0.5, yaw: 0, state: VillagerState.IDLE,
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
    if (!on) {
      for (const v of this.host.town.villagers.values()) {
        if (v.sheltered) { v.sheltered = false; v.path = null; v.want = null; v.state = VillagerState.IDLE; }
      }
    }
  }

  // ---------------------------------------------------------------- unit control

  private control(v: Villager, dt: number, now: number): boolean {
    if (v.job === Job.RAIDER) { this.raider(v, dt, now); return true; }
    if (v.job === Job.FOOTMAN) { this.footman(v, dt, now); return true; }
    if (this.alert) { this.shelter(v, dt, now); return true; }
    return false;
  }

  /** Walk toward (tx,ty,tz) on the nav graph, re-planning as the target moves. Returns true when within radius. */
  private moveTo(v: Villager, tx: number, ty: number, tz: number, radius: number, dt: number, now: number): boolean {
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
        onFail: () => { v.repathAt = Date.now() + 2500; },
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
    if (foe) return this.fight(v, { kind: 'v', v: foe }, FOOTMAN_STATS.damage * this.auraMult(v, 'damage'), FOOTMAN_STATS.range, FOOTMAN_STATS.cooldown, dt, now);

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
    const target = this.pickRaiderTarget(r, now);
    this.fight(r, target, RAIDER_STATS.damage, RAIDER_STATS.range, RAIDER_STATS.cooldown, dt, now);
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
    if (d <= range && Math.abs(ty - u.y) < 1.8) {
      u.path = null;
      this.face(u, tx, tz);
      u.state = VillagerState.FIGHTING;
      if (now < u.nextAttack) return;
      u.nextAttack = now + cooldown * 1000;
      if (t.kind === 'c') this.damageCommander(t.c, damage, now);
      else if (t.kind === 'v') this.damageUnit(t.v, damage, now, u);
      else this.plunder(u);
      return;
    }
    this.moveTo(u, tx, ty, tz, Math.max(0.9, range - 0.4), dt, now);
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
    const dmg = Math.max(1, Math.round(amount));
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

  damageUnit(v: Villager, amount: number, now: number, attacker?: Villager | Commander): void {
    const town = this.host.town;
    const isRaider = v.job === Job.RAIDER;
    const dmg = Math.max(1, Math.round(amount * (isRaider ? 1 : this.auraMult(v, 'taken'))));
    v.hp = Math.max(0, v.hp - dmg);
    this.lastHurt.set(v.id, now);
    this.hits.push({ kind: isRaider ? 'r' : 'v', id: v.id, amount: dmg, x: v.x, y: v.y + 1.6, z: v.z, killed: v.hp <= 0 });
    if (v.hp > 0) {
      // Footmen fight back; workers bolt for the hearth.
      if (!isRaider && v.job !== Job.FOOTMAN && attacker && 'job' in attacker && !this.alert && v.task) town.endTask(v);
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
      this.host.broadcast({ t: 'villagerDied', id: v.id, name: v.name });
      this.host.log(`${v.name} was killed by raiders`);
    }
  }

  private regen(dt: number, now: number): void {
    for (const c of this.host.commanders()) {
      if (!c.downed && c.hp < COMMANDER_STATS.maxHp && now - c.lastDamageAt > REGEN_DELAY_MS) c.hp = Math.min(COMMANDER_STATS.maxHp, c.hp + 4 * dt);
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
    this.damageUnit(target, COMMANDER_STATS.damage, now, c);
    return true;
  }

  /** Vanguard Cleave: hits every raider around the Commander and taunts the rest of the band. */
  cleave(c: Commander, now: number): string | null {
    if (c.downed) return null;
    if (c.chassis !== 'vanguard') return 'Cleave and Taunt need the Vanguard-Rig chassis (press C to switch).';
    if (now < c.cleaveReadyAt) return null;
    c.cleaveReadyAt = now + CLEAVE.cooldown * 1000;
    for (const r of [...this.host.town.raiders.values()]) {
      const d = Math.hypot(r.x - c.x, r.z - c.z);
      if (d <= CLEAVE.tauntRadius) r.taunt = { by: c.id, until: now + CLEAVE.tauntSeconds * 1000 };
      if (d <= CLEAVE.radius && Math.abs(r.y - c.y) < 2.5) this.damageUnit(r, CLEAVE.damage, now, c);
    }
    this.hits.push({ kind: 'c', id: c.id, amount: 0, x: c.x, y: c.y + 0.2, z: c.z });
    return null;
  }

  /** F: toggle nearby Footmen following this Commander. Returns the ids now following. */
  rally(c: Commander): number[] {
    const fm = [...this.host.town.villagers.values()].filter((v) => v.job === Job.FOOTMAN);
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
    const fm = [...this.host.town.villagers.values()].filter((v) => v.job === Job.FOOTMAN);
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

export { REVIVE, NIGHT_START };
