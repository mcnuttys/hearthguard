import * as THREE from 'three';

/** Shared geometries/materials so every Commander re-uses the same GPU buffers. */
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const GEO = {
  leg: box(0.26, 0.7, 0.3).translate(0, -0.35, 0),
  arm: box(0.2, 0.62, 0.22).translate(0, -0.31, 0),
  torso: box(0.72, 0.62, 0.46),
  pad: box(0.3, 0.16, 0.36),
  head: box(0.44, 0.36, 0.42),
  visor: box(0.32, 0.07, 0.02),
  rune: box(0.18, 0.18, 0.02),
  crest: box(0.08, 0.14, 0.3),
};
const STONE = new THREE.MeshLambertMaterial({ color: 0x8d8378 });
const STONE_DARK = new THREE.MeshLambertMaterial({ color: 0x6c645b });
const RUNE = new THREE.MeshLambertMaterial({ color: 0x7ff6ff, emissive: 0x3fd8ff, emissiveIntensity: 1.4 });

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
}

/** A small Rune-Construct Commander: stone golem body, team-coloured pauldrons, glowing rune visor. Origin at feet, facing +Z. */
export function createCommanderMesh(color: number, name?: string): CommanderMesh {
  const accent = new THREE.MeshLambertMaterial({ color });
  const root = new THREE.Group();
  const part = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = root) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const legL = new THREE.Group(); legL.position.set(-0.17, 0.7, 0); root.add(legL);
  const legR = new THREE.Group(); legR.position.set(0.17, 0.7, 0); root.add(legR);
  part(GEO.leg, STONE_DARK, 0, 0, 0, legL);
  part(GEO.leg, STONE_DARK, 0, 0, 0, legR);
  part(GEO.torso, STONE, 0, 1.01, 0);
  part(GEO.rune, RUNE, 0, 1.06, 0.24);
  const armL = new THREE.Group(); armL.position.set(-0.47, 1.28, 0); root.add(armL);
  const armR = new THREE.Group(); armR.position.set(0.47, 1.28, 0); root.add(armR);
  part(GEO.arm, STONE, 0, 0, 0, armL);
  part(GEO.arm, STONE, 0, 0, 0, armR);
  part(GEO.pad, accent, -0.47, 1.33, 0);
  part(GEO.pad, accent, 0.47, 1.33, 0);
  part(GEO.head, STONE, 0, 1.52, 0.02);
  part(GEO.visor, RUNE, 0, 1.55, 0.24);
  part(GEO.crest, accent, 0, 1.76, 0);
  if (name) root.add(makeNameTag(name, color));
  return { root, legL, legR, armL, armR, phase: 0, attackT: 0, downed: false, topple: 0 };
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
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set(2, 0.5, 1);
  sprite.position.y = 2.3;
  sprite.renderOrder = 10;
  return sprite;
}
