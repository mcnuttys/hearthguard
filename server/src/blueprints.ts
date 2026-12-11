import {
  BLUEPRINT_MAX_DIM, MAX_ACTIVE_BLUEPRINTS, WORLD_HEIGHT, cellKey, computeScaffolding, instanceCells, presetById, rotateTemplate,
  validateTemplate, type BlueprintInstance, type BlueprintTemplate,
} from '@hearthguard/shared';
import type { ServerWorld } from './world';

export interface ActiveBlueprint extends BlueprintInstance {
  /** Cells in construction order (bottom-to-top). */
  cells: Array<{ x: number; y: number; z: number; block: number }>;
  min: [number, number, number];
  max: [number, number, number];
}

/** Active blueprints in a room plus fast cell lookups for overlap checks and completion tracking. */
export class BlueprintManager {
  private readonly active = new Map<number, ActiveBlueprint>();
  /** cell -> blueprint id, for both blueprint cells and their scaffolding. */
  private readonly cellOwner = new Map<string, number>();
  private readonly scaffoldOwner = new Map<string, number>();
  private nextId = 1;

  constructor(private readonly world: ServerWorld) {}

  list(): BlueprintInstance[] {
    return [...this.active.values()].map(toWire);
  }

  all(): ActiveBlueprint[] {
    return [...this.active.values()];
  }

  get(id: number): ActiveBlueprint | undefined {
    return this.active.get(id);
  }

  ownerOfCell(x: number, y: number, z: number): ActiveBlueprint | undefined {
    const id = this.cellOwner.get(cellKey(x, y, z));
    return id === undefined ? undefined : this.active.get(id);
  }

  isScaffolding(x: number, y: number, z: number): boolean {
    return this.scaffoldOwner.has(cellKey(x, y, z));
  }

  /** Resolve the template for a placement request (preset id or validated custom payload), rotated. */
  resolveTemplate(presetId: unknown, template: unknown, rotation: unknown): BlueprintTemplate | string {
    let base: BlueprintTemplate | undefined;
    if (typeof presetId === 'string') {
      base = presetById(presetId);
      if (!base) return `Unknown preset "${presetId}"`;
    } else {
      const v = validateTemplate(template);
      if (!v.ok) return v.error;
      base = v.template;
    }
    const turns = Number.isInteger(rotation) ? (rotation as number) : 0;
    return rotateTemplate(base, turns);
  }

  /** Re-create a saved blueprint under its old id (scaffolding is recomputed against the restored world). */
  restore(id: number, t: BlueprintTemplate, origin: [number, number, number], ownerId: number): void {
    const keep = this.nextId;
    this.nextId = id;
    this.place(t, origin, ownerId);
    this.nextId = Math.max(keep, id + 1);
  }

  place(t: BlueprintTemplate, origin: [number, number, number], ownerId: number): ActiveBlueprint | string {
    if (this.active.size >= MAX_ACTIVE_BLUEPRINTS) return `Too many active blueprints (max ${MAX_ACTIVE_BLUEPRINTS})`;
    const { width, height, depth } = t.dimensions;
    if (width > BLUEPRINT_MAX_DIM || height > BLUEPRINT_MAX_DIM || depth > BLUEPRINT_MAX_DIM) return 'Blueprint is too large';
    if (origin[1] < 1 || origin[1] + height > WORLD_HEIGHT) return 'Blueprint does not fit vertically in the world';
    const cells = instanceCells(t, origin);
    for (const c of cells) {
      const k = cellKey(c.x, c.y, c.z);
      if (this.cellOwner.has(k) || this.scaffoldOwner.has(k)) return 'Overlaps another active blueprint';
    }
    const scaffolding = computeScaffolding(t, origin, this.world.getBlock);
    for (let i = 0; i < scaffolding.length; i += 3) {
      if (this.cellOwner.has(cellKey(scaffolding[i]!, scaffolding[i + 1]!, scaffolding[i + 2]!))) return 'Scaffolding would overlap another active blueprint';
    }
    const id = this.nextId++;
    const bp: ActiveBlueprint = {
      id, template: t, origin, ownerId, scaffolding, cells,
      min: origin, max: [origin[0] + width, origin[1] + height, origin[2] + depth],
    };
    this.active.set(id, bp);
    for (const c of cells) this.cellOwner.set(cellKey(c.x, c.y, c.z), id);
    for (let i = 0; i < scaffolding.length; i += 3) this.scaffoldOwner.set(cellKey(scaffolding[i]!, scaffolding[i + 1]!, scaffolding[i + 2]!), id);
    return bp;
  }

  remove(id: number): void {
    const bp = this.active.get(id);
    if (!bp) return;
    for (const c of bp.cells) this.cellOwner.delete(cellKey(c.x, c.y, c.z));
    for (let i = 0; i < bp.scaffolding.length; i += 3) {
      const k = cellKey(bp.scaffolding[i]!, bp.scaffolding[i + 1]!, bp.scaffolding[i + 2]!);
      if (this.scaffoldOwner.get(k) === id) this.scaffoldOwner.delete(k);
    }
    this.active.delete(id);
  }

  remaining(bp: ActiveBlueprint): number {
    let n = 0;
    for (const c of bp.cells) if (this.world.getBlock(c.x, c.y, c.z) !== c.block) n++;
    return n;
  }
}

export const toWire = (bp: ActiveBlueprint): BlueprintInstance => ({
  id: bp.id, template: bp.template, origin: bp.origin, ownerId: bp.ownerId, scaffolding: bp.scaffolding,
});
