import type { BlueprintInstance, BlueprintTemplate } from './blueprint';
import { CHUNK_VOLUME } from './constants';
import type { ResourceType, Stockpile } from './resources';
import type { CraftOrder, JobId, RecipeId, TownInfo, VillagerInfo, WorldItem } from './villager';
import type { ChassisId, HitEvent } from './combat';

/**
 * Hybrid protocol.
 *  - Binary frames: first byte is an opcode (BinOp). Used for chunks and high-frequency transforms.
 *  - Text frames: JSON objects with a `t` discriminator. Used for discrete events.
 */
export const enum BinOp {
  /** S->C: [u8 op][3 pad][i32 cx][i32 cy][i32 cz][RLE payload] */
  Chunk = 1,
  /** S->C: [u8 op][3 pad][u32 tick][f32 * 7 * n : id,x,y,z,yaw,state,hpFraction] */
  Entities = 2,
  /** S->C: [u8 op][3 pad][i32 cx][i32 cy][i32 cz] */
  ChunkUnload = 3,
  /** S->C (MSG_VILLAGER_TICK): [u8 op][3 pad][u32 tick][f32 * 9 * n : id,x,y,z,yaw,job,state,carried,hpFraction]
   *  Carries villagers and raiders (job RAIDER). */
  Villagers = 4,
  /** C->S: [u8 op][3 pad][f32 x,y,z,yaw,state] */
  Pose = 10,
}

export const ENTITY_STRIDE = 7;
export const VILLAGER_STRIDE = 9;

export interface VillagerTransform {
  id: number; x: number; y: number; z: number; yaw: number; job: number; state: number; carried: number; hp: number;
}

export function encodeVillagers(tick: number, vs: readonly VillagerTransform[]): Uint8Array {
  const buf = new ArrayBuffer(8 + vs.length * VILLAGER_STRIDE * 4);
  const dv = new DataView(buf);
  dv.setUint8(0, BinOp.Villagers);
  dv.setUint32(4, tick >>> 0, true);
  const f = new Float32Array(buf, 8);
  vs.forEach((v, i) => f.set([v.id, v.x, v.y, v.z, v.yaw, v.job, v.state, v.carried, v.hp], i * VILLAGER_STRIDE));
  return new Uint8Array(buf);
}

export function decodeVillagers(buf: ArrayBuffer): { tick: number; villagers: VillagerTransform[] } {
  const dv = new DataView(buf);
  const f = new Float32Array(buf, 8, (buf.byteLength - 8) / 4);
  const villagers: VillagerTransform[] = [];
  for (let i = 0; i + VILLAGER_STRIDE <= f.length; i += VILLAGER_STRIDE)
    villagers.push({ id: f[i]!, x: f[i + 1]!, y: f[i + 2]!, z: f[i + 3]!, yaw: f[i + 4]!, job: f[i + 5]!, state: f[i + 6]!, carried: f[i + 7]!, hp: f[i + 8]! });
  return { tick: dv.getUint32(4, true), villagers };
}

// ---------- RLE chunk codec ----------

/** Run-length encode a 16^3 chunk as [id u8, runLength u16 LE] triples. */
export function rleEncode(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(CHUNK_VOLUME * 3);
  let o = 0;
  let i = 0;
  while (i < data.length) {
    const id = data[i]!;
    let run = 1;
    while (i + run < data.length && data[i + run] === id && run < 0xffff) run++;
    out[o++] = id;
    out[o++] = run & 0xff;
    out[o++] = run >> 8;
    i += run;
  }
  return out.slice(0, o);
}

export function rleDecode(src: Uint8Array, out: Uint8Array = new Uint8Array(CHUNK_VOLUME)): Uint8Array {
  let o = 0;
  for (let i = 0; i + 2 < src.length; i += 3) {
    const id = src[i]!;
    const run = src[i + 1]! | (src[i + 2]! << 8);
    if (o + run > out.length) throw new Error('RLE overflow');
    out.fill(id, o, o + run);
    o += run;
  }
  if (o !== out.length) throw new Error(`RLE underflow: ${o}/${out.length}`);
  return out;
}

// ---------- Binary frames ----------

export function encodeChunkPacket(cx: number, cy: number, cz: number, rle: Uint8Array): Uint8Array {
  const buf = new Uint8Array(16 + rle.length);
  const dv = new DataView(buf.buffer);
  dv.setUint8(0, BinOp.Chunk);
  dv.setInt32(4, cx, true);
  dv.setInt32(8, cy, true);
  dv.setInt32(12, cz, true);
  buf.set(rle, 16);
  return buf;
}

export function decodeChunkPacket(buf: ArrayBuffer): { cx: number; cy: number; cz: number; data: Uint8Array } {
  const dv = new DataView(buf);
  return {
    cx: dv.getInt32(4, true),
    cy: dv.getInt32(8, true),
    cz: dv.getInt32(12, true),
    data: rleDecode(new Uint8Array(buf, 16)),
  };
}

export function encodeChunkUnload(cx: number, cy: number, cz: number): Uint8Array {
  const buf = new Uint8Array(16);
  const dv = new DataView(buf.buffer);
  dv.setUint8(0, BinOp.ChunkUnload);
  dv.setInt32(4, cx, true);
  dv.setInt32(8, cy, true);
  dv.setInt32(12, cz, true);
  return buf;
}

export function decodeChunkUnload(buf: ArrayBuffer): [number, number, number] {
  const dv = new DataView(buf);
  return [dv.getInt32(4, true), dv.getInt32(8, true), dv.getInt32(12, true)];
}

export interface EntityState {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  state: number;
  /** HP as a fraction of max (0..1). */
  hp: number;
}

export function encodeEntities(tick: number, entities: readonly EntityState[]): Uint8Array {
  const buf = new ArrayBuffer(8 + entities.length * ENTITY_STRIDE * 4);
  const dv = new DataView(buf);
  dv.setUint8(0, BinOp.Entities);
  dv.setUint32(4, tick >>> 0, true);
  const f = new Float32Array(buf, 8);
  entities.forEach((e, i) => {
    f.set([e.id, e.x, e.y, e.z, e.yaw, e.state, e.hp], i * ENTITY_STRIDE);
  });
  return new Uint8Array(buf);
}

export function decodeEntities(buf: ArrayBuffer): { tick: number; entities: EntityState[] } {
  const dv = new DataView(buf);
  const tick = dv.getUint32(4, true);
  const f = new Float32Array(buf, 8, (buf.byteLength - 8) / 4);
  const entities: EntityState[] = [];
  for (let i = 0; i + ENTITY_STRIDE <= f.length; i += ENTITY_STRIDE)
    entities.push({ id: f[i]!, x: f[i + 1]!, y: f[i + 2]!, z: f[i + 3]!, yaw: f[i + 4]!, state: f[i + 5]!, hp: f[i + 6]! });
  return { tick, entities };
}

export function encodePose(x: number, y: number, z: number, yaw: number, state: number): Uint8Array {
  const buf = new ArrayBuffer(4 + 5 * 4);
  new DataView(buf).setUint8(0, BinOp.Pose);
  new Float32Array(buf, 4).set([x, y, z, yaw, state]);
  return new Uint8Array(buf);
}

export function decodePose(buf: ArrayBuffer): { x: number; y: number; z: number; yaw: number; state: number } | null {
  if (buf.byteLength !== 24) return null;
  const f = new Float32Array(buf, 4, 5);
  const [x, y, z, yaw, state] = [f[0]!, f[1]!, f[2]!, f[3]!, f[4]!];
  if (![x, y, z, yaw, state].every(Number.isFinite)) return null;
  return { x, y, z, yaw, state };
}

// ---------- JSON frames ----------

export interface PlayerInfo {
  id: number;
  name: string;
  color: number;
  chassis: ChassisId;
}

export type ServerMessage =
  | {
      t: 'welcome'; id: number; room: string; seed: number; tickRate: number; spawn: [number, number, number];
      players: PlayerInfo[]; color: number; name: string; stockpile: Stockpile; blueprints: BlueprintInstance[];
      town: TownInfo; villagers: VillagerInfo[]; items: WorldItem[]; harvestMarks: number[]; orders: CraftOrder[];
    }
  | { t: 'villagerSpawned'; villager: VillagerInfo }
  | { t: 'villagerPromoted'; id: number; job: JobId; name: string }
  | { t: 'items'; added: WorldItem[]; removed: number[] }
  /** Flattened [x,y,z,...] cells newly marked / unmarked for harvest. */
  | { t: 'harvestMarks'; added: number[]; removed: number[] }
  | { t: 'orders'; orders: CraftOrder[] }
  | { t: 'town'; town: TownInfo }
  /** Day/night clock: time of day 0..1 (0 = dawn), seconds per full day, and whether it is night. */
  | { t: 'clock'; time: number; dayLength: number; night: boolean; day: number }
  | { t: 'bell'; alert: boolean; by: string }
  | { t: 'raid'; count: number; day: number }
  | { t: 'raidOver'; defeated: number; fled: number }
  | { t: 'hits'; hits: HitEvent[] }
  | { t: 'villagerDied'; id: number; name: string }
  | { t: 'downed'; id: number; name: string }
  | { t: 'revived'; id: number; name: string; by: string; x: number; y: number; z: number; hearth: boolean }
  | { t: 'chassis'; id: number; chassis: ChassisId }
  | { t: 'rally'; by: number; following: number[]; point: [number, number, number] | null }
  | { t: 'cooldown'; ability: 'cleave' | 'warhorn'; readyIn: number }
  | { t: 'warhorn'; by: number; x: number; y: number; z: number; ids: number[] }
  | { t: 'saved'; ok: boolean; message: string }
  | { t: 'reload'; message: string }
  | { t: 'stockpile'; stockpile: Stockpile }
  | { t: 'blueprintPlaced'; blueprint: BlueprintInstance }
  | { t: 'blueprintCompleted'; id: number }
  | { t: 'blueprintCancelled'; id: number }
  /** A Commander started (id) or stopped (null) channelling its build-beam. */
  | { t: 'beam'; by: number; id: number | null }
  | { t: 'notice'; code: NoticeCode; message: string; resource?: ResourceType }
  | { t: 'playerJoined'; player: PlayerInfo }
  | { t: 'playerLeft'; id: number }
  | { t: 'block'; x: number; y: number; z: number; b: number; by: number }
  | { t: 'correct'; x: number; y: number; z: number }
  | { t: 'error'; message: string };

export type ClientMessage =
  | { t: 'dig'; x: number; y: number; z: number }
  | { t: 'place'; x: number; y: number; z: number; b: number }
  /** Either presetId (+ rotation) or a full custom template. */
  | { t: 'placeBlueprint'; presetId?: string; template?: BlueprintTemplate; rotation: number; origin: [number, number, number] }
  | { t: 'beam'; id: number | null }
  | { t: 'cancelBlueprint'; id: number }
  /** Mark (or unmark) harvestable blocks in a box; a single log marks its whole tree. */
  | { t: 'harvest'; min: [number, number, number]; max: [number, number, number]; mark: boolean; mine?: boolean }
  | { t: 'craft'; recipe: RecipeId; bench: [number, number, number] }
  | { t: 'cancelOrder'; id: number }
  /** Melee strike: a specific raider (target) or the nearest one in front. */
  | { t: 'attack'; target?: number }
  | { t: 'cleave' }
  | { t: 'warhorn' }
  /** Chat-style room commands: /save, /load. */
  | { t: 'command'; text: string }
  | { t: 'bell' }
  | { t: 'chassis'; chassis: ChassisId }
  /** Toggle nearby Footmen following this Commander. */
  | { t: 'rally' }
  /** Send this Commander's Footmen (or all Footmen) to hold a point. */
  | { t: 'rallyPoint'; x: number; y: number; z: number }
  /** Hold E near a downed ally (field revive) or at the Town Hearth (reforge, 10 stone). */
  | { t: 'revive'; active: boolean }
  /** Only honoured when the server runs with HEARTHGUARD_DEBUG=1 (used by automated tests). */
  | { t: 'debug'; cmd: 'night' | 'day' | 'damageSelf' | 'sword' | 'raiderHere' | 'freezeClock' | 'grant' };

export type NoticeCode = 'INSUFFICIENT_RESOURCES' | 'BLUEPRINT_REJECTED' | 'BEAM_OUT_OF_RANGE' | 'TOWN';

/** Room ids: lowercase letters, digits, '-' and '_' (1-32 chars). */
export function sanitizeRoom(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const r = raw.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
  return r.length > 0 ? r : null;
}

export function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength
    ? (u8.buffer as ArrayBuffer)
    : (u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer);
}
