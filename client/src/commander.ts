import * as THREE from 'three';
import { CHASSIS_INFO, type ChassisId } from '@hearthguard/shared';
import { glowSprite } from './glow';
import { VoxelGrid, vhash } from './voxelModel';

/**
 * Shared voxel models (1/14 m grid) so every Commander re-uses the same GPU buffers. Stone is hand-shaded voxel by
 * voxel from a few tones; team-coloured parts are modelled in white/grey and tinted by their material.
 */
const U = 1 / 14;
const STONE_TONES = [0x9c9083, 0x928678, 0xa89c8e];
const DARK_TONES = [0x766a5e, 0x6c6155, 0x80746a];
const tone = (tones: number[], s: number) => (x: number, y: number, z: number) => tones[Math.floor(vhash(x, y, z, s) * tones.length)]!;
const grid = () => new VoxelGrid();
const GEO = {
  leg: grid().box(0, 0, 0, 4, 9, 5, tone(DARK_TONES, 1)).geometry(U, 2, 9, 2.5),
  foot: grid().box(0, 0, 0, 5, 2, 6, tone(STONE_TONES, 2)).geometry(U, 2.5, 9, 2.5),
  arm: grid().box(0, 0, 0, 3, 8, 4, tone(STONE_TONES, 3)).geometry(U, 1.5, 8, 2),
  fist: grid().box(0, 0, 0, 4, 4, 4, tone(DARK_TONES, 4)).geometry(U, 2, 9, 2),
  torso: grid().box(0, 0, 0, 12, 10, 8, tone(STONE_TONES, 5)).trimVerticalEdges(0, 0, 0, 12, 10, 8).geometry(U, 6, 5, 4),
  pad: grid().box(0, 0, 0, 5, 3, 6, (x, y, z) => (y === 0 ? 0xc8c8c8 : vhash(x, y, z, 6) < 0.25 ? 0xe4e4e4 : 0xffffff)).trimTopEdges(0, 2, 0, 5, 6).geometry(U, 2.5, 1.5, 3),
  head: grid().box(0, 0, 0, 9, 7, 8, tone(STONE_TONES, 7)).trimTopEdges(0, 6, 0, 9, 8).trimVerticalEdges(0, 0, 0, 9, 7, 8).geometry(U, 4.5, 3.5, 4),
  eye: grid().box(0, 0, 0, 2, 1, 1, 0xffffff).geometry(U, 1, 0.5, 0.5),
  rune: grid().box(0, 0, 0, 3, 3, 1, (x, y) => (x === 1 || y === 1 ? 0xffffff : null)).geometry(U, 1.5, 1.5, 0.5),
  crest: grid().box(0, 0, 0, 1, 2, 5, (_x, y, z) => (y === 1 && (z === 0 || z === 4) ? null : 0xffffff)).geometry(U, 0.5, 1, 2.5),
  moss: grid().box(0, 0, 0, 6, 1, 5, (x, y, z) => (vhash(x, y, z, 8) < 0.2 ? null : vhash(x, y, z, 9) < 0.4 ? 0x5e8a34 : 0x6f9e3e)).box(1, 1, 1, 4, 2, 3, 0x7cae46).geometry(U, 3, 0.5, 2.5),
  mossSmall: grid().box(0, 0, 0, 3, 1, 3, (x, y, z) => (vhash(x, y, z, 10) < 0.3 ? 0x5e8a34 : 0x6f9e3e)).geometry(U, 1.5, 0.5, 1.5),
};
const STONE = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
const STONE_DARK = STONE;
const MOSS = STONE;
const RUNE = new THREE.MeshLambertMaterial({ color: 0x7ff6ff, emissive: 0x3fd8ff, emissiveIntensity: 1.6 });

export interface CommanderMesh {
  root: THREE.Group;
  legL: THREE.Object3D;
  legR: THREE.Object3D;
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  phase: number;
  /** Seconds left in the current melee swing. */
  attackT: number;
  downed: boolean;
  /** Smoothed 0..1 how far the chassis has toppled. */
  topple: number;
  rune: THREE.MeshLambertMaterial;
  /** Halo sprite over the rune eyes (tinted to the chassis rune colour). */
  halo: THREE.Sprite;
  kit: THREE.Group;
  chassis: ChassisId | null;
}

/**
 * A chunky Rune-Construct Commander: big carved-stone head with two glowing rune eyes, barrel torso, stubby legs,
 * moss growing on the crown and shoulders, team-coloured pauldrons and crest. Origin at feet, facing +Z.
 */
export function createCommanderMesh(color: number, name?: string): CommanderMesh {
  const accent = new THREE.MeshLambertMaterial({ color, vertexColors: true });
  const root = new THREE.Group();
  const part = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = root) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const legL = new THREE.Group(); legL.position.set(-0.19, 0.64, 0); root.add(legL);
  const legR = new THREE.Group(); legR.position.set(0.19, 0.64, 0); root.add(legR);
  part(GEO.leg, STONE_DARK, 0, 0, 0, legL);
  part(GEO.leg, STONE_DARK, 0, 0, 0, legR);
  part(GEO.foot, STONE, 0, 0, 0, legL);
  part(GEO.foot, STONE, 0, 0, 0, legR);
  part(GEO.torso, STONE, 0, 0.98, 0);
  const rune = RUNE.clone();
  part(GEO.rune, rune, 0, 1.0, 0.29);
  const armL = new THREE.Group(); armL.position.set(-0.55, 1.24, 0); root.add(armL);
  const armR = new THREE.Group(); armR.position.set(0.55, 1.24, 0); root.add(armR);
  part(GEO.arm, STONE, 0, 0, 0, armL);
  part(GEO.arm, STONE, 0, 0, 0, armR);
  part(GEO.fist, STONE_DARK, 0, 0, 0, armL);
  part(GEO.fist, STONE_DARK, 0, 0, 0, armR);
  part(GEO.pad, accent, -0.53, 1.33, 0);
  part(GEO.pad, accent, 0.53, 1.33, 0);
  part(GEO.mossSmall, MOSS, -0.55, 1.45, -0.05);
  part(GEO.head, STONE, 0, 1.6, 0.02);
  part(GEO.eye, rune, -0.14, 1.63, 0.3);
  part(GEO.eye, rune, 0.14, 1.63, 0.3);
  part(GEO.moss, MOSS, 0.05, 1.88, -0.03);
  part(GEO.crest, accent, 0, 1.98, -0.02);
  const halo = glowSprite(0x7ff6ff, 0.9, 0.55);
  halo.position.set(0, 1.63, 0.36);
  root.add(halo);
  if (name) root.add(makeNameTag(name, color));
  const kit = new THREE.Group();
  root.add(kit);
  const mesh: CommanderMesh = { root, legL, legR, armL, armR, phase: 0, attackT: 0, downed: false, topple: 0, rune, halo, kit, chassis: null };
  setChassis(mesh, 'vanguard');
  return mesh;
}

const WOOD = new THREE.MeshLambertMaterial({ color: 0x7a5230 });
const IRON = new THREE.MeshLambertMaterial({ color: 0x5c6670 });
const BRASS = new THREE.MeshLambertMaterial({ color: 0xc9a24c });
const CLOTH = new THREE.MeshLambertMaterial({ color: 0x5f7a3a });

/**
 * Chassis silhouettes so teammates can read roles at a glance:
 *  Vanguard - tower shield on the left arm, heavy spiked pauldrons, cyan runes.
 *  Mason    - big rune-hammer across the back and a tool belt, amber runes.
 *  Steward  - laden pack frame with a crate and a lantern mast, green runes.
 */
export function setChassis(c: CommanderMesh, chassis: ChassisId): void {
  if (c.chassis === chassis) return;
  c.chassis = chassis;
  c.kit.clear();
  for (const g of [...c.armL.children]) if (g.userData.kit) c.armL.remove(g);
  const col = CHASSIS_INFO[chassis].rune;
  c.rune.color.setHex(col);
  c.rune.emissive.setHex(col);
  (c.halo.material as THREE.SpriteMaterial).color.setHex(col);
  const add = (parent: THREE.Object3D, w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, rx = 0, rz = 0) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, 0, rz);
    m.castShadow = true;
    m.userData.kit = true;
    parent.add(m);
    return m;
  };
  if (chassis === 'vanguard') {
    add(c.armL, 0.1, 0.78, 0.6, IRON, -0.16, -0.38, 0.08);
    add(c.armL, 0.04, 0.5, 0.36, c.rune, -0.22, -0.38, 0.08);
    add(c.kit, 0.38, 0.12, 0.42, IRON, -0.5, 1.47, 0);
    add(c.kit, 0.38, 0.12, 0.42, IRON, 0.5, 1.47, 0);
    add(c.kit, 0.06, 0.22, 0.06, IRON, -0.58, 1.6, 0);
    add(c.kit, 0.06, 0.22, 0.06, IRON, 0.58, 1.6, 0);
  } else if (chassis === 'mason') {
    add(c.kit, 0.1, 0.95, 0.1, WOOD, 0, 1.15, -0.3, 0, 0.7);
    add(c.kit, 0.38, 0.24, 0.24, IRON, -0.3, 1.5, -0.32, 0, 0.7);
    add(c.kit, 0.1, 0.12, 0.26, c.rune, -0.3, 1.5, -0.32, 0, 0.7);
    add(c.kit, 0.78, 0.1, 0.5, WOOD, 0, 0.74, 0);
    add(c.kit, 0.12, 0.2, 0.08, BRASS, 0.26, 0.66, 0.26);
    add(c.kit, 0.12, 0.2, 0.08, IRON, -0.2, 0.66, 0.26);
  } else {
    add(c.kit, 0.56, 0.6, 0.26, CLOTH, 0, 1.05, -0.37);
    add(c.kit, 0.42, 0.3, 0.3, WOOD, 0, 1.5, -0.4);
    add(c.kit, 0.04, 0.7, 0.04, WOOD, 0.24, 1.85, -0.42);
    add(c.kit, 0.12, 0.14, 0.12, c.rune, 0.24, 2.22, -0.42);
    add(c.kit, 0.2, 0.18, 0.16, BRASS, -0.32, 0.8, 0.12);
  }
}

/** Swing limbs according to horizontal speed (voxels/s). */
export function animateCommander(c: CommanderMesh, speed: number, airborne: boolean, dt: number): void {
  c.phase += dt * Math.min(speed, 9) * 1.9;
  const amp = airborne ? 0.5 : Math.min(speed / 6, 1) * 0.7;
  const s = Math.sin(c.phase) * amp;
  c.legL.rotation.x = s;
  c.legR.rotation.x = -s;
  c.armL.rotation.x = -s * 0.8;
  c.armR.rotation.x = s * 0.8;
  if (c.attackT > 0) {
    c.attackT = Math.max(0, c.attackT - dt);
    const k = 1 - c.attackT / 0.35; // 0..1 through the swing
    c.armR.rotation.x = -2.6 + Math.sin(k * Math.PI) * -0.2 + k * 3.2;
  }
  // A downed Rune-Construct topples forward and its limbs go slack.
  c.topple += ((c.downed ? 1 : 0) - c.topple) * Math.min(1, dt * 6);
  c.root.rotation.x = c.topple * (Math.PI / 2 - 0.15);
  if (c.downed) { c.legL.rotation.x = c.legR.rotation.x = 0; c.armL.rotation.x = c.armR.rotation.x = -0.3; }
}

function makeNameTag(text: string, color: number): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.font = 'bold 30px Trebuchet MS, sans-serif';
  const w = Math.min(248, ctx.measureText(text).width + 28);
  ctx.fillStyle = 'rgba(40,26,16,0.7)';
  ctx.beginPath();
  ctx.roundRect((256 - w) / 2, 10, w, 44, 12);
  ctx.fill();
  ctx.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 33);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, toneMapped: false }));
  sprite.scale.set(2, 0.5, 1);
  sprite.position.y = 2.45;
  sprite.renderOrder = 10;
  return sprite;
}
