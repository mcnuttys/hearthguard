import * as THREE from 'three';
import {
  BLUEPRINT_MAX_DIM, BLUEPRINT_PLACE_RANGE, PRESET_BLUEPRINTS, VOXEL_TYPES, WORLD_HEIGHT, blueprintCost, cellKey,
  instanceCells, originForTarget, rotateTemplate, templateFromCells,
  type BlueprintTemplate, type ClientMessage, type VoxelType,
} from '@hearthguard/shared';
import type { BlueprintView } from './blueprintView';
import { downloadTemplate, loadLibrary, parseImport, saveLibrary } from './library';
import { VoxelInstances, blockColor } from './voxelInstances';

export type BuildTab = 'presets' | 'saved';
interface PlanCell { x: number; y: number; z: number; voxelType: VoxelType }

/**
 * Build Mode: choosing presets / saved blueprints, rotating and projecting a ghost preview,
 * the Custom Plan designer, and the save/load/import/export library. Owns the build-menu HUD.
 */
export class BuildController {
  active = false;
  custom = false;
  rotation = 0;
  selected = 0;
  material: VoxelType = 'WOOD_PLANK';
  library: BlueprintTemplate[] = loadLibrary();
  readonly plan = new Map<string, PlanCell>();
  /** Last valid preview origin (null when the preview is hidden or invalid). */
  previewOrigin: [number, number, number] | null = null;
  previewValid = false;

  private readonly preview: VoxelInstances;
  private readonly hologram: VoxelInstances;
  private readonly dragBox: THREE.LineSegments;
  private dragStart: THREE.Vector3 | null = null;
  private dragMode: 'add' | 'remove' = 'add';
  private planDirty = true;

  constructor(
    scene: THREE.Object3D,
    private readonly blueprints: BlueprintView,
    private readonly send: (m: ClientMessage) => void,
    private readonly toast: (msg: string, kind?: 'info' | 'warn') => void,
    private readonly authorName: () => string,
  ) {
    const previewMat = new THREE.MeshLambertMaterial({ transparent: true, opacity: 0.42, depthWrite: false, emissive: 0x204020, emissiveIntensity: 0.4 });
    const holoMat = new THREE.MeshLambertMaterial({ transparent: true, opacity: 0.55, depthWrite: false, emissive: 0x3fb8ff, emissiveIntensity: 0.55 });
    this.preview = new VoxelInstances(scene, previewMat, 256, 1.0);
    this.hologram = new VoxelInstances(scene, holoMat, 256, 0.9);
    this.dragBox = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: 0x9fe8ff }));
    this.dragBox.visible = false;
    scene.add(this.dragBox);
    this.bindDom();
    this.renderMenu();
  }

  // ---------------- selection ----------------

  /** Presets followed by saved designs. */
  entries(): Array<{ tab: BuildTab; template: BlueprintTemplate }> {
    return [
      ...PRESET_BLUEPRINTS.map((t) => ({ tab: 'presets' as const, template: t })),
      ...this.library.map((t) => ({ tab: 'saved' as const, template: t })),
    ];
  }

  selectedEntry() {
    const all = this.entries();
    return all[Math.min(this.selected, all.length - 1)]!;
  }

  selectedTemplate(): BlueprintTemplate {
    return rotateTemplate(this.selectedEntry().template, this.rotation);
  }

  toggle(): void {
    this.active = !this.active;
    if (!this.active) this.setCustom(false);
    this.renderMenu();
  }

  setCustom(on: boolean): void {
    this.custom = on && this.active;
    this.dragStart = null;
    this.dragBox.visible = false;
    this.planDirty = true;
    this.renderMenu();
  }

  select(i: number): void {
    const n = this.entries().length;
    this.selected = ((i % n) + n) % n;
    this.renderMenu();
  }

  rotate(): void {
    this.rotation = (this.rotation + 1) % 4;
    this.renderMenu();
  }

  setMaterial(m: VoxelType): void {
    this.material = m;
    this.renderMenu();
  }

  // ---------------- preview & placement ----------------

  /** Update the ghost preview for a target cell (cell the blueprint base would rest in). */
  updatePreview(target: THREE.Vector3 | null, commander: THREE.Vector3): void {
    if (!this.active || this.custom || !target) {
      this.preview.set([], 0, () => new THREE.Color());
      this.previewOrigin = null;
      return;
    }
    const t = this.selectedTemplate();
    const origin = originForTarget(t, target.x, target.y, target.z);
    const cells = instanceCells(t, origin);
    let valid = origin[1] >= 1 && origin[1] + t.dimensions.height <= WORLD_HEIGHT;
    const far = Math.hypot(origin[0] + 0.5 - commander.x, origin[1] - commander.y, origin[2] + 0.5 - commander.z) > BLUEPRINT_PLACE_RANGE;
    if (far) valid = false;
    for (const c of cells) if (valid && this.blueprints.isOccupied(c.x, c.y, c.z)) valid = false;
    const flat = cells.flatMap((c) => [c.x, c.y, c.z]);
    this.preview.set(flat, cells.length, (i) => blockColor(cells[i]!.block, valid ? 0x5dff8a : 0xff4a4a, 0.55));
    this.previewOrigin = origin;
    this.previewValid = valid;
  }

  /** Send PLACE_BLUEPRINT for the current preview. Returns true if a request was sent. */
  placeAtPreview(): boolean {
    if (!this.previewOrigin) return false;
    if (!this.previewValid) {
      this.toast('Cannot place here (overlaps a blueprint or too far away).', 'warn');
      return false;
    }
    const e = this.selectedEntry();
    if (e.tab === 'presets') this.send({ t: 'placeBlueprint', presetId: e.template.id, rotation: this.rotation, origin: this.previewOrigin });
    else this.send({ t: 'placeBlueprint', template: e.template, rotation: this.rotation, origin: this.previewOrigin });
    return true;
  }

  // ---------------- custom plan designer ----------------

  beginDrag(cell: THREE.Vector3, mode: 'add' | 'remove'): void {
    this.dragStart = cell.clone();
    this.dragMode = mode;
  }

  updateDrag(cell: THREE.Vector3 | null): void {
    if (!this.dragStart || !cell) { this.dragBox.visible = false; return; }
    const min = this.dragStart.clone().min(cell), max = this.dragStart.clone().max(cell).addScalar(1);
    this.dragBox.visible = true;
    this.dragBox.position.copy(min).add(max).multiplyScalar(0.5);
    this.dragBox.scale.copy(max).sub(min).addScalar(0.02);
    (this.dragBox.material as THREE.LineBasicMaterial).color.setHex(this.dragMode === 'add' ? 0x9fe8ff : 0xff8a8a);
  }

  endDrag(cell: THREE.Vector3 | null): void {
    const start = this.dragStart;
    this.dragStart = null;
    this.dragBox.visible = false;
    if (!start) return;
    const end = cell ?? start;
    if (this.dragMode === 'add') this.addPlanBox(start, end, this.material);
    else this.removePlanBox(start, end);
  }

  get dragging(): boolean {
    return this.dragStart !== null;
  }

  addPlanBox(a: THREE.Vector3, b: THREE.Vector3, type: VoxelType): boolean {
    const min = a.clone().min(b), max = a.clone().max(b);
    const added: PlanCell[] = [];
    for (let y = min.y; y <= max.y; y++)
      for (let z = min.z; z <= max.z; z++)
        for (let x = min.x; x <= max.x; x++) if (y >= 1 && y < WORLD_HEIGHT) added.push({ x, y, z, voxelType: type });
    // Keep the whole plan within the max blueprint bounds.
    const all = [...this.plan.values(), ...added];
    const span = (k: 'x' | 'y' | 'z') => Math.max(...all.map((c) => c[k])) - Math.min(...all.map((c) => c[k])) + 1;
    if (span('x') > BLUEPRINT_MAX_DIM || span('y') > BLUEPRINT_MAX_DIM || span('z') > BLUEPRINT_MAX_DIM) {
      this.toast(`Designs are limited to ${BLUEPRINT_MAX_DIM}x${BLUEPRINT_MAX_DIM}x${BLUEPRINT_MAX_DIM}.`, 'warn');
      return false;
    }
    for (const c of added) this.plan.set(cellKey(c.x, c.y, c.z), c);
    this.planDirty = true;
    this.renderMenu();
    return true;
  }

  removePlanBox(a: THREE.Vector3, b: THREE.Vector3): void {
    const min = a.clone().min(b), max = a.clone().max(b);
    for (let y = min.y; y <= max.y; y++)
      for (let z = min.z; z <= max.z; z++) for (let x = min.x; x <= max.x; x++) this.plan.delete(cellKey(x, y, z));
    this.planDirty = true;
    this.renderMenu();
  }

  hasPlanCell(x: number, y: number, z: number): boolean {
    return this.plan.has(cellKey(x, y, z));
  }

  planTemplate(name = 'Custom Plan'): BlueprintTemplate | null {
    if (this.plan.size === 0) return null;
    return templateFromCells([...this.plan.values()], name, this.authorName());
  }

  /** Enter: normalise the plan to its min corner and send PLACE_BLUEPRINT at that corner. */
  confirmPlan(): boolean {
    const cells = [...this.plan.values()];
    if (cells.length === 0) { this.toast('The plan is empty: click to add voxels first.', 'warn'); return false; }
    for (const c of cells) if (this.blueprints.isOccupied(c.x, c.y, c.z)) { this.toast('The plan overlaps an active blueprint.', 'warn'); return false; }
    const t = templateFromCells(cells, this.nameInput.value.trim() || 'Custom Plan', this.authorName());
    const origin: [number, number, number] = [Math.min(...cells.map((c) => c.x)), Math.min(...cells.map((c) => c.y)), Math.min(...cells.map((c) => c.z))];
    this.send({ t: 'placeBlueprint', template: t, rotation: 0, origin });
    this.plan.clear();
    this.planDirty = true;
    this.renderMenu();
    return true;
  }

  update(): void {
    if (this.planDirty) {
      this.planDirty = false;
      const cells = this.custom || this.plan.size > 0 ? [...this.plan.values()] : [];
      this.hologram.set(cells.flatMap((c) => [c.x, c.y, c.z]), cells.length, (i) => blockColor(VOXEL_TYPES[cells[i]!.voxelType], 0x9fe8ff, 0.3));
      this.hologram.mesh.visible = this.custom || this.plan.size > 0;
    }
  }

  // ---------------- library ----------------

  /** Save the custom plan, or else the targeted active blueprint, under the typed name. */
  save(targetBlueprint: BlueprintTemplate | null): BlueprintTemplate | null {
    const name = this.nameInput.value.trim() || 'My Design';
    let t: BlueprintTemplate | null = null;
    if (this.plan.size > 0) t = this.planTemplate(name);
    else if (targetBlueprint) t = { ...targetBlueprint, id: `custom-${Date.now().toString(36)}`, name, author: this.authorName() };
    if (!t) { this.toast('Nothing to save: draw a Custom Plan [C] or aim at a blueprint.', 'warn'); return null; }
    this.library.push(t);
    saveLibrary(this.library);
    this.selected = PRESET_BLUEPRINTS.length + this.library.length - 1;
    this.toast(`Saved "${t.name}" to your library.`);
    this.renderMenu();
    return t;
  }

  deleteSelected(): void {
    const e = this.selectedEntry();
    if (e.tab !== 'saved') { this.toast('Presets cannot be deleted.', 'warn'); return; }
    this.library = this.library.filter((t) => t.id !== e.template.id);
    saveLibrary(this.library);
    this.select(this.selected - 1);
  }

  /** Export the custom plan (in Custom mode) or the selected blueprint as a .json download. */
  exportJson(): string | null {
    const t = this.custom && this.plan.size > 0 ? this.planTemplate(this.nameInput.value.trim() || 'Custom Plan') : this.selectedEntry().template;
    if (!t) return null;
    return downloadTemplate(t);
  }

  importText(text: string): boolean {
    const r = parseImport(text);
    if (!r.ok) { this.toast(`Import failed: ${r.error}`, 'warn'); return false; }
    this.library.push(r.template);
    saveLibrary(this.library);
    this.selected = PRESET_BLUEPRINTS.length + this.library.length - 1;
    this.toast(`Imported "${r.template.name}" (${r.template.entries.length} voxels).`);
    this.renderMenu();
    return true;
  }

  // ---------------- HUD ----------------

  private readonly menu = document.getElementById('build-menu')!;
  private readonly nameInput = document.getElementById('bp-name') as HTMLInputElement;
  private readonly fileInput = document.getElementById('import-file') as HTMLInputElement;

  private bindDom(): void {
    document.getElementById('bp-save')!.onclick = () => this.save(this.onSaveTarget());
    document.getElementById('bp-export')!.onclick = () => this.exportJson();
    document.getElementById('bp-import')!.onclick = () => this.fileInput.click();
    document.getElementById('bp-delete')!.onclick = () => this.deleteSelected();
    this.fileInput.onchange = async () => {
      const f = this.fileInput.files?.[0];
      if (f) this.importText(await f.text());
      this.fileInput.value = '';
    };
    this.menu.addEventListener('click', (e) => {
      const li = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null;
      if (li) this.select(Number(li.dataset.i));
    });
  }

  /** Set by main: the template of the blueprint currently under the crosshair. */
  onSaveTarget: () => BlueprintTemplate | null = () => null;

  renderMenu(): void {
    this.menu.classList.toggle('hidden', !this.active);
    if (!this.active) return;
    const modeLabel = this.custom ? 'Custom Plan [C]' : this.selectedEntry().tab === 'presets' ? 'Presets' : 'Saved Blueprints';
    const e = this.selectedEntry();
    const cost = this.custom ? (this.plan.size ? blueprintCost(this.planTemplate()!) : { wood: 0, stone: 0 }) : blueprintCost(e.template);
    const rows = this.entries().map((x, i) => {
      const d = x.template.dimensions;
      const head = i === 0 ? '<div class="bp-head">Presets</div>' : i === PRESET_BLUEPRINTS.length ? '<div class="bp-head">Saved Blueprints</div>' : '';
      return `${head}<div class="bp-row ${i === this.selected && !this.custom ? 'active' : ''}" data-i="${i}"><span class="key">${i < 9 ? i + 1 : ''}</span>${esc(x.template.name)} <span class="dim">${d.width}×${d.height}×${d.depth}</span></div>`;
    }).join('');
    const savedEmpty = this.library.length === 0 ? '<div class="bp-head">Saved Blueprints</div><div class="dim">None yet: design one with C, then Save.</div>' : '';
    document.getElementById('bp-mode')!.textContent = modeLabel;
    document.getElementById('bp-list')!.innerHTML = rows + savedEmpty;
    document.getElementById('bp-cost')!.textContent = `Cost: ${cost.wood} Wood, ${cost.stone} Stone`;
    document.getElementById('bp-extra')!.innerHTML = this.custom
      ? `Material: <b>${this.material === 'WOOD_PLANK' ? '1 Wood plank' : '2 Cobblestone'}</b> · ${this.plan.size} voxels<br><span class="dim">LMB add (drag = box) · RMB remove · Enter confirm &amp; place</span>`
      : `Rotation: ${this.rotation * 90}° <span class="dim">(R)</span><br><span class="dim">LMB place · C custom plan · X cancel targeted</span>`;
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
