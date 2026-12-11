import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { cellKey, instanceCells, type BlueprintInstance } from '@hearthguard/shared';
import { VoxelInstances, blockColor } from './voxelInstances';
import type { ClientWorld } from './world';

interface ClientBlueprint {
  inst: BlueprintInstance;
  cells: Array<{ x: number; y: number; z: number; block: number }>;
  ghost: VoxelInstances;
  remaining: number;
  center: THREE.Vector3;
  dirty: boolean;
}

/** Wooden cross-braced scaffolding frame for one cell: four posts, top rails and side diagonals. */
function scaffoldGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const t = 0.09;
  for (const [x, z] of [[0.06, 0.06], [0.94, 0.06], [0.06, 0.94], [0.94, 0.94]] as const)
    parts.push(new THREE.BoxGeometry(t, 1, t).translate(x - 0.5, 0, z - 0.5));
  for (const z of [0.06, 0.94]) parts.push(new THREE.BoxGeometry(1, t * 0.8, t * 0.8).translate(0, 0.45, z - 0.5));
  for (const x of [0.06, 0.94]) parts.push(new THREE.BoxGeometry(t * 0.8, t * 0.8, 1).translate(x - 0.5, 0.45, 0));
  const diag = Math.SQRT2 * 0.92;
  for (const [z, s] of [[0.06, 1], [0.94, -1]] as const)
    parts.push(new THREE.BoxGeometry(diag, t * 0.6, t * 0.6).rotateZ((Math.PI / 4) * s).translate(0, 0, z - 0.5));
  for (const [x, s] of [[0.06, 1], [0.94, -1]] as const)
    parts.push(new THREE.BoxGeometry(t * 0.6, t * 0.6, diag).rotateX((Math.PI / 4) * s).translate(x - 0.5, 0, 0));
  return mergeGeometries(parts.map((g) => g.toNonIndexed()))!;
}

/** Client mirror of active blueprints: holographic unbuilt voxels, scaffolding, and cell lookups. */
export class BlueprintView {
  readonly group = new THREE.Group();
  private readonly blueprints = new Map<number, ClientBlueprint>();
  private readonly cellOwner = new Map<string, number>();
  private readonly cellBlock = new Map<string, number>();
  private readonly scaffoldOwner = new Map<string, number>();
  private readonly ghostMaterial = new THREE.MeshLambertMaterial({
    transparent: true, opacity: 0.38, depthWrite: false, emissive: 0x2a6f8f, emissiveIntensity: 0.6,
  });
  private scaffold: THREE.InstancedMesh | null = null;
  private readonly scaffoldGeo = scaffoldGeometry();
  private readonly scaffoldMat = new THREE.MeshLambertMaterial({ color: 0xc08a50 });
  private scaffoldDirty = false;

  constructor(private readonly world: ClientWorld) {}

  add(inst: BlueprintInstance): void {
    if (this.blueprints.has(inst.id)) return;
    const cells = instanceCells(inst.template, inst.origin);
    const { width, height, depth } = inst.template.dimensions;
    const bp: ClientBlueprint = {
      inst, cells, ghost: new VoxelInstances(this.group, this.ghostMaterial, cells.length, 0.96), remaining: cells.length,
      center: new THREE.Vector3(inst.origin[0] + width / 2, inst.origin[1] + height / 2, inst.origin[2] + depth / 2), dirty: true,
    };
    this.blueprints.set(inst.id, bp);
    for (const c of cells) {
      this.cellOwner.set(cellKey(c.x, c.y, c.z), inst.id);
      this.cellBlock.set(cellKey(c.x, c.y, c.z), c.block);
    }
    for (let i = 0; i < inst.scaffolding.length; i += 3)
      this.scaffoldOwner.set(cellKey(inst.scaffolding[i]!, inst.scaffolding[i + 1]!, inst.scaffolding[i + 2]!), inst.id);
    this.scaffoldDirty = true;
  }

  remove(id: number): void {
    const bp = this.blueprints.get(id);
    if (!bp) return;
    bp.ghost.dispose();
    for (const c of bp.cells) {
      this.cellOwner.delete(cellKey(c.x, c.y, c.z));
      this.cellBlock.delete(cellKey(c.x, c.y, c.z));
    }
    const s = bp.inst.scaffolding;
    for (let i = 0; i < s.length; i += 3) {
      const k = cellKey(s[i]!, s[i + 1]!, s[i + 2]!);
      if (this.scaffoldOwner.get(k) === id) this.scaffoldOwner.delete(k);
    }
    this.blueprints.delete(id);
    this.scaffoldDirty = true;
  }

  get(id: number): (BlueprintInstance & { remaining: number; center: THREE.Vector3 }) | undefined {
    const bp = this.blueprints.get(id);
    return bp && { ...bp.inst, remaining: bp.remaining, center: bp.center };
  }

  list() {
    return [...this.blueprints.values()].map((b) => ({
      id: b.inst.id, name: b.inst.template.name, origin: b.inst.origin, voxels: b.cells.length, remaining: b.remaining,
      scaffolding: b.inst.scaffolding.length / 3, dims: b.inst.template.dimensions,
    }));
  }

  /** Blueprint owning an unbuilt voxel at this cell. */
  unbuiltOwner(x: number, y: number, z: number): number | undefined {
    const k = cellKey(x, y, z);
    const id = this.cellOwner.get(k);
    if (id === undefined) return undefined;
    return this.world.getBlock(x, y, z) !== this.cellBlock.get(k) ? id : undefined;
  }

  isOccupied(x: number, y: number, z: number): boolean {
    const k = cellKey(x, y, z);
    return this.cellOwner.has(k) || this.scaffoldOwner.has(k);
  }

  isScaffold(x: number, y: number, z: number): boolean {
    return this.scaffoldOwner.has(cellKey(x, y, z));
  }

  isBlueprintCell(x: number, y: number, z: number): boolean {
    return this.cellOwner.has(cellKey(x, y, z));
  }

  /** A block changed: refresh the hologram of the blueprint owning that cell. */
  onBlockChanged(x: number, y: number, z: number): void {
    const id = this.cellOwner.get(cellKey(x, y, z));
    if (id !== undefined) this.blueprints.get(id)!.dirty = true;
  }

  /** Next voxel the server will solidify (lowest unbuilt) — where the build-beam points. */
  nextCell(id: number): THREE.Vector3 | null {
    const bp = this.blueprints.get(id);
    if (!bp) return null;
    for (const c of bp.cells) if (this.world.getBlock(c.x, c.y, c.z) !== c.block) return new THREE.Vector3(c.x + 0.5, c.y + 0.5, c.z + 0.5);
    return bp.center.clone();
  }

  /** Nearest blueprint whose bounding box is within `range` of a point. */
  nearest(p: THREE.Vector3, range: number): number | null {
    let best: number | null = null;
    let bestD = range;
    for (const bp of this.blueprints.values()) {
      const [ox, oy, oz] = bp.inst.origin;
      const { width, height, depth } = bp.inst.template.dimensions;
      const box = new THREE.Box3(new THREE.Vector3(ox, oy, oz), new THREE.Vector3(ox + width, oy + height, oz + depth));
      const d = box.distanceToPoint(p);
      if (d <= bestD) { bestD = d; best = bp.inst.id; }
    }
    return best;
  }

  update(): void {
    for (const bp of this.blueprints.values()) {
      if (!bp.dirty) continue;
      bp.dirty = false;
      const flat: number[] = [];
      const blocks: number[] = [];
      for (const c of bp.cells) {
        if (this.world.getBlock(c.x, c.y, c.z) === c.block) continue;
        flat.push(c.x, c.y, c.z);
        blocks.push(c.block);
      }
      bp.remaining = blocks.length;
      bp.ghost.set(flat, blocks.length, (i) => blockColor(blocks[i]!, 0x9fe8ff, 0.35));
    }
    if (this.scaffoldDirty) this.rebuildScaffolding();
  }

  private rebuildScaffolding(): void {
    this.scaffoldDirty = false;
    if (this.scaffold) { this.group.remove(this.scaffold); this.scaffold.dispose(); this.scaffold = null; }
    const n = this.scaffoldOwner.size;
    if (n === 0) return;
    const mesh = new THREE.InstancedMesh(this.scaffoldGeo, this.scaffoldMat, n);
    const m = new THREE.Matrix4();
    let i = 0;
    for (const k of this.scaffoldOwner.keys()) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      mesh.setMatrixAt(i++, m.makeTranslation(x + 0.5, y + 0.5, z + 0.5));
    }
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    this.scaffold = mesh;
    this.group.add(mesh);
  }

  scaffoldCells(): Array<[number, number, number]> {
    return [...this.scaffoldOwner.keys()].map((k) => k.split(',').map(Number) as [number, number, number]);
  }

  get scaffoldCount(): number {
    return this.scaffoldOwner.size;
  }
}
