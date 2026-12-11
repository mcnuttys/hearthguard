import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { addVoxelGrain } from './voxelGrain';
import { Item, JOB_NAMES, Job, TICK_MS, VillagerState, type VillagerInfo, type VillagerTransform } from '@hearthguard/shared';

const INTERP_DELAY_MS = 110;
const CAPACITY = 256;

interface Snap { tick: number; x: number; y: number; z: number; yaw: number; job: number; state: number; carried: number; hp: number }
interface V {
  info: VillagerInfo;
  snaps: Snap[];
  pos: THREE.Vector3;
  yaw: number;
  job: number;
  state: number;
  carried: number;
  hp: number;
  phase: number;
  speed: number;
  label: THREE.Sprite | null;
  /** Last server tick this unit appeared in (raiders vanish from frames when killed or at dawn). */
  seen: number;
}

export interface UnitView { id: number; job: number; state: number; hp: number; pos: THREE.Vector3; name: string }

const SKIN = [0xf1c9a5, 0xe0ac83, 0xc68863, 0x9b6a4b];
const TUNIC: Record<number, number> = {
  [Job.WORKER]: 0x8b6d3f, [Job.CARPENTER]: 0x3f6e8c, [Job.FOOTMAN]: 0x6e7884, [Job.RAIDER]: 0x5b4a2e,
  [Job.MASON]: 0x8d8f94, [Job.RUNESMITH]: 0x4b3a6b, [Job.KNIGHT]: 0xc3cbd4, [Job.ARCHER]: 0x3d6b3a,
};
const GOBLIN_SKIN = 0x6fa04a;
const ITEM_COLOR: Record<number, number> = {
  [Item.LOG]: 0x7a5130, [Item.STONE]: 0x9a948c, [Item.PLANK]: 0xc8955a, [Item.CARPENTER_SAW]: 0xc9ccd6, [Item.FOOTMAN_SWORD]: 0xd8dce6,
  [Item.IRON]: 0x9a7f6a, [Item.MANA_SHARD]: 0x5fe8ff,
};

type PartName = 'legL' | 'legR' | 'bootL' | 'bootR' | 'collar' | 'mouth' | 'buckle' | 'body' | 'belt' | 'apron' | 'armL' | 'armR' | 'handL' | 'handR' | 'head' | 'eyes' | 'blush' | 'hair'
  | 'brim' | 'crown' | 'cap' | 'plume' | 'carry' | 'saw' | 'sword' | 'shield' | 'ears' | 'club' | 'bow' | 'hammer';
interface PartDef { geo: THREE.BufferGeometry; pivot: [number, number, number]; offset: [number, number, number] }

/** Soft-cornered box: the chunky, hand-carved look comes mostly from these rounded edges. */
const rb = (w: number, h: number, d: number, r = 0.05) => new RoundedBoxGeometry(w, h, d, 1, Math.min(r * 0.3, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001));
const merged = (...parts: THREE.BufferGeometry[]) => mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)))!;

// Big-headed, short-legged proportions (feet at y=0, facing +Z): legs 0.26, body 0.4, head 0.52.
const ARM_Y = 0.62;
const PARTS: Record<PartName, PartDef> = {
  legL: { geo: rb(0.17, 0.27, 0.19, 0.05), pivot: [-0.105, 0.27, 0], offset: [0, -0.135, 0] },
  legR: { geo: rb(0.17, 0.27, 0.19, 0.05), pivot: [0.105, 0.27, 0], offset: [0, -0.135, 0] },
  bootL: { geo: rb(0.19, 0.1, 0.24, 0.035), pivot: [-0.105, 0.27, 0], offset: [0, -0.22, 0.02] },
  bootR: { geo: rb(0.19, 0.1, 0.24, 0.035), pivot: [0.105, 0.27, 0], offset: [0, -0.22, 0.02] },
  collar: { geo: rb(0.32, 0.06, 0.3, 0.025), pivot: [0, 0.675, 0], offset: [0, 0, 0] },
  mouth: { geo: new THREE.BoxGeometry(0.09, 0.025, 0.02), pivot: [0, 0.83, 0.258], offset: [0, 0, 0] },
  buckle: { geo: rb(0.09, 0.07, 0.03, 0.01), pivot: [0, 0.32, 0.18], offset: [0, 0, 0] },
  body: { geo: rb(0.46, 0.42, 0.34, 0.08), pivot: [0, 0.46, 0], offset: [0, 0, 0] },
  belt: { geo: rb(0.48, 0.07, 0.36, 0.03), pivot: [0, 0.32, 0], offset: [0, 0, 0] },
  apron: { geo: rb(0.36, 0.34, 0.05, 0.02), pivot: [0, 0.43, 0.17], offset: [0, 0, 0] },
  armL: { geo: rb(0.12, 0.28, 0.14, 0.05), pivot: [-0.3, ARM_Y, 0], offset: [0, -0.12, 0] },
  armR: { geo: rb(0.12, 0.28, 0.14, 0.05), pivot: [0.3, ARM_Y, 0], offset: [0, -0.12, 0] },
  handL: { geo: rb(0.12, 0.1, 0.13, 0.045), pivot: [-0.3, ARM_Y, 0], offset: [0, -0.3, 0] },
  handR: { geo: rb(0.12, 0.1, 0.13, 0.045), pivot: [0.3, ARM_Y, 0], offset: [0, -0.3, 0] },
  head: { geo: rb(0.58, 0.52, 0.52, 0.12), pivot: [0, 0.93, 0], offset: [0, 0, 0] },
  eyes: { geo: merged(rb(0.07, 0.11, 0.03, 0.015).translate(-0.12, 0, 0), rb(0.07, 0.11, 0.03, 0.015).translate(0.12, 0, 0)), pivot: [0, 0.95, 0.257], offset: [0, 0, 0] },
  blush: { geo: merged(new THREE.BoxGeometry(0.09, 0.04, 0.02).translate(-0.19, 0, 0), new THREE.BoxGeometry(0.09, 0.04, 0.02).translate(0.19, 0, 0)), pivot: [0, 0.86, 0.255], offset: [0, 0, 0] },
  hair: {
    geo: merged(rb(0.62, 0.15, 0.56, 0.06).translate(0, 1.18, -0.01), rb(0.61, 0.36, 0.13, 0.05).translate(0, 1.02, -0.22), rb(0.6, 0.09, 0.1, 0.04).translate(0, 1.13, 0.235)),
    pivot: [0, 0, 0], offset: [0, 0, 0],
  },
  brim: { geo: rb(0.84, 0.05, 0.8, 0.025), pivot: [0, 1.22, 0], offset: [0, 0, 0] },
  crown: { geo: rb(0.48, 0.2, 0.46, 0.06), pivot: [0, 1.33, 0], offset: [0, 0, 0] },
  cap: { geo: rb(0.64, 0.2, 0.6, 0.09), pivot: [0, 1.2, -0.01], offset: [0, 0, 0] },
  plume: { geo: rb(0.07, 0.22, 0.34, 0.03), pivot: [0, 1.36, -0.04], offset: [0, 0, 0] },
  carry: { geo: rb(0.36, 0.3, 0.36, 0.05), pivot: [0, 1.62, 0], offset: [0, 0, 0] },
  saw: { geo: merged(new THREE.BoxGeometry(0.03, 0.12, 0.36).translate(0, 0, 0.24), rb(0.06, 0.1, 0.1, 0.02)), pivot: [0.3, ARM_Y, 0], offset: [0, -0.3, 0.02] },
  sword: { geo: merged(rb(0.05, 0.08, 0.5, 0.02).translate(0, 0, 0.3), new THREE.BoxGeometry(0.2, 0.05, 0.05).translate(0, 0, 0.06)), pivot: [0.3, ARM_Y, 0], offset: [0, -0.3, 0] },
  shield: { geo: rb(0.07, 0.44, 0.38, 0.04), pivot: [-0.3, ARM_Y, 0], offset: [-0.09, -0.24, 0.06] },
  ears: { geo: merged(rb(0.24, 0.09, 0.06, 0.02).translate(-0.37, 0.04, 0), rb(0.24, 0.09, 0.06, 0.02).translate(0.37, 0.04, 0)), pivot: [0, 0.97, -0.02], offset: [0, 0, 0] },
  club: { geo: merged(rb(0.06, 0.06, 0.3, 0.02).translate(0, 0, 0.12), rb(0.13, 0.13, 0.2, 0.05).translate(0, 0, 0.34)), pivot: [0.3, ARM_Y, 0], offset: [0, -0.3, 0] },
  bow: { geo: rb(0.05, 0.72, 0.07, 0.02), pivot: [-0.3, ARM_Y, 0], offset: [-0.02, -0.3, 0.12] },
  hammer: { geo: merged(rb(0.045, 0.045, 0.34, 0.015).translate(0, 0, 0.16), rb(0.18, 0.13, 0.13, 0.03).translate(0, 0, 0.34)), pivot: [0.3, ARM_Y, 0], offset: [0, -0.3, 0] },
};
const HAIR = [0x5a3a22, 0x2e2018, 0xc8913f, 0xa0522d, 0x8f8a84, 0xe0c070, 0x6b3a1f];

/** Villagers drawn with one InstancedMesh per body part; job-coloured tunics, hats and props. */
export class VillagerRenderer {
  readonly group = new THREE.Group();
  private readonly villagers = new Map<number, V>();
  private readonly meshes = {} as Record<PartName, THREE.InstancedMesh>;
  private clockOffset = Infinity;
  private readonly m = new THREE.Matrix4();
  private readonly root = new THREE.Matrix4();
  private readonly tmp = new THREE.Matrix4();
  private readonly color = new THREE.Color();

  constructor() {
    for (const [name, def] of Object.entries(PARTS) as Array<[PartName, PartDef]>) {
      const mat = addVoxelGrain(new THREE.MeshLambertMaterial({ color: 0xffffff }), 0.0625, 0.12);
      const mesh = new THREE.InstancedMesh(def.geo, mat, CAPACITY);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 3), 3);
      mesh.count = 0;
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      this.meshes[name] = mesh;
      this.group.add(mesh);
    }
  }

  add(info: VillagerInfo): void {
    if (this.villagers.has(info.id)) return;
    const label = info.job === Job.RAIDER ? null : makeLabel(info.name, info.job);
    if (label) this.group.add(label);
    this.villagers.set(info.id, { info, snaps: [], pos: new THREE.Vector3(), yaw: 0, job: info.job, state: 0, carried: 0, hp: 1, phase: info.id, speed: 0, label, seen: 0 });
  }

  remove(id: number): void {
    const v = this.villagers.get(id);
    if (!v) return;
    if (v.label) this.group.remove(v.label);
    this.villagers.delete(id);
  }

  promote(id: number, job: number): void {
    const v = this.villagers.get(id);
    if (!v) return;
    v.info.job = job as VillagerInfo['job'];
    if (v.label) this.group.remove(v.label);
    v.label = makeLabel(v.info.name, job);
    this.group.add(v.label);
  }

  /** Live view of every unit (villagers and raiders) for health bars and the tactical map. */
  units(): UnitView[] {
    const out: UnitView[] = [];
    for (const v of this.villagers.values()) if (v.snaps.length) out.push({ id: v.info.id, job: v.job, state: v.state, hp: v.hp, pos: v.pos, name: v.info.name });
    return out;
  }

  get raiderCount(): number {
    let n = 0;
    for (const v of this.villagers.values()) if (v.job === Job.RAIDER) n++;
    return n;
  }

  ingest(tick: number, list: VillagerTransform[]): void {
    // Map server ticks onto the local clock using the smallest observed arrival offset. Snapshots keep their
    // tick and are timed at render, so a later offset correction shifts the whole buffer together (no jumps).
    const offset = performance.now() - tick * TICK_MS;
    this.clockOffset = offset < this.clockOffset ? offset : this.clockOffset + 0.02;
    for (const s of list) {
      let v = this.villagers.get(s.id);
      if (!v && s.job === Job.RAIDER) { this.add({ id: s.id, name: 'Goblin', job: Job.RAIDER }); v = this.villagers.get(s.id); }
      if (!v) continue;
      v.seen = tick;
      if (v.snaps.length && v.snaps[v.snaps.length - 1]!.tick >= tick) continue;
      v.snaps.push({ tick, ...s });
      if (v.snaps.length > 30) v.snaps.shift();
    }
    // Raiders are not announced individually: drop any that stopped appearing (killed or fled at dawn).
    for (const v of [...this.villagers.values()]) if (v.job === Job.RAIDER && v.seen < tick - 4) this.remove(v.info.id);
  }

  list() {
    return [...this.villagers.values()].map((v) => ({
      id: v.info.id, name: v.info.name, job: JOB_NAMES[v.job], state: v.state, carried: v.carried, hp: v.hp, x: v.pos.x, y: v.pos.y, z: v.pos.z,
    }));
  }

  update(dt: number, camera: THREE.Camera, time: number): void {
    const renderTick = (performance.now() - INTERP_DELAY_MS - this.clockOffset) / TICK_MS;
    let i = 0;
    for (const v of this.villagers.values()) {
      const s = v.snaps;
      if (s.length === 0) continue;
      let a = s[s.length - 1]!, b = a;
      if (renderTick < a.tick) {
        a = b = s[0]!;
        for (let k = s.length - 1; k > 0; k--) if (s[k - 1]!.tick <= renderTick) { a = s[k - 1]!; b = s[k]!; break; }
      }
      const f = b.tick > a.tick ? Math.min(1, Math.max(0, (renderTick - a.tick) / (b.tick - a.tick))) : 1;
      const nx = a.x + (b.x - a.x) * f, ny = a.y + (b.y - a.y) * f, nz = a.z + (b.z - a.z) * f;
      const moved = Math.hypot(nx - v.pos.x, nz - v.pos.z);
      v.speed = dt > 0 ? v.speed * 0.8 + (moved / dt) * 0.2 : 0;
      v.pos.set(nx, ny, nz);
      let dy = b.yaw - v.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      v.yaw += dy * Math.min(1, dt * 12);
      v.job = b.job; v.state = b.state; v.carried = b.carried; v.hp = b.hp;
      v.phase += dt * (v.speed > 0.3 ? v.speed * 2.6 : 0);
      this.writeInstance(i++, v, time);
      if (v.label) {
        v.label.position.set(nx, ny + 1.95, nz);
        v.label.visible = camera.position.distanceTo(v.pos) < 16;
      }
    }
    for (const mesh of Object.values(this.meshes)) {
      mesh.count = i;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  private writeInstance(i: number, v: V, time: number): void {
    const goblin = v.job === Job.RAIDER;
    this.root.makeRotationY(v.yaw).setPosition(v.pos);
    if (goblin) this.root.multiply(this.tmp.makeScale(0.82, 0.82, 0.82));
    const walk = v.speed > 0.3 ? Math.sin(v.phase) * 0.6 : 0;
    // A little bounce in every step.
    if (walk !== 0) this.root.multiply(this.tmp.makeTranslation(0, Math.abs(Math.sin(v.phase)) * 0.05, 0));
    const working = v.state === VillagerState.HARVESTING || v.state === VillagerState.BUILDING || v.state === VillagerState.CRAFTING;
    const fighting = v.state === VillagerState.FIGHTING;
    const chop = working ? -1.2 + Math.sin(time * 0.012 + v.info.id) * 0.9 : fighting ? -1.4 + Math.sin(time * 0.016 + v.info.id) * 1.1 : 0;
    const carrying = v.carried !== Item.NONE && !goblin;
    const carpenter = v.job === Job.CARPENTER;
    const melee = v.job === Job.FOOTMAN || v.job === Job.KNIGHT;
    const footman = melee;
    const archer = v.job === Job.ARCHER;
    const knight = v.job === Job.KNIGHT;
    const crafter = v.job === Job.MASON || v.job === Job.RUNESMITH;
    const worker = v.job === Job.WORKER;
    const cower = v.state === VillagerState.SHELTERING ? 0.5 : 0;
    const armR = carrying ? -2.6 : working || fighting ? chop : walk * 0.8;
    const armL = carrying ? -2.6 : footman ? -0.6 - (fighting ? 0.4 : 0) : -walk * 0.8 - cower;
    const swing: Record<PartName, number> = {
      legL: walk, legR: -walk, bootL: walk, bootR: -walk, collar: 0, mouth: 0, buckle: 0, armL, armR, handL: armL, handR: armR,
      body: cower * 0.3, belt: 0, apron: 0, head: 0, eyes: 0, blush: 0, hair: 0, brim: 0, crown: 0, cap: 0, plume: 0, carry: 0,
      saw: armR, sword: armR, club: armR, shield: -0.6 - (fighting ? 0.4 : 0), ears: 0, bow: archer ? -1.3 - (fighting ? 0.3 : 0) : 0, hammer: armR,
    };
    const visible: Record<PartName, boolean> = {
      legL: true, legR: true, bootL: true, bootR: true, collar: true, mouth: true, buckle: !goblin, body: true, armL: true, armR: true, handL: true, handR: true, head: true, eyes: true, belt: true,
      blush: !goblin, hair: !goblin && !(footman || crafter) , apron: carpenter || crafter || worker,
      cap: carpenter || footman || crafter, plume: knight, saw: carpenter && !carrying, brim: worker || archer, crown: worker || archer, carry: carrying,
      sword: footman && !carrying, shield: footman && !carrying, ears: goblin, club: goblin || (crafter && !carrying && v.job === Job.MASON),
      bow: archer, hammer: crafter && !carrying && v.job === Job.RUNESMITH,
    };
    const skin = goblin ? GOBLIN_SKIN : SKIN[v.info.id % SKIN.length]!;
    const tunic = TUNIC[v.job] ?? 0x8b6d3f;
    const colors: Record<PartName, number> = {
      legL: goblin ? 0x3e3222 : 0x6a5640, legR: goblin ? 0x3e3222 : 0x6a5640, bootL: 0x3a2a1c, bootR: 0x3a2a1c, collar: goblin ? 0x2a2016 : 0xeadbb8, mouth: goblin ? 0x2a120a : 0x7a3a2a, buckle: 0xd8b45a, body: tunic, armL: goblin ? skin : tunic, armR: goblin ? skin : tunic,
      handL: skin, handR: skin, head: skin, eyes: goblin ? 0xffd040 : 0x2a1c14, blush: 0xf08a7a, hair: HAIR[(v.info.id * 7) % HAIR.length]!,
      belt: goblin ? 0x2a2016 : v.job === Job.RUNESMITH ? 0x7ff6ff : footman ? 0xb9c0c9 : 0x5a3a20,
      apron: v.job === Job.RUNESMITH ? 0x2e2238 : worker ? 0xd8c8a0 : 0x6b4226,
      cap: knight ? 0xe1e6ec : footman ? 0x9aa3ad : v.job === Job.MASON ? 0x6b6e73 : v.job === Job.RUNESMITH ? 0x2e2238 : 0xb8432f, plume: 0xc8322a,
      brim: archer ? 0x4e7a3a : 0xe0c070, crown: archer ? 0x3d6b3a : 0xd2b05a, carry: ITEM_COLOR[v.carried] ?? 0xffffff,
      saw: 0xc9ccd6, sword: 0xdfe4ec, shield: knight ? 0x9aa6b4 : 0x8a5a2e, ears: skin,
      club: 0x5e3b1e, bow: 0x7a5230, hammer: v.job === Job.RUNESMITH ? 0x6fe0ff : 0x7d8590,
    };
    for (const name of Object.keys(PARTS) as PartName[]) {
      const def = PARTS[name];
      const mesh = this.meshes[name];
      if (!visible[name]) {
        this.m.makeScale(0, 0, 0);
      } else {
        const bob = name === 'carry' ? Math.sin(time * 0.006 + v.info.id) * 0.03 : 0;
        this.m.makeTranslation(def.pivot[0], def.pivot[1] + bob, def.pivot[2])
          .multiply(this.tmp.makeRotationX(swing[name]))
          .multiply(this.tmp.makeTranslation(def.offset[0], def.offset[1], def.offset[2]));
        this.m.premultiply(this.root);
      }
      mesh.setMatrixAt(i, this.m);
      mesh.setColorAt(i, this.color.setHex(colors[name]));
    }
  }

  get count(): number {
    return this.villagers.size - this.raiderCount;
  }

  summary(): string {
    const counts = new Map<number, number>();
    for (const v of this.villagers.values()) if (v.info.job !== Job.RAIDER) counts.set(v.info.job, (counts.get(v.info.job) ?? 0) + 1);
    return [...counts].map(([j, n]) => `${n} ${JOB_NAMES[j]}${n > 1 ? 's' : ''}`).join(', ');
  }
}

function makeLabel(name: string, job: number): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.font = 'bold 24px Trebuchet MS, sans-serif';
  const text = `${name} · ${JOB_NAMES[job]}`;
  const w = Math.min(250, ctx.measureText(text).width + 20);
  ctx.fillStyle = 'rgba(40,26,16,0.6)';
  ctx.beginPath(); ctx.roundRect((256 - w) / 2, 14, w, 36, 10); ctx.fill();
  ctx.fillStyle = ({ [Job.CARPENTER]: '#9fd4ff', [Job.FOOTMAN]: '#d6dde6', [Job.KNIGHT]: '#ffffff', [Job.ARCHER]: '#b6f08a',
    [Job.MASON]: '#d9dde2', [Job.RUNESMITH]: '#c9a6ff' } as Record<number, string>)[job] ?? '#ffe2a8';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 33);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, toneMapped: false }));
  s.scale.set(1.6, 0.4, 1);
  s.renderOrder = 10;
  return s;
}
