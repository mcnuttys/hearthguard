import * as THREE from 'three';
import { CommanderState, TICK_MS, type EntityState, type PlayerInfo } from '@hearthguard/shared';
import { animateCommander, createCommanderMesh, type CommanderMesh } from './commander';

const INTERP_DELAY_MS = 110; // ~2 server ticks of buffering

interface Snapshot { t: number; x: number; y: number; z: number; yaw: number; state: number }

interface Remote {
  info: PlayerInfo;
  mesh: CommanderMesh;
  snaps: Snapshot[];
  lastX: number;
  lastZ: number;
}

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
    mesh.root.visible = false;
    this.group.add(mesh.root);
    this.remotes.set(info.id, { info, mesh, snaps: [], lastX: 0, lastZ: 0 });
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
    const now = performance.now();
    const serverT = tick * TICK_MS;
    const offset = now - serverT;
    // Track the minimum offset, drifting upward slowly so clock skew or a lag spike can't pin it forever.
    this.clockOffset = offset < this.clockOffset ? offset : this.clockOffset + 0.02;
    const t = serverT + this.clockOffset;
    for (const e of entities) {
      const r = this.remotes.get(e.id);
      if (!r) continue;
      r.snaps.push({ t, x: e.x, y: e.y, z: e.z, yaw: e.yaw, state: e.state });
      if (r.snaps.length > 40) r.snaps.shift();
    }
  }

  update(dt: number): void {
    const renderT = performance.now() - INTERP_DELAY_MS;
    for (const r of this.remotes.values()) {
      const s = r.snaps;
      if (s.length === 0) continue;
      let a = s[0]!, b = s[0]!;
      if (renderT >= s[s.length - 1]!.t) {
        a = b = s[s.length - 1]!; // no newer data: hold the latest pose
      } else {
        for (let i = s.length - 1; i > 0; i--) {
          if (s[i - 1]!.t <= renderT) { a = s[i - 1]!; b = s[i]!; break; }
        }
      }
      const k = b.t > a.t ? Math.min(1, Math.max(0, (renderT - a.t) / (b.t - a.t))) : 1;
      const x = a.x + (b.x - a.x) * k, y = a.y + (b.y - a.y) * k, z = a.z + (b.z - a.z) * k;
      const root = r.mesh.root;
      root.visible = true;
      root.position.set(x, y, z);
      root.rotation.y = lerpAngle(a.yaw, b.yaw, k);
      const speed = dt > 0 ? Math.hypot(x - r.lastX, z - r.lastZ) / dt : 0;
      animateCommander(r.mesh, speed, b.state === CommanderState.Airborne, dt);
      r.lastX = x;
      r.lastZ = z;
    }
  }

  positions(): Array<{ id: number; name: string; x: number; y: number; z: number }> {
    return [...this.remotes.values()].map((r) => ({ id: r.info.id, name: r.info.name, ...r.mesh.root.position }));
  }
}
