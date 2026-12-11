import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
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

/**
 * Scaffolding is assembled from a few instanced timber pieces chosen per cell from its neighbours, so it reads
 * as one hand-built frame rather than a lattice of identical cubes: shared posts on grid corners, plank decks every
 * other level (and on top), guard rails and a single diagonal brace only on the outward faces.
 */
const hash3 = (x: number, y: number, z: number) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const SCAFFOLD_PIECES = (() => {
  const rb = (w: number, h: number, d: number) => new RoundedBoxGeometry(w, h, d, 1, Math.min(w, h, d) * 0.3);
  const deckParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) deckParts.push(rb(1.0, 0.05, 0.29).translate(0, 0, -0.32 + i * 0.32));
  return {
    post: rb(0.09, 1.0, 0.09),
    deck: mergeGeometries(deckParts.map((g) => (g.index ? g.toNonIndexed() : g)))!,
    rail: rb(1.0, 0.06, 0.06),
    brace: rb(Math.SQRT2 * 0.98, 0.055, 0.055).rotateZ(Math.PI / 4),
  };
})();
type ScaffoldPiece = keyof typeof SCAFFOLD_PIECES;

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
  private scaffold: THREE.InstancedMesh[] = [];
  private readonly scaffoldMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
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
    for (const m of this.scaffold) { this.group.remove(m); m.dispose(); }
    this.scaffold = [];
    if (this.scaffoldOwner.size === 0) return;
    const out: Record<ScaffoldPiece, Array<{ m: THREE.Matrix4; c: number }>> = { post: [], deck: [], rail: [], brace: [] };
    const has = (x: number, y: number, z: number) => this.scaffoldOwner.has(cellKey(x, y, z));
    const solidish = (x: number, y: number, z: number) => has(x, y, z) || this.cellOwner.has(cellKey(x, y, z));
    const posts = new Set<string>();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    const put = (piece: ScaffoldPiece, x: number, y: number, z: number, yaw = 0, _unused = false, tint = 0) => {
      q.setFromAxisAngle(up, yaw);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, one);
      out[piece].push({ m, c: tint });
    };
    const SIDES: Array<[number, number, number]> = [[1, 0, Math.PI / 2], [-1, 0, Math.PI / 2], [0, 1, 0], [0, -1, 0]];
    for (const k of this.scaffoldOwner.keys()) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      const tint = hash3(x, y, z);
      for (const [cx, cz] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
        const pk = `${x + cx},${y},${z + cz}`;
        if (posts.has(pk)) continue;
        posts.add(pk);
        put('post', x + cx + (cx ? -0.05 : 0.05), y + 0.5, z + cz + (cz ? -0.05 : 0.05), 0, false, tint);
      }
      const top = !has(x, y + 1, z);
      const deckLevel = top || y % 2 === 1;
      if (deckLevel) put('deck', x + 0.5, y + 0.975, z + 0.5, (y & 2) ? Math.PI / 2 : 0, false, hash3(z, y, x));
      for (const [dx, dz, yaw] of SIDES) {
        if (solidish(x + dx, y, z + dz)) continue;
        // Outward face: rails at deck levels, one diagonal brace on alternate levels.
        const fx = x + 0.5 + dx * 0.47, fz = z + 0.5 + dz * 0.47;
        if (deckLevel) {
          put('rail', fx, y + 0.95 + 0.45 * (top ? 1 : 0), fz, yaw, false, tint);
          if (top) put('rail', fx, y + 1.18, fz, yaw, false, tint);
        }
        if (y % 2 === 0) put('brace', fx, y + 0.5, fz, yaw + (((x + z) & 1) === 1 ? Math.PI : 0), false, tint);
      }
    }
    const col = new THREE.Color();
    for (const piece of Object.keys(out) as ScaffoldPiece[]) {
      const list = out[piece];
      if (!list.length) continue;
      const mesh = new THREE.InstancedMesh(SCAFFOLD_PIECES[piece], this.scaffoldMat, list.length);
      list.forEach((e, i) => {
        mesh.setMatrixAt(i, e.m);
        // Each timber a slightly different shade, decks a little paler (sun-bleached).
        col.setHex(piece === 'deck' ? 0xc8a070 : piece === 'post' ? 0x80603e : 0x9c7650).multiplyScalar(0.88 + e.c * 0.2);
        mesh.setColorAt(i, col);
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.scaffold.push(mesh);
      this.group.add(mesh);
    }
  }

  scaffoldCells(): Array<[number, number, number]> {
    return [...this.scaffoldOwner.keys()].map((k) => k.split(',').map(Number) as [number, number, number]);
  }

  get scaffoldCount(): number {
    return this.scaffoldOwner.size;
  }
}
