import * as THREE from 'three';
import { CommanderState, TICK_MS, type EntityState, type PlayerInfo } from '@hearthguard/shared';
import { animateCommander, createCommanderMesh, setChassis, type CommanderMesh } from './commander';

const INTERP_DELAY_MS = 110; // ~2 server ticks of buffering

interface Snapshot { tick: number; x: number; y: number; z: number; yaw: number; state: number; hp: number }

interface Remote {
  info: PlayerInfo;
  mesh: CommanderMesh;
  snaps: Snapshot[];
  lastX: number;
  lastZ: number;
  hp: number;
  downed: boolean;
}

export interface CommanderView { id: number; name: string; color: number; chassis: string; hp: number; downed: boolean; x: number; y: number; z: number }

const lerpAngle = (a: number, b: number, t: number) => {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};

/**
 * Other players' Commanders. Snapshots are stamped with the server tick mapped onto the local clock
 * (using the smallest observed arrival offset, so network jitter does not shift them), then rendered
 * INTERP_DELAY_MS in the past with linear interpolation between the two bracketing snapshots.
 */
export class RemoteCommanders {
  readonly group = new THREE.Group();
  private readonly remotes = new Map<number, Remote>();
  private clockOffset = Infinity;

  constructor(private readonly selfId: () => number) {}

  add(info: PlayerInfo): void {
    if (info.id === this.selfId() || this.remotes.has(info.id)) return;
    const mesh = createCommanderMesh(info.color, info.name);
    setChassis(mesh, info.chassis);
    mesh.root.visible = false;
    this.group.add(mesh.root);
    this.remotes.set(info.id, { info, mesh, snaps: [], lastX: 0, lastZ: 0, hp: 1, downed: false });
  }

  remove(id: number): void {
    const r = this.remotes.get(id);
    if (!r) return;
    this.group.remove(r.mesh.root);
    this.remotes.delete(id);
  }

  list(): PlayerInfo[] {
    return [...this.remotes.values()].map((r) => r.info);
  }

  ingest(tick: number, entities: EntityState[]): void {
    // Track the minimum arrival offset, drifting upward slowly so clock skew or a lag spike can't pin it forever.
    // Snapshots keep their tick and are timed at render, so an offset correction never reorders the buffer.
    const offset = performance.now() - tick * TICK_MS;
    this.clockOffset = offset < this.clockOffset ? offset : this.clockOffset + 0.02;
    for (const e of entities) {
      const r = this.remotes.get(e.id);
      if (!r) continue;
      if (r.snaps.length && r.snaps[r.snaps.length - 1]!.tick >= tick) continue;
      r.snaps.push({ tick, x: e.x, y: e.y, z: e.z, yaw: e.yaw, state: e.state, hp: e.hp });
      if (r.snaps.length > 40) r.snaps.shift();
    }
  }

  update(dt: number): void {
    const renderT = (performance.now() - INTERP_DELAY_MS - this.clockOffset) / TICK_MS;
    for (const r of this.remotes.values()) {
      const s = r.snaps;
      if (s.length === 0) continue;
      let a = s[0]!, b = s[0]!;
      if (renderT >= s[s.length - 1]!.tick) {
        a = b = s[s.length - 1]!; // no newer data: hold the latest pose
      } else {
        for (let i = s.length - 1; i > 0; i--) {
          if (s[i - 1]!.tick <= renderT) { a = s[i - 1]!; b = s[i]!; break; }
        }
      }
      const k = b.tick > a.tick ? Math.min(1, Math.max(0, (renderT - a.tick) / (b.tick - a.tick))) : 1;
      const x = a.x + (b.x - a.x) * k, y = a.y + (b.y - a.y) * k, z = a.z + (b.z - a.z) * k;
      const root = r.mesh.root;
      root.visible = true;
      root.position.set(x, y, z);
      root.rotation.y = lerpAngle(a.yaw, b.yaw, k);
      const speed = dt > 0 ? Math.hypot(x - r.lastX, z - r.lastZ) / dt : 0;
      r.hp = b.hp;
      r.downed = b.state === CommanderState.Downed;
      r.mesh.downed = r.downed;
      animateCommander(r.mesh, r.downed ? 0 : speed, b.state === CommanderState.Airborne, dt);
      r.lastX = x;
      r.lastZ = z;
    }
  }

  setChassis(id: number, chassis: PlayerInfo['chassis']): void {
    const r = this.remotes.get(id);
    if (!r) return;
    r.info.chassis = chassis;
    setChassis(r.mesh, chassis);
  }

  position(id: number): THREE.Vector3 | null {
    return this.remotes.get(id)?.mesh.root.position ?? null;
  }

  swing(id: number): void {
    const r = this.remotes.get(id);
    if (r) r.mesh.attackT = 0.35;
  }

  views(): CommanderView[] {
    return [...this.remotes.values()].filter((r) => r.mesh.root.visible).map((r) => ({
      id: r.info.id, name: r.info.name, color: r.info.color, chassis: r.info.chassis, hp: r.hp, downed: r.downed, ...r.mesh.root.position,
    }));
  }

  positions(): Array<{ id: number; name: string; x: number; y: number; z: number }> {
    return [...this.remotes.values()].map((r) => ({ id: r.info.id, name: r.info.name, ...r.mesh.root.position }));
  }
}
