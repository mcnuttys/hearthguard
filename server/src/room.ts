import type { WebSocket } from 'ws';
import {
  CHUNKS_PER_TICK, CommanderState, MAX_PLAYERS_PER_ROOM, PLACEABLE, PLAYER_EYE, REACH, SPRINT_SPEED, STREAM_RADIUS,
  TERMINAL_VELOCITY, TICK_MS, TICK_RATE, UNLOAD_MARGIN, BinOp, chunkKey, chunksAround, commanderHitsSolid, commanderOverlapsCell,
  decodePose, encodeChunkUnload, encodeEntities, hashString, isDiggable, isReplaceable, parseChunkKey, toArrayBuffer, toChunk,
  BEAM_RANGE, BEAM_RATE, BLOCK_COST, BLUEPRINT_PLACE_RANGE, DIG_REWARD, STARTING_STOCKPILE,
  type ClientMessage, type EntityState, type NoticeCode, type PlayerInfo, type ResourceType, type ServerMessage, type Stockpile,
} from '@hearthguard/shared';
import { BlueprintManager, toWire, type ActiveBlueprint } from './blueprints';
import { ServerWorld } from './world';

const BLUEPRINT_MAX_HALF = 12;
const COLORS = [0x4fc3f7, 0xffb74d, 0xba68c8, 0x81c784];
const MAX_BUFFERED = 2 * 1024 * 1024;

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
}

export class Room {
  readonly world: ServerWorld;
  readonly blueprints: BlueprintManager;
  private readonly stockpile: Stockpile = { ...STARTING_STOCKPILE };
  private readonly players = new Map<number, Player>();
  private nextId = 1;
  private tick = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly spawn: [number, number, number];
  emptySince = Date.now();

  constructor(readonly id: string, private readonly log: (msg: string) => void) {
    this.world = new ServerWorld(hashString(`hearthguard:${id}`));
    this.spawn = this.world.findSpawn();
    this.blueprints = new BlueprintManager(this.world);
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
    };
    if (commanderHitsSolid(this.world.getBlock, p)) { p.x = sx; p.z = sz; }
    this.players.set(id, p);
    this.send(p, {
      t: 'welcome', id, room: this.id, seed: this.world.seed, tickRate: TICK_RATE, spawn: [p.x, p.y, p.z],
      players: [...this.players.values()].map(info), color, name,
      stockpile: { ...this.stockpile }, blueprints: this.blueprints.list(),
    });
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
    if (!pose) return;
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
    p.state = pose.state | 0;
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
      case 'cancelBlueprint': {
        const bp = this.blueprints.get(Number(msg.id));
        if (!bp || !this.withinBeamRange(p, bp)) return;
        this.blueprints.remove(bp.id);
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
      cost = BLOCK_COST[b];
      if (cost && this.stockpile[cost] <= 0) {
        this.notice(p, 'INSUFFICIENT_RESOURCES', `Not enough ${cost} to place that block.`, cost, true);
        return reject();
      }
      next = b;
    }
    if (!this.world.setBlock(x, y, z, next)) return reject();
    if (reward) this.stockpile[reward]++;
    if (cost) this.stockpile[cost]--;
    if (reward || cost) this.broadcast({ t: 'stockpile', stockpile: { ...this.stockpile } });
    this.broadcast({ t: 'block', x, y, z, b: next, by: p.id });
    const bp = this.blueprints.ownerOfCell(x, y, z);
    if (bp) this.checkComplete(bp);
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
    return Math.hypot(dx, dy, dz) <= BEAM_RANGE;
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
    p.beamAcc += BEAM_RATE / TICK_RATE;
    while (p.beamAcc >= 1) {
      p.beamAcc -= 1;
      if (!this.buildNext(p, bp)) { p.beamAcc = 0; break; }
      if (!this.blueprints.get(bp.id)) return; // completed
    }
  }

  /** Solidify the lowest unbuilt voxel the town can afford. Returns false if nothing could be built. */
  private buildNext(p: Player, bp: ActiveBlueprint): boolean {
    const lacking = new Set<ResourceType>();
    for (const c of bp.cells) {
      if (this.world.getBlock(c.x, c.y, c.z) === c.block) continue;
      let blocked = false;
      for (const other of this.players.values()) if (commanderOverlapsCell(other, c.x, c.y, c.z)) blocked = true;
      if (blocked) continue;
      const cost = BLOCK_COST[c.block];
      if (cost && this.stockpile[cost] <= 0) { lacking.add(cost); continue; } // pause this block type only
      this.world.setBlock(c.x, c.y, c.z, c.block);
      if (cost) this.stockpile[cost]--;
      this.broadcast({ t: 'block', x: c.x, y: c.y, z: c.z, b: c.block, by: p.id });
      if (cost) this.broadcast({ t: 'stockpile', stockpile: { ...this.stockpile } });
      this.checkComplete(bp);
      return true;
    }
    if (lacking.size > 0) {
      const r = [...lacking].join(' and ');
      this.notice(p, 'INSUFFICIENT_RESOURCES', `Construction paused: the town needs more ${r}.`, [...lacking][0], true);
    }
    return false;
  }

  private checkComplete(bp: ActiveBlueprint): void {
    if (!this.blueprints.get(bp.id) || this.blueprints.remaining(bp) > 0) return;
    this.blueprints.remove(bp.id);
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
    const entities: EntityState[] = [...this.players.values()].map((p) => ({ id: p.id, x: p.x, y: p.y, z: p.z, yaw: p.yaw, state: p.state }));
    const frame = encodeEntities(this.tick, entities);
    for (const p of this.players.values()) this.updateBeam(p);
    for (const p of this.players.values()) {
      this.streamChunks(p);
      if (p.ws.readyState === p.ws.OPEN) p.ws.send(frame);
    }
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

const info = (p: Player): PlayerInfo => ({ id: p.id, name: p.name, color: p.color });
