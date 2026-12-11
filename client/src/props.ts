import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { VoxelGrid, vhash } from './voxelModel';
import { Block, isSolid, type TownInfo } from '@hearthguard/shared';
import { glowSprite } from './glow';

/**
 * Purely cosmetic town dressing around the Hearth: lantern posts that glow at dusk, split-rail fence corners
 * marking the plaza, and barrels and crates beside the workbenches. Props have no collision; each one hides
 * itself if its cell is built over or the ground under it is dug away.
 */
const rb = (w: number, h: number, d: number, _r = 0) => new THREE.BoxGeometry(w, h, d);
const WOOD = new THREE.MeshLambertMaterial({ color: 0x7a5232 });
const WOOD_LIGHT = new THREE.MeshLambertMaterial({ color: 0xa8784a });
const IRON = new THREE.MeshLambertMaterial({ color: 0x3e3a38 });
const LAMP = new THREE.MeshBasicMaterial({ color: 0xffd58a, toneMapped: false });

const G = {
  post: rb(0.16, 1.7, 0.16, 0.04).translate(0, 0.85, 0),
  arm: rb(0.5, 0.1, 0.1, 0.03).translate(0.2, 1.62, 0),
  lampFrame: mergeGeometries([
    rb(0.32, 0.05, 0.32, 0.02).translate(0, -0.17, 0), rb(0.3, 0.05, 0.3, 0.02).translate(0, 0.16, 0),
    ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => rb(0.045, 0.34, 0.045, 0.015).translate(a! * 0.13, 0, b! * 0.13)),
  ].map((g) => (g.index ? g.toNonIndexed() : g)))!,
  lampCap: new THREE.ConeGeometry(0.26, 0.16, 4).rotateY(Math.PI / 4),
  lampCore: new THREE.BoxGeometry(0.2, 0.24, 0.2),
  fencePost: rb(0.14, 0.75, 0.14, 0.03).translate(0, 0.375, 0),
  rail: rb(1.0, 0.08, 0.07, 0.025),
  // Voxel barrel (1/14 m): a squared-off round with dark iron hoops and staves of slightly different wood.
  barrel: (() => {
    const g = new VoxelGrid();
    for (let y = 0; y < 10; y++) {
      const r = y === 0 || y === 9 ? 3.2 : 3.9;
      for (let x = -4; x < 4; x++) for (let z = -4; z < 4; z++) {
        if (Math.hypot(x + 0.5, z + 0.5) > r) continue;
        const hoop = y === 1 || y === 8;
        g.set(x, y, z, hoop ? 0x3e3a38 : vhash(x, 0, z, 4) < 0.35 ? 0x9a6c40 : 0xa8784a);
      }
    }
    return g.geometry(1 / 14, 0, 0, 0);
  })(),
  crate: rb(0.56, 0.5, 0.56, 0.05).translate(0, 0.25, 0),
  crateLid: rb(0.6, 0.06, 0.6, 0.02).translate(0, 0.52, 0),
};

interface Prop { obj: THREE.Object3D; cell: [number, number, number] }

export class TownProps {
  readonly group = new THREE.Group();
  private props: Prop[] = [];
  private lamps: Array<{ halo: THREE.Sprite; core: THREE.Mesh }> = [];
  private checkTimer = 0;

  constructor(private readonly getBlock: (x: number, y: number, z: number) => number) {}

  private town: TownInfo | null = null;
  private layoutDelay = 0;

  /** Remember the town; props are laid out once the terrain around the Hearth has streamed in. */
  setTown(t: TownInfo): void {
    this.town = t;
    this.layoutDelay = 0.5;
  }

  private layout(t: TownInfo): void {
    for (const p of this.props) this.group.remove(p.obj);
    this.props = [];
    this.lamps = [];
    const [hx, hy, hz] = t.hearth;
    const taken = new Set<string>();
    const k = (x: number, z: number) => `${x},${z}`;
    for (const c of [t.hearth, ...t.stockpile, ...t.workbenches, ...(t.stations ?? []).map((s) => s.at)]) taken.add(k(c[0], c[2]));
    // Keep a one-cell walkway around the hearth and pads free.
    const near = (x: number, z: number) => {
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (taken.has(k(x + dx, z + dz))) return true;
      return false;
    };
    const ground = (x: number, z: number): number | null => {
      for (let y = hy + 3; y >= hy - 4; y--) if (isSolid(this.getBlock(x, y - 1, z)) && !isSolid(this.getBlock(x, y, z)) && !isSolid(this.getBlock(x, y + 1, z))) return y;
      return null;
    };
    const place = (obj: THREE.Object3D, x: number, z: number, maxStep = 1): boolean => {
      const y = ground(x, z);
      if (y === null || Math.abs(y - (hy + 1)) > maxStep + 1) return false;
      obj.position.set(x + 0.5, y, z + 0.5);
      obj.traverse((o) => { o.castShadow = o instanceof THREE.Mesh; o.receiveShadow = true; });
      this.group.add(obj);
      this.props.push({ obj, cell: [x, y, z] });
      return true;
    };

    // Lantern posts on the plaza diagonals.
    for (const [dx, dz] of [[3, 3], [-3, -3], [3, -3], [-3, 3]] as const) {
      const x = hx + dx, z = hz + dz;
      if (taken.has(k(x, z))) continue;
      const g = this.lantern(Math.atan2(-dx, -dz) + Math.PI / 2);
      place(g, x, z);
    }
    // Fence corners framing the plaza.
    for (const [sx, sz] of [[1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
      const cx = hx + sx * 6, cz = hz + sz * 6;
      const cells: Array<[number, number, 'x' | 'z']> = [[cx, cz, 'x'], [cx - sx, cz, 'x'], [cx, cz - sz, 'z'], [cx, cz - 2 * sz, 'z'], [cx - 2 * sx, cz, 'x']];
      for (const [x, z, axis] of cells) if (!near(x, z)) place(this.fence(axis), x, z);
    }
    // Barrels and a crate beside each workbench / station.
    const benches = [...t.workbenches, ...(t.stations ?? []).map((s) => s.at)];
    benches.forEach((b, i) => {
      for (const [dx, dz] of [[2, 0], [0, 2], [-2, 0], [0, -2]] as const) {
        const x = b[0] + dx, z = b[2] + dz;
        if (taken.has(k(x, z))) continue;
        if (place(i % 2 ? this.crate() : this.barrel(), x, z)) break;
      }
    });
  }

  private lantern(yaw: number): THREE.Group {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(G.post, WOOD), new THREE.Mesh(G.arm, WOOD));
    const lamp = new THREE.Group();
    lamp.position.set(0.38, 1.36, 0);
    const frame = new THREE.Mesh(G.lampFrame, IRON);
    const core = new THREE.Mesh(G.lampCore, LAMP.clone());
    const cap = new THREE.Mesh(G.lampCap, IRON);
    cap.position.y = 0.24;
    core.scale.set(1.02, 1, 1.02);
    const halo = glowSprite(0xffb050, 1.6, 0.4);
    lamp.add(frame, core, cap, halo);
    g.add(lamp);
    g.rotation.y = yaw;
    this.lamps.push({ halo, core });
    return g;
  }

  private fence(axis: 'x' | 'z'): THREE.Group {
    const g = new THREE.Group();
    const a = new THREE.Mesh(G.fencePost, WOOD); a.position.x = -0.45;
    const b = new THREE.Mesh(G.fencePost, WOOD); b.position.x = 0.45;
    const r1 = new THREE.Mesh(G.rail, WOOD_LIGHT); r1.position.y = 0.55; r1.rotation.z = 0.03;
    const r2 = new THREE.Mesh(G.rail, WOOD_LIGHT); r2.position.y = 0.28; r2.rotation.z = -0.04;
    g.add(a, b, r1, r2);
    if (axis === 'z') g.rotation.y = Math.PI / 2;
    return g;
  }

  private barrel(): THREE.Group {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(G.barrel, new THREE.MeshLambertMaterial({ vertexColors: true })));
    return g;
  }

  private crate(): THREE.Group {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(G.crate, WOOD_LIGHT), new THREE.Mesh(G.crateLid, WOOD));
    g.rotation.y = 0.3;
    return g;
  }

  /** `night` 0..1: lanterns brighten and their halos swell after dark. */
  update(time: number, night: number, dt: number): void {
    if (this.town && this.layoutDelay > 0) {
      this.layoutDelay -= dt;
      const [hx, hy, hz] = this.town.hearth;
      if (this.layoutDelay <= 0) {
        if (this.getBlock(hx, hy, hz) === Block.HEARTH && this.getBlock(hx + 7, hy - 8, hz + 7) !== Block.AIR && this.getBlock(hx - 7, hy - 8, hz - 7) !== Block.AIR) this.layout(this.town);
        else this.layoutDelay = 0.5;
      }
    }
    const flicker = 1 + Math.sin(time * 0.011) * 0.05 + Math.sin(time * 0.027) * 0.04;
    for (const l of this.lamps) {
      const s = (1.1 + night * 1.9) * flicker;
      l.halo.scale.set(s, s, 1);
      (l.halo.material as THREE.SpriteMaterial).opacity = 0.25 + night * 0.6;
      (l.core.material as THREE.MeshBasicMaterial).color.setHex(night > 0.3 ? 0xffc870 : 0xf2d6a0);
    }
    // Hide props whose spot was built over or dug out.
    this.checkTimer -= dt;
    if (this.checkTimer > 0) return;
    this.checkTimer = 0.5;
    for (const p of this.props) {
      const [x, y, z] = p.cell;
      p.obj.visible = !isSolid(this.getBlock(x, y, z)) && isSolid(this.getBlock(x, y - 1, z));
    }
  }
}
