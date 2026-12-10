import * as THREE from 'three';
import { BLOCKS } from '@hearthguard/shared';

const UNIT = new THREE.BoxGeometry(1, 1, 1);
const tmp = new THREE.Object3D();
const tmpColor = new THREE.Color();

/** A growable InstancedMesh of unit cubes positioned on voxel cells, with per-instance colour. */
export class VoxelInstances {
  mesh: THREE.InstancedMesh;
  private capacity: number;

  constructor(readonly parent: THREE.Object3D, readonly material: THREE.Material, capacity = 64, private readonly scale = 1.0) {
    this.capacity = capacity;
    this.mesh = this.create(capacity);
  }

  private create(capacity: number): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(UNIT, this.material, capacity);
    m.count = 0;
    m.frustumCulled = false;
    m.renderOrder = 2;
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    this.parent.add(m);
    return m;
  }

  /** Replace all instances. `color(i)` returns a linear THREE.Color for cell i. */
  set(cells: ArrayLike<number>, count: number, color: (i: number) => THREE.Color): void {
    if (count > this.capacity) {
      this.parent.remove(this.mesh);
      this.mesh.dispose();
      this.capacity = Math.max(count, this.capacity * 2);
      this.mesh = this.create(this.capacity);
    }
    for (let i = 0; i < count; i++) {
      tmp.position.set(cells[i * 3]! + 0.5, cells[i * 3 + 1]! + 0.5, cells[i * 3 + 2]! + 0.5);
      tmp.scale.setScalar(this.scale);
      tmp.updateMatrix();
      this.mesh.setMatrixAt(i, tmp.matrix);
      this.mesh.setColorAt(i, color(i));
    }
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.parent.remove(this.mesh);
    this.mesh.dispose();
  }
}

/** Linear colour of a block's top face, optionally blended toward a tint. */
export function blockColor(block: number, tint?: number, amount = 0): THREE.Color {
  tmpColor.setHex(BLOCKS[block]?.side ?? 0xffffff);
  if (tint !== undefined) tmpColor.lerp(new THREE.Color(tint), amount);
  return tmpColor;
}
