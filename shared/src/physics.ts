import { isSolid } from './blocks';
import { GRAVITY, PLAYER_HALF_WIDTH, PLAYER_HEIGHT, TERMINAL_VELOCITY } from './constants';

export type BlockGetter = (x: number, y: number, z: number) => number;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

const EPS = 1e-4;

/** True if the box [min, max) overlaps any solid voxel. */
export function boxHitsSolid(get: BlockGetter, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): boolean {
  const x0 = Math.floor(minX), x1 = Math.floor(maxX - EPS);
  const y0 = Math.floor(minY), y1 = Math.floor(maxY - EPS);
  const z0 = Math.floor(minZ), z1 = Math.floor(maxZ - EPS);
  for (let y = y0; y <= y1; y++)
    for (let z = z0; z <= z1; z++)
      for (let x = x0; x <= x1; x++) if (isSolid(get(x, y, z))) return true;
  return false;
}

/** True if a Commander standing at feet position p overlaps solid voxels. */
export function commanderHitsSolid(get: BlockGetter, p: Vec3): boolean {
  const h = PLAYER_HALF_WIDTH;
  return boxHitsSolid(get, p.x - h, p.y, p.z - h, p.x + h, p.y + PLAYER_HEIGHT, p.z + h);
}

/** True if a Commander at p overlaps voxel cell (bx, by, bz). */
export function commanderOverlapsCell(p: Vec3, bx: number, by: number, bz: number): boolean {
  const h = PLAYER_HALF_WIDTH;
  return p.x + h > bx && p.x - h < bx + 1 && p.y + PLAYER_HEIGHT > by && p.y < by + 1 && p.z + h > bz && p.z - h < bz + 1;
}

/**
 * Integrates gravity and moves an axis-aligned Commander through the voxel world, resolving
 * collisions one axis at a time (Y, then X, then Z). Mutates pos and vel. Returns onGround.
 */
export function stepCommander(get: BlockGetter, pos: Vec3, vel: Vec3, dt: number): boolean {
  vel.y = Math.max(vel.y - GRAVITY * dt, -TERMINAL_VELOCITY);
  let onGround = false;
  // Sub-step so a single frame never moves more than ~0.45 voxels on any axis.
  const maxDelta = Math.max(Math.abs(vel.x), Math.abs(vel.y), Math.abs(vel.z)) * dt;
  const steps = Math.max(1, Math.ceil(maxDelta / 0.45));
  const sdt = dt / steps;
  const h = PLAYER_HALF_WIDTH;
  for (let i = 0; i < steps; i++) {
    // Y
    let ny = pos.y + vel.y * sdt;
    if (boxHitsSolid(get, pos.x - h, ny, pos.z - h, pos.x + h, ny + PLAYER_HEIGHT, pos.z + h)) {
      if (vel.y < 0) {
        ny = Math.floor(ny) + 1;
        onGround = true;
      } else {
        ny = Math.ceil(ny + PLAYER_HEIGHT) - 1 - PLAYER_HEIGHT - EPS;
      }
      if (boxHitsSolid(get, pos.x - h, ny, pos.z - h, pos.x + h, ny + PLAYER_HEIGHT, pos.z + h)) ny = pos.y;
      vel.y = 0;
    }
    pos.y = ny;
    // X
    let nx = pos.x + vel.x * sdt;
    if (boxHitsSolid(get, nx - h, pos.y, pos.z - h, nx + h, pos.y + PLAYER_HEIGHT, pos.z + h)) {
      nx = vel.x > 0 ? Math.floor(nx + h) - h - EPS : Math.floor(nx - h) + 1 + h + EPS;
      if (boxHitsSolid(get, nx - h, pos.y, pos.z - h, nx + h, pos.y + PLAYER_HEIGHT, pos.z + h)) nx = pos.x;
      vel.x = 0;
    }
    pos.x = nx;
    // Z
    let nz = pos.z + vel.z * sdt;
    if (boxHitsSolid(get, pos.x - h, pos.y, nz - h, pos.x + h, pos.y + PLAYER_HEIGHT, nz + h)) {
      nz = vel.z > 0 ? Math.floor(nz + h) - h - EPS : Math.floor(nz - h) + 1 + h + EPS;
      if (boxHitsSolid(get, pos.x - h, pos.y, nz - h, pos.x + h, pos.y + PLAYER_HEIGHT, nz + h)) nz = pos.z;
      vel.z = 0;
    }
    pos.z = nz;
  }
  return onGround;
}
