import * as THREE from 'three';
import { glowSprite } from './glow';
import { Item, cellKey, isTool, type Stockpile, type TownInfo, type WorldItem } from '@hearthguard/shared';

const ITEM_GEOS: Record<number, THREE.BufferGeometry> = {
  [Item.LOG]: new THREE.BoxGeometry(0.75, 0.26, 0.26),
  [Item.STONE]: new THREE.BoxGeometry(0.34, 0.28, 0.34),
  [Item.PLANK]: new THREE.BoxGeometry(0.7, 0.08, 0.26),
  [Item.CARPENTER_SAW]: new THREE.BoxGeometry(0.62, 0.16, 0.04),
  [Item.FOOTMAN_SWORD]: new THREE.BoxGeometry(0.09, 0.05, 0.85),
  [Item.IRON]: new THREE.BoxGeometry(0.32, 0.26, 0.3),
  [Item.MANA_SHARD]: new THREE.OctahedronGeometry(0.2),
  [Item.MASON_CHISEL]: new THREE.BoxGeometry(0.08, 0.08, 0.5),
  [Item.RUNESMITH_HAMMER]: new THREE.BoxGeometry(0.3, 0.2, 0.55),
  [Item.KNIGHT_PLATE]: new THREE.BoxGeometry(0.5, 0.55, 0.25),
  [Item.ARCHER_BOW]: new THREE.BoxGeometry(0.06, 0.9, 0.1),
};
const ITEM_MATS: Record<number, THREE.Material> = {
  [Item.LOG]: new THREE.MeshLambertMaterial({ color: 0x7a5130 }),
  [Item.STONE]: new THREE.MeshLambertMaterial({ color: 0x9a948c }),
  [Item.PLANK]: new THREE.MeshLambertMaterial({ color: 0xc8955a }),
  [Item.CARPENTER_SAW]: new THREE.MeshLambertMaterial({ color: 0xd5d8e0, emissive: 0x3a5a80, emissiveIntensity: 0.8 }),
  [Item.FOOTMAN_SWORD]: new THREE.MeshLambertMaterial({ color: 0xe4e8f0, emissive: 0x6a5020, emissiveIntensity: 0.8 }),
  [Item.IRON]: new THREE.MeshLambertMaterial({ color: 0x9a7f6a }),
  [Item.MANA_SHARD]: new THREE.MeshBasicMaterial({ color: 0x7ff0ff }),
  [Item.MASON_CHISEL]: new THREE.MeshLambertMaterial({ color: 0xb9bec5, emissive: 0x404850, emissiveIntensity: 0.8 }),
  [Item.RUNESMITH_HAMMER]: new THREE.MeshLambertMaterial({ color: 0x6fe0ff, emissive: 0x2a6080, emissiveIntensity: 0.9 }),
  [Item.KNIGHT_PLATE]: new THREE.MeshLambertMaterial({ color: 0xd6dde6, emissive: 0x404a58, emissiveIntensity: 0.8 }),
  [Item.ARCHER_BOW]: new THREE.MeshLambertMaterial({ color: 0x8a5a2e, emissive: 0x4a3010, emissiveIntensity: 0.8 }),
};

/** Town props: hearth fire + light, stockpile piles, dropped items, harvest markers. */
export class TownView {
  readonly group = new THREE.Group();
  town: TownInfo | null = null;
  private readonly items = new Map<number, WorldItem>();
  private readonly itemMeshes = new Map<number, THREE.InstancedMesh>();
  readonly marks = new Set<string>();
  private markMesh: THREE.InstancedMesh | null = null;
  private readonly markMat = new THREE.MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0.3, depthWrite: false });
  private readonly markGeo = new THREE.BoxGeometry(1.06, 1.06, 1.06);
  private marksDirty = false;
  private itemsDirty = false;
  private readonly fire = new THREE.Group();
  private readonly fireLight = new THREE.PointLight(0xff9a40, 6, 16, 1.6);
  private readonly pileLogs: THREE.InstancedMesh;
  private readonly pileStones: THREE.InstancedMesh;
  private stockpile: Stockpile = { wood: 0, stone: 0, iron: 0, mana: 0 };

  constructor() {
    const flameA = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.9, 6), new THREE.MeshBasicMaterial({ color: 0xff8a2a, toneMapped: false }));
    const flameB = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.6, 6), new THREE.MeshBasicMaterial({ color: 0xffe27a, toneMapped: false }));
    flameA.position.y = 0.45; flameB.position.y = 0.4;
    flameA.name = 'a'; flameB.name = 'b';
    const stones = new THREE.InstancedMesh(new THREE.BoxGeometry(0.28, 0.22, 0.28), new THREE.MeshLambertMaterial({ color: 0x77706a }), 8);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      stones.setMatrixAt(i, new THREE.Matrix4().makeRotationY(a).setPosition(Math.cos(a) * 0.42, 0.11, Math.sin(a) * 0.42));
    }
    const halo = glowSprite(0xff9a40, 3.2, 0.55);
    halo.position.y = 0.55;
    halo.name = 'halo';
    this.fire.add(flameA, flameB, stones, this.fireLight, halo);
    this.fireLight.position.y = 1.0;
    this.fire.visible = false;
    this.group.add(this.fire);
    this.pileLogs = new THREE.InstancedMesh(ITEM_GEOS[Item.LOG]!, ITEM_MATS[Item.LOG]!, 5 * 6);
    this.pileStones = new THREE.InstancedMesh(ITEM_GEOS[Item.STONE]!, ITEM_MATS[Item.STONE]!, 4 * 8);
    for (const m of [this.pileLogs, this.pileStones]) { m.count = 0; m.castShadow = true; m.frustumCulled = false; this.group.add(m); }
  }

  setTown(t: TownInfo): void {
    this.town = t;
    const [x, y, z] = t.hearth;
    this.fire.position.set(x + 0.5, y + 1, z + 0.5);
    this.fire.visible = true;
    this.renderPiles();
  }

  setStockpile(s: Stockpile): void {
    this.stockpile = { ...s };
    this.renderPiles();
  }

  /** Physical piles on the stockpile pad: logs on the first 5 cells, stones on the rest (visual cap). */
  private renderPiles(): void {
    if (!this.town) return;
    const cells = this.town.stockpile;
    const m = new THREE.Matrix4();
    let n = 0;
    for (let i = 0; i < Math.min(this.stockpile.wood, 30); i++) {
      const c = cells[Math.floor(i / 6) % 5]!;
      const layer = Math.floor((i % 6) / 2), side = i % 2;
      m.makeRotationY(layer % 2 ? Math.PI / 2 : 0).setPosition(c[0] + 0.5 + (layer % 2 ? (side - 0.5) * 0.3 : 0), c[1] + 1.13 + layer * 0.26, c[2] + 0.5 + (layer % 2 ? 0 : (side - 0.5) * 0.3));
      this.pileLogs.setMatrixAt(n++, m);
    }
    this.pileLogs.count = n;
    this.pileLogs.instanceMatrix.needsUpdate = true;
    n = 0;
    for (let i = 0; i < Math.min(this.stockpile.stone, 32); i++) {
      const c = cells[5 + (Math.floor(i / 8) % 4)]!;
      const k = i % 8, layer = Math.floor(k / 4), q = k % 4;
      m.makeTranslation(c[0] + 0.3 + (q % 2) * 0.4, c[1] + 1.14 + layer * 0.28, c[2] + 0.3 + Math.floor(q / 2) * 0.4);
      this.pileStones.setMatrixAt(n++, m);
    }
    this.pileStones.count = n;
    this.pileStones.instanceMatrix.needsUpdate = true;
  }

  setItems(added: WorldItem[], removed: number[]): void {
    for (const id of removed) this.items.delete(id);
    for (const it of added) this.items.set(it.id, it);
    this.itemsDirty = true;
  }

  itemList(): WorldItem[] {
    return [...this.items.values()];
  }

  setMarks(added: number[], removed: number[]): void {
    for (let i = 0; i < removed.length; i += 3) this.marks.delete(cellKey(removed[i]!, removed[i + 1]!, removed[i + 2]!));
    for (let i = 0; i < added.length; i += 3) this.marks.add(cellKey(added[i]!, added[i + 1]!, added[i + 2]!));
    this.marksDirty = true;
  }

  /** 0 by day, 1 at night: the hearth burns brighter and reaches further after dark. */
  night = 0;

  update(time: number): void {
    // Flickering hearth fire.
    const a = this.fire.getObjectByName('a')!, b = this.fire.getObjectByName('b')!;
    const f = 1 + Math.sin(time * 0.013) * 0.08 + Math.sin(time * 0.031) * 0.06;
    a.scale.set(1, f, 1); b.scale.set(1, 2 - f, 1);
    const halo = this.fire.getObjectByName('halo') as THREE.Sprite;
    const hs = (2.6 + this.night * 3.2) * (0.94 + f * 0.06);
    halo.scale.set(hs, hs, 1);
    (halo.material as THREE.SpriteMaterial).opacity = 0.35 + this.night * 0.45;
    this.fireLight.intensity = (5.5 + Math.sin(time * 0.02) * 0.8 + Math.sin(time * 0.047) * 0.5) * (1 + this.night * 1.6);
    this.fireLight.distance = 16 + this.night * 12;
    this.fireLight.color.setHex(this.night > 0.5 ? 0xff8a30 : 0xff9a40);
    this.markMat.opacity = 0.22 + Math.sin(time * 0.006) * 0.1;
    if (this.itemsDirty) this.rebuildItems(time);
    else this.animateTools(time);
    if (this.marksDirty) this.rebuildMarks();
  }

  private rebuildItems(time: number): void {
    this.itemsDirty = false;
    const byType = new Map<number, WorldItem[]>();
    for (const it of this.items.values()) (byType.get(it.item) ?? byType.set(it.item, []).get(it.item)!).push(it);
    for (const [type, mesh] of this.itemMeshes) if (!byType.has(type)) { mesh.count = 0; }
    for (const [type, list] of byType) {
      let mesh = this.itemMeshes.get(type);
      if (!mesh || mesh.instanceMatrix.count < list.length) {
        if (mesh) { this.group.remove(mesh); mesh.dispose(); }
        mesh = new THREE.InstancedMesh(ITEM_GEOS[type]!, ITEM_MATS[type]!, Math.max(16, list.length * 2));
        mesh.castShadow = true;
        mesh.frustumCulled = false;
        this.itemMeshes.set(type, mesh);
        this.group.add(mesh);
      }
      mesh.count = list.length;
      mesh.userData.list = list;
    }
    this.animateTools(time, true);
  }

  private animateTools(time: number, all = false): void {
    const m = new THREE.Matrix4();
    for (const [type, mesh] of this.itemMeshes) {
      const tool = isTool(type) || type === Item.MANA_SHARD;
      if (!tool && !all) continue;
      const list = (mesh.userData.list ?? []) as WorldItem[];
      list.forEach((it, i) => {
        const yaw = (it.id * 2.399) % (Math.PI * 2) + (tool ? time * 0.0015 : 0);
        const lift = tool ? 0.45 + Math.sin(time * 0.004 + it.id) * 0.08 : 0.14;
        m.makeRotationY(yaw).setPosition(it.x, it.y + lift, it.z);
        mesh.setMatrixAt(i, m);
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  private rebuildMarks(): void {
    this.marksDirty = false;
    if (this.markMesh) { this.group.remove(this.markMesh); this.markMesh.dispose(); this.markMesh = null; }
    if (this.marks.size === 0) return;
    const mesh = new THREE.InstancedMesh(this.markGeo, this.markMat, this.marks.size);
    let i = 0;
    const m = new THREE.Matrix4();
    for (const k of this.marks) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      mesh.setMatrixAt(i++, m.makeTranslation(x + 0.5, y + 0.5, z + 0.5));
    }
    mesh.renderOrder = 3;
    mesh.frustumCulled = false;
    this.markMesh = mesh;
    this.group.add(mesh);
  }
}
