import * as THREE from 'three';
import {
  Block, CommanderState, JUMP_VELOCITY, PLAYER_EYE, SPRINT_SPEED, WALK_SPEED, isSolid, raycastVoxels, stepCommander,
  toChunk, type BlockGetter,
} from '@hearthguard/shared';

export interface InputState {
  forward: number; // -1..1
  right: number; // -1..1
  jump: boolean;
  sprint: boolean;
}

/** Locally predicted Commander: physics is run on the client and the resulting pose is validated by the server. */
export class LocalCommander {
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  yaw = 0;
  onGround = false;
  state: number = CommanderState.Idle;

  update(dt: number, input: InputState, camYaw: number, get: BlockGetter): void {
    // Camera-relative movement on the XZ plane.
    const fx = -Math.sin(camYaw), fz = -Math.cos(camYaw);
    const rx = -fz, rz = fx;
    let mx = fx * input.forward + rx * input.right;
    let mz = fz * input.forward + rz * input.right;
    const len = Math.hypot(mx, mz);
    const speed = input.sprint ? SPRINT_SPEED : WALK_SPEED;
    if (len > 0) { mx /= len; mz /= len; }
    // Responsive acceleration on the ground, softer in the air.
    const accel = this.onGround ? 18 : 6;
    const blend = 1 - Math.exp(-accel * dt);
    this.vel.x += (mx * speed - this.vel.x) * blend;
    this.vel.z += (mz * speed - this.vel.z) * blend;
    if (input.jump && this.onGround) this.vel.y = JUMP_VELOCITY;
    this.onGround = stepCommander(get, this.pos, this.vel, dt);
    if (len > 0) {
      const target = Math.atan2(mx, mz);
      let d = target - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * (1 - Math.exp(-14 * dt));
    }
    const hs = Math.hypot(this.vel.x, this.vel.z);
    this.state = !this.onGround ? CommanderState.Airborne : hs > 0.5 ? CommanderState.Walking : CommanderState.Idle;
  }
}

/** Smooth third-person orbit camera that follows the Commander and avoids clipping into terrain. */
export class FollowCamera {
  yaw = Math.PI; // orbit angle around the Commander
  pitch = 0.62; // radians above horizontal: a raised, diorama-style view
  distance = 12;
  /** Strategic zoom 0 (over the shoulder) .. 1 (high top-down tactical view), eased toward zoomTarget. */
  zoom = 0;
  zoomTarget = 0;
  /** Extra pull-back distance this frame (for fog and tactical scaling). */
  extra = 0;
  private readonly smoothed = new THREE.Vector3();
  private initialised = false;

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  rotate(dx: number, dy: number): void {
    this.yaw -= dx * 0.0032;
    this.pitch = Math.min(1.25, Math.max(-0.35, this.pitch + dy * 0.0028));
  }

  zoomBy(delta: number): void {
    this.zoomTarget = Math.min(1, Math.max(0, this.zoomTarget + delta));
  }

  /** 0..1: how far into the tactical (strategic map) view the camera is. */
  get tactical(): number {
    const t = Math.min(1, Math.max(0, (this.zoom - 0.4) / 0.2));
    return t * t * (3 - 2 * t);
  }

  update(dt: number, target: THREE.Vector3, get: BlockGetter): void {
    this.zoom += (this.zoomTarget - this.zoom) * (1 - Math.exp(-7 * dt));
    if (Math.abs(this.zoom - this.zoomTarget) < 1e-4) this.zoom = this.zoomTarget;
    const focus = new THREE.Vector3(target.x, target.y + PLAYER_EYE + 0.25, target.z);
    if (!this.initialised) { this.smoothed.copy(focus); this.initialised = true; }
    this.smoothed.lerp(focus, 1 - Math.exp(-16 * dt));
    // Pull back and tip toward straight down as the zoom rises; one continuous move, no cuts.
    const z = this.zoom;
    this.extra = (64 - this.distance) * Math.pow(z, 1.4);
    const tip = Math.min(1, Math.max(0, (z - 0.05) / 0.6));
    const pitch = this.pitch + (1.4 - this.pitch) * (tip * tip * (3 - 2 * tip));
    const dir = new THREE.Vector3(Math.sin(this.yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(this.yaw) * Math.cos(pitch));
    let dist = this.distance + this.extra;
    if (z < 0.3) {
      const hit = raycastVoxels(get, this.smoothed.x, this.smoothed.y, this.smoothed.z, dir.x, dir.y, dir.z, dist, cameraBlocks);
      if (hit) dist = Math.max(0.6, hit.distance - 0.3);
    }
    this.camera.position.copy(this.smoothed).addScaledVector(dir, dist);
    this.camera.lookAt(this.smoothed);
  }
}

/** The camera passes through foliage so groves never shove it into the Commander's back. */
const cameraBlocks = (id: number) => isSolid(id) && id !== Block.LEAVES;

export const commanderChunkReady = (pos: THREE.Vector3, isLoaded: (cx: number, cy: number, cz: number) => boolean): boolean => {
  const cx = toChunk(pos.x), cz = toChunk(pos.z), cy = toChunk(pos.y);
  return isLoaded(cx, Math.max(0, cy), cz) && (cy <= 0 || isLoaded(cx, cy - 1, cz));
};
