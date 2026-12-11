import type { WebSocket } from 'ws';
import {
  CHUNKS_PER_TICK, CommanderState, MAX_PLAYERS_PER_ROOM, PLACEABLE, PLAYER_EYE, REACH, SPRINT_SPEED, STREAM_RADIUS,
  TERMINAL_VELOCITY, TICK_MS, TICK_RATE, UNLOAD_MARGIN, BinOp, chunkKey, chunksAround, commanderHitsSolid, commanderOverlapsCell,
  decodePose, encodeChunkUnload, encodeEntities, hashString, isDiggable, isReplaceable, parseChunkKey, toArrayBuffer, toChunk,
  BEAM_RANGE, BEAM_RATE, encodeVillagers, isRecipeId, BLOCK_COST, BLUEPRINT_PLACE_RANGE, DIG_REWARD, STARTING_STOCKPILE,
  COMMANDER_STATS, REVIVE, Item, isChassis, type ChassisId,
  CHASSIS_INFO, CHASSIS_SWAP_RANGE, ITEM_RESOURCE, Job, MASON_RIG, NEEDS_MASON, NEEDS_RUNESMITH, STEWARD_RIG, WARHORN, Block,
  JOB_NAMES, commanderMaxHp,
  type ClientMessage, type EntityState, type NoticeCode, type PlayerInfo, type ResourceType, type ServerMessage, type Stockpile,
} from '@hearthguard/shared';
import { BlueprintManager, toWire, type ActiveBlueprint } from './blueprints';
import { Defense } from './defense';
import { loadSnapshot, saveSnapshot, type RoomSnapshot } from './persist';
import { Town } from './town';
import { ServerWorld } from './world';

const BLUEPRINT_MAX_HALF = 12;
const COLORS = [0x4fc3f7, 0xffb74d, 0xba68c8, 0x81c784];
const MAX_BUFFERED = 2 * 1024 * 1024;
const DEBUG = process.env.HEARTHGUARD_DEBUG === '1';
const AUTOSAVE_MS = Number(process.env.HEARTHGUARD_AUTOSAVE_MS ?? 60_000);

interface Player {
  id: number;
  name: string;
  color: number;
  ws: WebSocket;
  x: number;
  y: number;
  z: number;
  yaw: number;
  state: number;
  /** Server time when the last pose was accepted (for speed validation). */
  lastPoseAt: number;
  sentChunks: Set<string>;
  wantedChunks: string[];
  streamCenter: string;
  editsThisSecond: number;
  editWindowStart: number;
  /** Blueprint this Commander is channelling its build-beam on, if any. */
  beamTarget: number | null;
  beamAcc: number;
  lastNoticeAt: number;
  // Phase 4 combat
  hp: number;
  maxHp: number;
  chassis: ChassisId;
  warhornReadyAt: number;
  downed: boolean;
  downedAt: number;
  lastDamageAt: number;
  nextAttackAt: number;
  cleaveReadyAt: number;
  reviveActive: boolean;
  reviveProgress: number;
}

export class Room {
  readonly world: ServerWorld;
  readonly blueprints: BlueprintManager;
  readonly town: Town;
  readonly defense: Defense;
  private readonly stockpile: Stockpile = { ...STARTING_STOCKPILE };
  private readonly players = new Map<number, Player>();
  private nextId = 1;
  private tick = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly spawn: [number, number, number];
  emptySince = Date.now();

  /** Called by the server when /load asks for this room to be rebuilt from disk. */
  onReloadRequest: (() => void) | null = null;
  private lastSaveAt = Date.now();

  constructor(readonly id: string, private readonly log: (msg: string) => void, snap: RoomSnapshot | null = loadSnapshot(id)) {
    this.world = new ServerWorld(hashString(`hearthguard:${id}`));
    if (snap) this.world.importModified(snap.chunks);
    this.spawn = snap ? snap.spawn : this.world.findSpawn();
    this.blueprints = new BlueprintManager(this.world);
    this.town = new Town({
      world: this.world,
      blueprints: this.blueprints,
      stockpile: this.stockpile,
      broadcast: (m) => this.broadcast(m),
      broadcastStockpile: () => this.broadcast({ t: 'stockpile', stockpile: { ...this.stockpile } }),
      setBlock: (x, y, z, b, by) => this.applyBlock(x, y, z, b, by),
      commanders: () => [...this.players.values()],
      onChassisTier: (tier) => {
        for (const p of this.players.values()) this.setMaxHp(p);
        this.broadcast({ t: 'notice', code: 'TOWN', message: `A Rune-Core was forged: every chassis is now tier ${tier} (+HP, +damage).` });
      },
      log: (m) => this.log(`room ${this.id}: ${m}`),
    });
    if (snap) {
      Object.assign(this.stockpile, { iron: 0, mana: 0 }, snap.stockpile);
      this.town.restore(snap.town);
      for (const b of snap.blueprints) this.blueprints.restore(b.id, b.template, b.origin, b.ownerId);
      // Gates live in modified chunks: index them so the bell can lock them.
      const cells: Array<[number, number, number]> = [];
      for (const [k] of snap.chunks) {
        const [cx, cy, cz] = parseChunkKey(k);
        const d = this.world.getChunk(cx, cy, cz);
        for (let i = 0; i < d.length; i++) {
          if (d[i] === Block.GATE_OPEN || d[i] === Block.GATE_CLOSED) cells.push([cx * 16 + (i & 15), cy * 16 + (i >> 8), cz * 16 + ((i >> 4) & 15)]);
        }
      }
      this.town.indexGates(cells);
      this.log(`room ${id}: restored from save (${snap.savedAt}): ${snap.chunks.length} edited chunks, ${snap.town.villagers.length} villagers, ${snap.blueprints.length} blueprints`);
    } else this.town.found(this.spawn);
    this.defense = new Defense({
      town: this.town,
      stockpile: this.stockpile,
      commanders: () => [...this.players.values()],
      broadcast: (m) => this.broadcast(m),
      broadcastStockpile: () => this.broadcast({ t: 'stockpile', stockpile: { ...this.stockpile } }),
      setBlock: (x, y, z, b) => { this.applyBlock(x, y, z, b, 0); },
      getBlock: (x, y, z) => this.world.getBlock(x, y, z),
      chassisTier: () => this.town.chassisTier,
      onDowned: (c) => { const p = this.players.get(c.id); if (p) { this.setBeam(p, null); p.state = CommanderState.Downed; p.reviveActive = false; } },
      log: (m) => this.log(`room ${this.id}: ${m}`),
    });
    if (snap) { this.defense.time = snap.clock.time; this.defense.day = snap.clock.day; }
  }

  // ---------------- persistence ----------------

  snapshot(): RoomSnapshot {
    return {
      version: 1, id: this.id, seed: this.world.seed, savedAt: new Date().toISOString(), spawn: this.spawn,
      stockpile: { ...this.stockpile }, chunks: this.world.exportModified(),
      blueprints: this.blueprints.all().map((b) => ({ id: b.id, template: b.template, origin: b.origin, ownerId: b.ownerId })),
      town: this.town.snapshot(), clock: { time: this.defense.time, day: this.defense.day },
    };
  }

  save(): string {
    const path = saveSnapshot(this.snapshot());
    this.lastSaveAt = Date.now();
    this.log(`room ${this.id}: saved to ${path}`);
    return path;
  }

  /** Chat-style commands typed after "/" in the client. */
  private onCommand(p: Player, text: string): void {
    const cmd = text.trim().toLowerCase().split(/\s+/)[0];
    if (cmd === '/save') {
      try {
        this.save();
        this.broadcast({ t: 'saved', ok: true, message: `${p.name} saved the kingdom.` });
      } catch (e) {
        this.send(p, { t: 'saved', ok: false, message: `Save failed: ${(e as Error).message}` });
      }
    } else if (cmd === '/load') {
      if (!loadSnapshot(this.id)) return this.send(p, { t: 'saved', ok: false, message: 'No save for this room yet. Use /save first.' });
      this.broadcast({ t: 'reload', message: `${p.name} is loading the last save…` });
      this.log(`room ${this.id}: /load by ${p.name}`);
      this.onReloadRequest?.();
    } else {
      this.send(p, { t: 'saved', ok: false, message: 'Commands: /save (write the kingdom to disk), /load (roll back to the last save).' });
    }
  }

  /** Close every connection (used by /load before the room is rebuilt). */
  kickAll(): void {
    for (const p of this.players.values()) p.ws.close(4000, 'reload');
  }

  /** Every authoritative block change goes through here: world, clients, nav graph, harvest marks, blueprints. */
  private applyBlock(x: number, y: number, z: number, b: number, by: number): boolean {
    if (!this.world.setBlock(x, y, z, b)) return false;
    this.broadcast({ t: 'block', x, y, z, b, by });
    this.town.onBlockChanged(x, y, z, b);
    const bp = this.blueprints.ownerOfCell(x, y, z);
    if (bp) this.checkComplete(bp);
    return true;
  }

  get size(): number {
    return this.players.size;
  }

  get isFull(): boolean {
    return this.players.size >= MAX_PLAYERS_PER_ROOM;
  }

  start(): void {
    if (this.timer) return;
    let last = performance.now();
    let acc = 0;
    // Fixed-step 20 Hz loop with drift correction.
    this.timer = setInterval(() => {
      const now = performance.now();
      acc += now - last;
      last = now;
      let n = 0;
      while (acc >= TICK_MS && n++ < 4) {
        acc -= TICK_MS;
        this.update();
      }
      if (acc > TICK_MS * 4) acc = 0;
    }, TICK_MS / 2);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  addPlayer(ws: WebSocket, requestedName: string | null): void {
    const id = this.nextId++;
    const usedColors = new Set([...this.players.values()].map((p) => p.color));
    const color = COLORS.find((c) => !usedColors.has(c)) ?? COLORS[id % COLORS.length]!;
    const name = (requestedName ?? '').replace(/[^\w \-]/g, '').trim().slice(0, 16) || `Commander ${id}`;
    const [sx, sy, sz] = this.spawn;
    const offset = this.players.size;
    const p: Player = {
      id, name, color, ws,
      x: sx + (offset % 2) * 1.5, y: sy, z: sz + Math.floor(offset / 2) * 1.5, yaw: 0, state: CommanderState.Idle,
      lastPoseAt: Date.now(), sentChunks: new Set(), wantedChunks: [], streamCenter: '',
      editsThisSecond: 0, editWindowStart: Date.now(), beamTarget: null, beamAcc: 0, lastNoticeAt: 0,
      hp: commanderMaxHp('vanguard', this.town.chassisTier), maxHp: commanderMaxHp('vanguard', this.town.chassisTier), chassis: 'vanguard', warhornReadyAt: 0, downed: false, downedAt: 0, lastDamageAt: 0, nextAttackAt: 0,
      cleaveReadyAt: 0, reviveActive: false, reviveProgress: 0,
    };
    if (commanderHitsSolid(this.world.getBlock, p)) { p.x = sx; p.z = sz; }
    this.players.set(id, p);
    this.send(p, {
      t: 'welcome', id, room: this.id, seed: this.world.seed, tickRate: TICK_RATE, spawn: [p.x, p.y, p.z],
      players: [...this.players.values()].map(info), color, name,
      stockpile: { ...this.stockpile }, blueprints: this.blueprints.list(),
      town: this.town.townInfo(), villagers: this.town.villagerInfo(), items: this.town.itemList(),
      harvestMarks: this.town.markList(), orders: this.town.orderList(),
    });
    this.send(p, this.defense.clockMessage());
    if (this.defense.alert) this.send(p, { t: 'bell', alert: true, by: 'the town' });
    this.broadcast({ t: 'playerJoined', player: info(p) }, id);
    this.log(`room ${this.id}: ${name} (#${id}) joined (${this.players.size} online)`);

    ws.on('message', (raw, isBinary) => {
      try {
        if (isBinary) this.onBinary(p, raw as Buffer);
        else this.onJson(p, JSON.parse(raw.toString()) as ClientMessage);
      } catch (err) {
        this.log(`room ${this.id}: bad message from #${id}: ${(err as Error).message}`);
      }
    });
    ws.on('close', () => {
      this.players.delete(id);
      this.broadcast({ t: 'playerLeft', id });
      if (this.players.size === 0) this.emptySince = Date.now();
      this.log(`room ${this.id}: ${name} (#${id}) left (${this.players.size} online)`);
    });
    this.start();
  }

  // ---------------- input ----------------

  private onBinary(p: Player, buf: Buffer): void {
    const ab = toArrayBuffer(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    if (new Uint8Array(ab)[0] !== BinOp.Pose) return;
    const pose = decodePose(ab);
    if (!pose || p.downed) return; // a downed chassis does not move
    // Validate the client-predicted pose: bounded speed and no overlap with solid voxels.
    const now = Date.now();
    const dt = Math.min(1, (now - p.lastPoseAt) / 1000);
    const horiz = Math.hypot(pose.x - p.x, pose.z - p.z);
    const vert = Math.abs(pose.y - p.y);
    const tooFast = horiz > SPRINT_SPEED * 1.6 * dt + 1.0 || vert > TERMINAL_VELOCITY * dt + 1.5;
    if (tooFast || commanderHitsSolid(this.world.getBlock, pose)) {
      this.send(p, { t: 'correct', x: p.x, y: p.y, z: p.z });
      p.lastPoseAt = now;
      return;
    }
    p.x = pose.x; p.y = pose.y; p.z = pose.z;
    p.yaw = pose.yaw;
    p.state = (pose.state | 0) === CommanderState.Downed ? CommanderState.Idle : pose.state | 0;
    p.lastPoseAt = now;
  }

  private onJson(p: Player, msg: ClientMessage): void {
    switch (msg.t) {
      case 'dig':
      case 'place':
        return this.onEdit(p, msg);
      case 'placeBlueprint':
        return this.onPlaceBlueprint(p, msg);
      case 'beam':
        return this.setBeam(p, msg.id === null ? null : Number(msg.id));
      case 'harvest': {
        const a = msg.min, b = msg.max;
        if (!Array.isArray(a) || !Array.isArray(b) || ![...a, ...b].every(Number.isInteger)) return;
        const min: [number, number, number] = [Math.min(a[0]!, b[0]!), Math.min(a[1]!, b[1]!), Math.min(a[2]!, b[2]!)];
        const max: [number, number, number] = [Math.max(a[0]!, b[0]!), Math.max(a[1]!, b[1]!), Math.max(a[2]!, b[2]!)];
        if (max.some((v, i) => v - min[i]! > 15)) return this.notice(p, 'TOWN', 'Harvest areas are limited to 16x16x16.');
        if (Math.hypot(min[0] - p.x, min[2] - p.z) > 48) return;
        this.town.designate(min, max, !!msg.mark, !!msg.mine);
        return;
      }
      case 'craft': {
        if (!isRecipeId(msg.recipe) || !Array.isArray(msg.bench) || !msg.bench.every(Number.isInteger)) return;
        const err = this.town.queueOrder(msg.recipe, msg.bench as [number, number, number]);
        if (err) this.notice(p, 'TOWN', err);
        return;
      }
      case 'cancelOrder':
        this.town.cancelOrder(Number(msg.id));
        return;
      case 'attack': {
        if (this.defense.commanderAttack(p, msg.target === undefined ? undefined : Number(msg.target), Date.now())) this.setBeam(p, null);
        return;
      }
      case 'cleave': {
        const err = this.defense.cleave(p, Date.now());
        if (err) this.notice(p, 'TOWN', err, undefined, true);
        else if (!p.downed) this.send(p, { t: 'cooldown', ability: 'cleave', readyIn: Math.max(0, p.cleaveReadyAt - Date.now()) });
        return;
      }
      case 'warhorn': {
        const r = this.defense.warhorn(p, Date.now());
        if (typeof r === 'string') return this.notice(p, 'TOWN', r, undefined, true);
        if (!r) return;
        this.broadcast({ t: 'warhorn', by: p.id, x: p.x, y: p.y, z: p.z, ids: r });
        this.send(p, { t: 'cooldown', ability: 'warhorn', readyIn: WARHORN.cooldown * 1000 });
        return;
      }
      case 'command':
        return this.onCommand(p, String(msg.text ?? ''));
      case 'bell':
        if (!p.downed) this.defense.setAlert(!this.defense.alert, p.name);
        return;
      case 'chassis': {
        if (!isChassis(msg.chassis) || p.chassis === msg.chassis || p.downed) return;
        // The chassis bay is the Town Hearth or any Rune Forge.
        const h = this.town.hearth;
        const bays = [h, ...[...this.town.stations.values()].filter((s) => s.kind === 'forge').map((s) => s.at)];
        if (!bays.some((b) => Math.hypot(b[0] + 0.5 - p.x, b[2] + 0.5 - p.z) <= CHASSIS_SWAP_RANGE && Math.abs(b[1] - p.y) < 4))
          return this.notice(p, 'TOWN', 'Swap chassis at the Town Hearth or a Rune Forge.', undefined, true);
        p.chassis = msg.chassis;
        this.setMaxHp(p);
        if (p.beamTarget !== null) this.setBeam(p, null);
        this.broadcast({ t: 'chassis', id: p.id, chassis: p.chassis });
        this.log(`room ${this.id}: ${p.name} switched to the ${CHASSIS_INFO[p.chassis].name}`);
        return;
      }
      case 'rally': {
        if (p.downed) return;
        const following = this.defense.rally(p);
        if (following.length === 0 && ![...this.town.villagers.values()].some((v) => v.job === 2))
          this.notice(p, 'TOWN', 'The town has no Footmen yet. Craft a Footman Sword at the workbench.');
        this.broadcast({ t: 'rally', by: p.id, following, point: null });
        return;
      }
      case 'rallyPoint': {
        const x = Number(msg.x), y = Number(msg.y), z = Number(msg.z);
        if (![x, y, z].every(Number.isFinite) || Math.hypot(x - p.x, z - p.z) > 120) return;
        const r = this.defense.rallyPoint(p, x, y, z);
        if (typeof r === 'string') return this.notice(p, 'TOWN', r);
        this.broadcast({ t: 'rally', by: p.id, following: r.ids, point: r.point });
        return;
      }
      case 'revive':
        p.reviveActive = !!msg.active && !p.downed;
        if (!p.reviveActive) p.reviveProgress = 0;
        return;
      case 'debug': {
        if (!DEBUG) return;
        const now = Date.now();
        if (msg.cmd === 'night') this.defense.setTime(0.6199);
        else if (msg.cmd === 'day') this.defense.setTime(0.9999);
        else if (msg.cmd === 'damageSelf') this.defense.damageCommander(p, 40, now);
        else if (msg.cmd === 'grant') { for (const k of ['wood', 'stone', 'iron', 'mana'] as const) this.stockpile[k] += 20; this.broadcast({ t: 'stockpile', stockpile: { ...this.stockpile } }); }
        else if (msg.cmd === 'freezeClock') this.defense.frozen = true;
        else if (msg.cmd === 'raiderHere') this.defense.spawnRaiderNear(p.x, p.y, p.z);
        else if (msg.cmd === 'sword') { const h = this.town.hearth; this.town.dropItem(Item.FOOTMAN_SWORD, h[0] + 1.5, h[1], h[2] + 0.5, true); }
        return;
      }
      case 'cancelBlueprint': {
        const bp = this.blueprints.get(Number(msg.id));
        if (!bp || !this.withinBeamRange(p, bp)) return;
        this.blueprints.remove(bp.id);
        this.town.onScaffoldingChanged(bp.scaffolding);
        this.broadcast({ t: 'blueprintCancelled', id: bp.id });
        this.stopBeamsOn(bp.id);
        return;
      }
    }
  }

  private onEdit(p: Player, msg: Extract<ClientMessage, { t: 'dig' | 'place' }>): void {
    const x = Math.floor(Number(msg.x)), y = Math.floor(Number(msg.y)), z = Math.floor(Number(msg.z));
    if (![x, y, z].every(Number.isFinite)) return;
    const reject = () => this.send(p, { t: 'block', x, y, z, b: this.world.getBlock(x, y, z), by: 0 });

    const now = Date.now();
    if (now - p.editWindowStart > 1000) { p.editWindowStart = now; p.editsThisSecond = 0; }
    if (++p.editsThisSecond > 15) return reject();

    const dist = Math.hypot(x + 0.5 - p.x, y + 0.5 - (p.y + PLAYER_EYE), z + 0.5 - p.z);
    if (dist > REACH + 1.5) return reject();
    const current = this.world.getBlock(x, y, z);

    let next: number;
    let reward: ResourceType | undefined;
    let cost: ResourceType | undefined;
    if (msg.t === 'dig') {
      if (!isDiggable(current)) return reject();
      next = 0;
      reward = DIG_REWARD[current];
    } else {
      const b = Number(msg.b);
      if (!PLACEABLE.includes(b) || !isReplaceable(current)) return reject();
      for (const other of this.players.values()) if (commanderOverlapsCell(other, x, y, z)) return reject();
      if (this.town.villagerOverlaps(x, y, z)) return reject();
      const has = (job: number) => [...this.town.villagers.values()].some((v) => v.job === job);
      if (NEEDS_MASON.includes(b) && !has(Job.MASON)) {
        this.notice(p, 'TOWN', 'Only a town with a Mason can build that. Craft a Mason\'s Chisel at the workbench.', undefined, true);
        return reject();
      }
      if (NEEDS_RUNESMITH.includes(b) && !has(Job.RUNESMITH)) {
        this.notice(p, 'TOWN', 'A Rune Forge needs a Runesmith. A Mason crafts the Runesmith\'s Hammer.', undefined, true);
        return reject();
      }
      cost = BLOCK_COST[b];
      if (cost && this.stockpile[cost] <= 0) {
        this.notice(p, 'INSUFFICIENT_RESOURCES', `Not enough ${cost} to place that block.`, cost, true);
        return reject();
      }
      next = b;
    }
    if (reward) this.stockpile[reward] += p.chassis === 'steward' ? STEWARD_RIG.yieldMult : 1;
    if (cost) this.stockpile[cost]--;
    if (!this.applyBlock(x, y, z, next, p.id)) return reject();
    if (reward || cost) this.broadcast({ t: 'stockpile', stockpile: { ...this.stockpile } });
  }

  private onPlaceBlueprint(p: Player, msg: Extract<ClientMessage, { t: 'placeBlueprint' }>): void {
    const o = msg.origin;
    if (!Array.isArray(o) || o.length !== 3 || !o.every(Number.isInteger)) return this.notice(p, 'BLUEPRINT_REJECTED', 'Invalid origin.');
    const origin: [number, number, number] = [o[0]!, o[1]!, o[2]!];
    if (Math.hypot(origin[0] + 0.5 - p.x, origin[1] - p.y, origin[2] + 0.5 - p.z) > BLUEPRINT_PLACE_RANGE + BLUEPRINT_MAX_HALF)
      return this.notice(p, 'BLUEPRINT_REJECTED', 'Too far away to project that blueprint.');
    const t = this.blueprints.resolveTemplate(msg.presetId, msg.template, msg.rotation);
    if (typeof t === 'string') return this.notice(p, 'BLUEPRINT_REJECTED', t);
    const bp = this.blueprints.place(t, origin, p.id);
    if (typeof bp === 'string') return this.notice(p, 'BLUEPRINT_REJECTED', bp);
    this.log(`room ${this.id}: ${p.name} placed blueprint #${bp.id} "${t.name}" (${t.entries.length} voxels, ${bp.scaffolding.length / 3} scaffolding)`);
    this.town.onScaffoldingChanged(bp.scaffolding);
    this.broadcast({ t: 'blueprintPlaced', blueprint: toWire(bp) });
    this.checkComplete(bp); // a blueprint drawn over matching blocks may already be finished
  }

  // ---------------- build-beam ----------------

  private withinBeamRange(p: Player, bp: ActiveBlueprint): boolean {
    // Distance from the Commander's eye to the blueprint's bounding box.
    const ex = p.x, ey = p.y + PLAYER_EYE, ez = p.z;
    const dx = Math.max(bp.min[0] - ex, 0, ex - bp.max[0]);
    const dy = Math.max(bp.min[1] - ey, 0, ey - bp.max[1]);
    const dz = Math.max(bp.min[2] - ez, 0, ez - bp.max[2]);
    return Math.hypot(dx, dy, dz) <= (p.chassis === 'mason' ? MASON_RIG.beamRange : BEAM_RANGE);
  }

  private setBeam(p: Player, id: number | null): void {
    if (id !== null) {
      const bp = this.blueprints.get(id);
      if (!bp) return;
      if (!this.withinBeamRange(p, bp)) return this.notice(p, 'BEAM_OUT_OF_RANGE', 'Move closer to channel the build-beam.', undefined, true);
    }
    if (p.beamTarget === id) return;
    p.beamTarget = id;
    p.beamAcc = 0;
    this.broadcast({ t: 'beam', by: p.id, id });
  }

  private stopBeamsOn(id: number): void {
    for (const p of this.players.values()) if (p.beamTarget === id) this.setBeam(p, null);
  }

  private updateBeam(p: Player): void {
    if (p.beamTarget === null) return;
    const bp = this.blueprints.get(p.beamTarget);
    if (!bp || !this.withinBeamRange(p, bp)) return this.setBeam(p, null);
    p.beamAcc += (BEAM_RATE * (p.chassis === 'mason' ? MASON_RIG.beamRateMult : 1)) / TICK_RATE;
    while (p.beamAcc >= 1) {
      p.beamAcc -= 1;
      if (!this.buildNext(p, bp)) { p.beamAcc = 0; break; }
      if (!this.blueprints.get(bp.id)) return; // completed
    }
  }

  /** Solidify the lowest unbuilt voxel the town can afford. Returns false if nothing could be built. */
  private buildNext(p: Player, bp: ActiveBlueprint): boolean {
    const lacking = new Set<ResourceType>();
    let occupiedLayer = Infinity; // a layer with a Commander/villager standing in it must finish before going higher
    for (const c of bp.cells) {
      if (c.y > occupiedLayer) break;
      if (this.world.getBlock(c.x, c.y, c.z) === c.block) continue;
      let blocked = this.town.villagerOverlaps(c.x, c.y, c.z);
      for (const other of this.players.values()) if (commanderOverlapsCell(other, c.x, c.y, c.z)) blocked = true;
      if (blocked) { occupiedLayer = c.y; continue; }
      const cost = BLOCK_COST[c.block];
      if (cost && this.stockpile[cost] <= 0) { lacking.add(cost); continue; } // pause this block type only
      if (cost) this.stockpile[cost]--;
      this.applyBlock(c.x, c.y, c.z, c.block, p.id);
      if (cost) this.broadcast({ t: 'stockpile', stockpile: { ...this.stockpile } });
      // Still tell the builder when a block type is paused, even though other types keep going.
      if (lacking.size > 0) this.notice(p, 'INSUFFICIENT_RESOURCES', `Out of ${[...lacking].join(' and ')}: those blocks are paused.`, [...lacking][0], true);
      return true;
    }
    if (occupiedLayer !== Infinity && lacking.size === 0) {
      this.notice(p, 'BEAM_OUT_OF_RANGE', 'Someone is standing in the way of the next layer.', undefined, true);
    } else if (lacking.size > 0) {
      const r = [...lacking].join(' and ');
      this.notice(p, 'INSUFFICIENT_RESOURCES', `Construction paused: the town needs more ${r}.`, [...lacking][0], true);
    }
    return false;
  }

  private checkComplete(bp: ActiveBlueprint): void {
    if (!this.blueprints.get(bp.id) || this.blueprints.remaining(bp) > 0) return;
    this.blueprints.remove(bp.id);
    this.town.onScaffoldingChanged(bp.scaffolding);
    this.broadcast({ t: 'blueprintCompleted', id: bp.id });
    this.log(`room ${this.id}: blueprint #${bp.id} "${bp.template.name}" completed`);
    this.stopBeamsOn(bp.id);
  }

  private notice(p: Player, code: NoticeCode, message: string, resource?: ResourceType, throttle = false): void {
    const now = Date.now();
    if (throttle && now - p.lastNoticeAt < 1000) return;
    p.lastNoticeAt = now;
    this.send(p, { t: 'notice', code, message, ...(resource ? { resource } : {}) });
  }

  // ---------------- simulation tick ----------------

  private update(): void {
    this.tick++;
    const now = Date.now();
    const dt = 1 / TICK_RATE;
    for (const p of this.players.values()) this.updateBeam(p);
    if (this.players.size > 0) {
      this.defense.update(dt, now);
      this.updateRevives(dt, now);
      this.magnet();
      if (now - this.lastSaveAt > AUTOSAVE_MS) { try { this.save(); } catch (e) { this.log(`room ${this.id}: autosave failed: ${(e as Error).message}`); this.lastSaveAt = now; } }
    }
    const entities: EntityState[] = [...this.players.values()].map((p) => ({
      id: p.id, x: p.x, y: p.y, z: p.z, yaw: p.yaw, state: p.downed ? CommanderState.Downed : p.state, hp: p.hp / p.maxHp,
    }));
    const frame = encodeEntities(this.tick, entities);
    // Active simulation bubble: the town only ticks while Commanders are present.
    let villagerFrame: Uint8Array | null = null;
    if (this.players.size > 0) {
      this.town.update(1 / TICK_RATE);
      villagerFrame = encodeVillagers(this.tick, this.town.transforms());
    }
    for (const p of this.players.values()) {
      this.streamChunks(p);
      if (p.ws.readyState !== p.ws.OPEN) continue;
      p.ws.send(frame);
      if (villagerFrame) p.ws.send(villagerFrame);
    }
  }

  /** Max HP follows chassis and the town's Rune-Core tier; current HP keeps its fraction. */
  private setMaxHp(p: Player): void {
    const max = commanderMaxHp(p.chassis, this.town.chassisTier);
    p.hp = p.downed ? 0 : Math.max(1, Math.round((p.hp / p.maxHp) * max));
    p.maxHp = max;
  }

  /** Steward-Rig: loose resources within reach fly into the stockpile. */
  private magnet(): void {
    let changed = false;
    for (const p of this.players.values()) {
      if (p.chassis !== 'steward' || p.downed) continue;
      for (const it of [...this.town.items.values()]) {
        const res = ITEM_RESOURCE[it.item];
        if (!res || Math.hypot(it.x - p.x, it.z - p.z) > STEWARD_RIG.magnetRadius || Math.abs(it.y - p.y) > 3) continue;
        this.town.removeItem(it.id);
        this.stockpile[res]++;
        changed = true;
      }
    }
    if (changed) this.broadcast({ t: 'stockpile', stockpile: { ...this.stockpile } });
  }

  /** Hold-E revives (field or hearth reforge) and the solo / everyone-down hearth fallback. */
  private updateRevives(dt: number, now: number): void {
    const all = [...this.players.values()];
    const downed = all.filter((p) => p.downed);
    if (downed.length === 0) { for (const p of all) p.reviveProgress = 0; return; }
    const h = this.town.hearth;
    for (const p of all) {
      if (p.downed || !p.reviveActive) continue;
      let field = downed.find((d) => Math.hypot(d.x - p.x, d.z - p.z) <= REVIVE.fieldRange && Math.abs(d.y - p.y) < 2.5);
      const atHearth = Math.hypot(h[0] + 0.5 - p.x, h[2] + 0.5 - p.z) <= REVIVE.hearthRange && Math.abs(h[1] - p.y) < 3;
      if (!field && !atHearth) { p.reviveProgress = 0; continue; }
      if (!field && this.stockpile.stone < REVIVE.hearthStoneCost) {
        this.notice(p, 'INSUFFICIENT_RESOURCES', `Reforging at the Hearth costs ${REVIVE.hearthStoneCost} stone.`, 'stone', true);
        p.reviveProgress = 0;
        continue;
      }
      p.reviveProgress += dt;
      if (p.reviveProgress < REVIVE.seconds) continue;
      p.reviveProgress = 0;
      const target = field ?? downed.reduce((a, b) => (a.downedAt <= b.downedAt ? a : b));
      if (!field) { this.stockpile.stone -= REVIVE.hearthStoneCost; this.broadcast({ t: 'stockpile', stockpile: { ...this.stockpile } }); }
      this.revive(target, p.name, !field);
      return;
    }
    // Solo play, or the whole party down: the Hearth recharges them on its own.
    const alone = all.length === 1 || downed.length === all.length;
    if (!alone) return;
    for (const d of downed) if (now - d.downedAt >= REVIVE.soloSeconds * 1000) this.revive(d, 'the Town Hearth', true);
  }

  private revive(p: Player, by: string, atHearth: boolean): void {
    p.downed = false;
    p.hp = Math.round(p.maxHp * REVIVE.reviveHpFraction);
    p.lastDamageAt = Date.now();
    p.state = CommanderState.Idle;
    if (atHearth) {
      const [hx, hy, hz] = this.town.hearth;
      for (const [dx, dz] of [[1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [0, 2], [-2, 0], [0, -2]]) {
        const pose = { x: hx + dx! + 0.5, y: hy, z: hz + dz! + 0.5 };
        for (let dy = 0; dy < 4; dy++) {
          if (!commanderHitsSolid(this.world.getBlock, { ...pose, y: hy + dy })) { p.x = pose.x; p.y = hy + dy; p.z = pose.z; break; }
        }
        if (!commanderHitsSolid(this.world.getBlock, p)) break;
      }
      this.send(p, { t: 'correct', x: p.x, y: p.y, z: p.z });
    }
    p.lastPoseAt = Date.now();
    this.broadcast({ t: 'revived', id: p.id, name: p.name, by, x: p.x, y: p.y, z: p.z, hearth: atHearth });
    this.log(`room ${this.id}: ${p.name} revived by ${by}${atHearth ? ' at the hearth' : ''}`);
  }

  /** Send missing chunks near the Commander (nearest first) and unload ones that left the radius. */
  private streamChunks(p: Player): void {
    const pcx = toChunk(p.x), pcz = toChunk(p.z);
    const center = `${pcx},${pcz}`;
    if (center !== p.streamCenter) {
      p.streamCenter = center;
      p.wantedChunks = chunksAround(pcx, pcz, STREAM_RADIUS).map(([x, y, z]) => chunkKey(x, y, z));
      const keep = STREAM_RADIUS + UNLOAD_MARGIN + 0.5;
      for (const key of p.sentChunks) {
        const [cx, cy, cz] = parseChunkKey(key);
        if ((cx - pcx) ** 2 + (cz - pcz) ** 2 > keep * keep) {
          p.sentChunks.delete(key);
          p.ws.send(encodeChunkUnload(cx, cy, cz));
        }
      }
    }
    let budget = CHUNKS_PER_TICK;
    for (const key of p.wantedChunks) {
      if (budget <= 0 || p.ws.bufferedAmount > MAX_BUFFERED) break;
      if (p.sentChunks.has(key)) continue;
      const [cx, cy, cz] = parseChunkKey(key);
      p.ws.send(this.world.getChunkPacket(cx, cy, cz));
      p.sentChunks.add(key);
      budget--;
    }
  }

  // ---------------- messaging ----------------

  private send(p: Player, msg: ServerMessage): void {
    if (p.ws.readyState === p.ws.OPEN) p.ws.send(JSON.stringify(msg));
  }

  private broadcast(msg: ServerMessage, exceptId = -1): void {
    const json = JSON.stringify(msg);
    for (const p of this.players.values()) if (p.id !== exceptId && p.ws.readyState === p.ws.OPEN) p.ws.send(json);
  }
}

void JOB_NAMES; void Block; void COMMANDER_STATS;
const info = (p: Player): PlayerInfo => ({ id: p.id, name: p.name, color: p.color, chassis: p.chassis });
