import * as THREE from 'three';
import { VoxelGrid, vhash } from './voxelModel';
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

type PartName = 'legL' | 'legR' | 'bootL' | 'bootR' | 'collar' | 'buckle' | 'body' | 'belt' | 'apron' | 'armL' | 'armR' | 'handL' | 'handR'
  | 'head' | 'hair' | 'brim' | 'crown' | 'cap' | 'plume' | 'carry' | 'saw' | 'sword' | 'shield' | 'ears' | 'club' | 'bow' | 'hammer';
interface PartDef { geo: THREE.BufferGeometry; pivot: [number, number, number]; offset: [number, number, number] }

/**
 * Villagers are real voxel models on a 1/16 m grid (MagicaVoxel style): every part is a face-culled grid of solid
 * cubes. Parts whose colour varies per villager (skin, tunic, hair, hats) are modelled in white and light greys and
 * tinted per instance, so the grey voxels become hand-placed shading; faces (eyes, cheeks, mouth) are baked in.
 */
const U = 1 / 16;
const W = 0xffffff, L = 0xe8e8e8, D = 0xcfcfcf;
/** A solid box of w x h x d voxels centred on the origin, with optional per-voxel colour. */
const vbox = (w: number, h: number, d: number, color: number | ((x: number, y: number, z: number) => number | null) = W, trim = false) => {
  const g = new VoxelGrid().box(0, 0, 0, w, h, d, color);
  if (trim) g.trimVerticalEdges(0, 0, 0, w, h, d);
  return g.geometry(U, w / 2, h / 2, d / 2);
};

function headGeo(): THREE.BufferGeometry {
  // 9 wide x 8 tall x 8 deep; front face is z = 7.
  const g = new VoxelGrid().box(0, 0, 0, 9, 8, 8, (x, y, z) => (z === 7 ? W : y === 0 ? D : L));
  g.trimTopEdges(0, 7, 0, 9, 8).trimVerticalEdges(0, 0, 0, 9, 8, 8);
  for (const x of [2, 6]) { g.set(x, 3, 7, 0x2a1c14); g.set(x, 4, 7, 0x2a1c14); }
  g.set(4, 1, 7, 0xa0605a);
  for (const x of [1, 7]) g.set(x, 2, 7, 0xf0a090);
  g.set(4, 2, 8, D); // a one-voxel nose
  return g.geometry(U, 4.5, 4, 4);
}

function hairGeo(): THREE.BufferGeometry {
  const g = new VoxelGrid();
  const c = (x: number, y: number, z: number) => (vhash(x, y, z, 5) < 0.3 ? D : W);
  g.box(-1, 8, -1, 10, 9, 8, c); // cap over the crown
  g.box(-1, 3, -1, 10, 8, 0, c); // back
  for (let z = 0; z < 8; z++) for (const x of [-1, 9]) g.box(x, z > 4 ? 6 : 4, z, x + 1, 8, z + 1, c); // sides, shorter at the temples
  for (let x = -1; x < 10; x++) g.box(x, vhash(x, 0, 0, 9) < 0.5 ? 6 : 7, 8, x + 1, 9, 9, c); // ragged fringe
  g.trimTopEdges(-1, 8, -1, 10, 9);
  return g.geometry(U, 4.5, 4, 4);
}

function brimGeo(): THREE.BufferGeometry {
  const g = new VoxelGrid().box(0, 0, 0, 13, 1, 13, (x, _y, z) => ((x + z) % 2 ? W : L));
  for (const [x, z] of [[0, 0], [12, 0], [0, 12], [12, 12]] as const) g.set(x, 0, z, null);
  return g.geometry(U, 6.5, 0.5, 6.5);
}

function crownGeo(): THREE.BufferGeometry {
  const g = new VoxelGrid().box(0, 0, 0, 7, 3, 7, (_x, y) => (y === 0 ? 0x9a5a3a : W));
  g.trimTopEdges(0, 2, 0, 7, 7);
  return g.geometry(U, 3.5, 1.5, 3.5);
}

function capGeo(): THREE.BufferGeometry {
  const g = new VoxelGrid().box(0, 0, 0, 11, 3, 10, (x, y, z) => (y === 0 ? D : vhash(x, y, z, 3) < 0.2 ? L : W));
  g.trimTopEdges(0, 2, 0, 11, 10);
  g.box(2, 0, 10, 9, 1, 11, D); // little peak at the front
  return g.geometry(U, 5.5, 1.5, 5);
}

function bodyGeo(): THREE.BufferGeometry {
  const g = new VoxelGrid().box(0, 0, 0, 7, 7, 5, (x, y, z) => (y === 0 ? D : z === 4 && x === 3 ? L : W));
  g.trimVerticalEdges(0, 1, 0, 7, 7, 5);
  return g.geometry(U, 3.5, 3.5, 2.5);
}

function crateGeo(): THREE.BufferGeometry {
  const g = new VoxelGrid().box(0, 0, 0, 6, 5, 6, (x, y, z) => {
    const edges = +(x === 0 || x === 5) + +(y === 0 || y === 4) + +(z === 0 || z === 5);
    return edges >= 2 ? D : W;
  });
  return g.geometry(U, 3, 2.5, 3);
}

/** Tools hang from the hand: built along +Z from the grip. */
function toolGeo(kind: 'saw' | 'sword' | 'club' | 'hammer' | 'bow' | 'shield'): THREE.BufferGeometry {
  const g = new VoxelGrid();
  const wood = 0x7a5230, dark = 0x5e3b1e, steel = 0xd8dce6, steelD = 0xa8aeb8;
  if (kind === 'saw') { g.box(0, 0, -1, 1, 2, 2, wood); g.box(0, 0, 2, 1, 2, 8, (_x, y, z) => (y === 0 && z % 2 ? steelD : steel)); }
  if (kind === 'sword') { g.box(-2, 0, 1, 3, 1, 2, 0xb08a3a); g.box(0, 0, -1, 1, 1, 1, dark); g.box(0, 0, 2, 1, 1, 10, (_x, _y, z) => (z === 9 ? steelD : steel)); }
  if (kind === 'club') { g.box(0, 0, -1, 1, 1, 5, wood); g.box(-1, -1, 5, 2, 2, 8, (x, y, z) => (vhash(x, y, z, 7) < 0.3 ? dark : wood)); }
  if (kind === 'hammer') { g.box(0, 0, -1, 1, 1, 6, wood); g.box(-2, -1, 6, 3, 2, 8, (x) => (x === -2 || x === 2 ? 0x606870 : 0x7d8590)); }
  if (kind === 'bow') { g.box(0, -5, 0, 1, 6, 1, wood); g.box(0, -6, -1, 1, -5, 0, wood); g.box(0, 6, -1, 1, 7, 0, wood); g.box(0, -6, -2, 1, 7, -1, 0xeee6d0); }
  if (kind === 'shield') { g.box(0, -3, -3, 1, 4, 4, (_x, y, z) => (y === -3 || y === 3 || z === -3 || z === 3 ? 0x5a5f66 : W)); g.trimVerticalEdges(0, -3, -3, 1, 4, 4); g.box(-1, 0, 0, 0, 1, 1, 0xd8b45a); }
  return g.geometry(U, 0.5, 0.5, 0);
}

const ARM_Y = 0.62;
const PARTS: Record<PartName, PartDef> = {
  legL: { geo: vbox(3, 4, 3, (_x, y) => (y === 3 ? D : W)), pivot: [-0.1, 0.27, 0], offset: [0, -0.135, 0] },
  legR: { geo: vbox(3, 4, 3, (_x, y) => (y === 3 ? D : W)), pivot: [0.1, 0.27, 0], offset: [0, -0.135, 0] },
  bootL: { geo: vbox(3, 2, 4, (_x, y) => (y === 0 ? 0x2a1e14 : 0x3a2a1c)), pivot: [-0.1, 0.27, 0], offset: [0, -0.21, 0.03] },
  bootR: { geo: vbox(3, 2, 4, (_x, y) => (y === 0 ? 0x2a1e14 : 0x3a2a1c)), pivot: [0.1, 0.27, 0], offset: [0, -0.21, 0.03] },
  collar: { geo: vbox(5, 1, 5), pivot: [0, 0.69, 0], offset: [0, 0, 0] },
  buckle: { geo: vbox(1, 1, 1), pivot: [0, 0.32, 0.175], offset: [0, 0, 0] },
  body: { geo: bodyGeo(), pivot: [0, 0.48, 0], offset: [0, 0, 0] },
  belt: { geo: vbox(8, 1, 6), pivot: [0, 0.32, 0], offset: [0, 0, 0] },
  apron: { geo: vbox(5, 5, 1, (x, y) => (y === 4 && (x === 0 || x === 4) ? null : W)), pivot: [0, 0.42, 0.18], offset: [0, 0, 0] },
  armL: { geo: vbox(2, 4, 2, (_x, y) => (y === 3 ? W : L)), pivot: [-0.28, ARM_Y, 0], offset: [0, -0.12, 0] },
  armR: { geo: vbox(2, 4, 2, (_x, y) => (y === 3 ? W : L)), pivot: [0.28, ARM_Y, 0], offset: [0, -0.12, 0] },
  handL: { geo: vbox(2, 2, 2), pivot: [-0.28, ARM_Y, 0], offset: [0, -0.3, 0] },
  handR: { geo: vbox(2, 2, 2), pivot: [0.28, ARM_Y, 0], offset: [0, -0.3, 0] },
  head: { geo: headGeo(), pivot: [0, 0.97, 0], offset: [0, 0, 0] },
  hair: { geo: hairGeo(), pivot: [0, 0.97, 0], offset: [0, 0, 0] },
  brim: { geo: brimGeo(), pivot: [0, 1.25, 0], offset: [0, 0, 0] },
  crown: { geo: crownGeo(), pivot: [0, 1.34, 0], offset: [0, 0, 0] },
  cap: { geo: capGeo(), pivot: [0, 1.25, -0.01], offset: [0, 0, 0] },
  plume: { geo: vbox(1, 4, 5, (_x, y, z) => (y === 3 && (z === 0 || z === 4) ? null : W)), pivot: [0, 1.42, -0.04], offset: [0, 0, 0] },
  carry: { geo: crateGeo(), pivot: [0, 1.62, 0], offset: [0, 0, 0] },
  saw: { geo: toolGeo('saw'), pivot: [0.28, ARM_Y, 0], offset: [0, -0.3, 0.02] },
  sword: { geo: toolGeo('sword'), pivot: [0.28, ARM_Y, 0], offset: [0, -0.3, 0] },
  shield: { geo: toolGeo('shield'), pivot: [-0.28, ARM_Y, 0], offset: [-0.1, -0.24, 0.06] },
  ears: { geo: (() => { const g = new VoxelGrid(); g.box(-8, 0, 0, -4, 1, 1, W).box(-9, 1, 0, -7, 2, 1, W).box(5, 0, 0, 9, 1, 1, W).box(8, 1, 0, 10, 2, 1, W); return g.geometry(U, 0.5, 0.5, 0.5); })(), pivot: [0, 1.0, -0.02], offset: [0, 0, 0] },
  club: { geo: toolGeo('club'), pivot: [0.28, ARM_Y, 0], offset: [0, -0.3, 0] },
  bow: { geo: toolGeo('bow'), pivot: [-0.28, ARM_Y, 0], offset: [-0.02, -0.3, 0.12] },
  hammer: { geo: toolGeo('hammer'), pivot: [0.28, ARM_Y, 0], offset: [0, -0.3, 0] },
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
      const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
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
      legL: walk, legR: -walk, bootL: walk, bootR: -walk, collar: 0, buckle: 0, armL, armR, handL: armL, handR: armR,
      body: cower * 0.3, belt: 0, apron: 0, head: 0, hair: 0, brim: 0, crown: 0, cap: 0, plume: 0, carry: 0,
      saw: armR, sword: armR, club: armR, shield: -0.6 - (fighting ? 0.4 : 0), ears: 0, bow: archer ? -1.3 - (fighting ? 0.3 : 0) : 0, hammer: armR,
    };
    const visible: Record<PartName, boolean> = {
      legL: true, legR: true, bootL: true, bootR: true, collar: true, buckle: !goblin, body: true, armL: true, armR: true, handL: true, handR: true, head: true, belt: true,
      hair: !goblin && !(footman || crafter) , apron: carpenter || crafter || worker,
      cap: carpenter || footman || crafter, plume: knight, saw: carpenter && !carrying, brim: worker || archer, crown: worker || archer, carry: carrying,
      sword: footman && !carrying, shield: footman && !carrying, ears: goblin, club: goblin || (crafter && !carrying && v.job === Job.MASON),
      bow: archer, hammer: crafter && !carrying && v.job === Job.RUNESMITH,
    };
    const skin = goblin ? GOBLIN_SKIN : SKIN[v.info.id % SKIN.length]!;
    const tunic = TUNIC[v.job] ?? 0x8b6d3f;
    const colors: Record<PartName, number> = {
      legL: goblin ? 0x3e3222 : 0x6a5640, legR: goblin ? 0x3e3222 : 0x6a5640, bootL: 0xffffff, bootR: 0xffffff, collar: goblin ? 0x2a2016 : 0xeadbb8, buckle: goblin ? 0x2a2016 : 0xd8b45a, body: tunic, armL: goblin ? skin : tunic, armR: goblin ? skin : tunic,
      handL: skin, handR: skin, head: skin, hair: HAIR[(v.info.id * 7) % HAIR.length]!,
      belt: goblin ? 0x2a2016 : v.job === Job.RUNESMITH ? 0x7ff6ff : footman ? 0xb9c0c9 : 0x5a3a20,
      apron: v.job === Job.RUNESMITH ? 0x2e2238 : worker ? 0xd8c8a0 : 0x6b4226,
      cap: knight ? 0xe1e6ec : footman ? 0x9aa3ad : v.job === Job.MASON ? 0x6b6e73 : v.job === Job.RUNESMITH ? 0x2e2238 : 0xb8432f, plume: 0xc8322a,
      brim: archer ? 0x4e7a3a : 0xe0c070, crown: archer ? 0x3d6b3a : 0xd2b05a, carry: ITEM_COLOR[v.carried] ?? 0xffffff,
      saw: 0xffffff, sword: 0xffffff, shield: knight ? 0x9aa6b4 : 0x8a5a2e, ears: skin,
      club: 0xffffff, bow: 0xffffff, hammer: v.job === Job.RUNESMITH ? 0x9ff0ff : 0xffffff,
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
