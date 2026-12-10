import * as THREE from 'three';

/** Glowing rune build-beams from Commanders' hands to the voxel being solidified. */
export class BeamRenderer {
  readonly group = new THREE.Group();
  private readonly beams = new Map<number, THREE.Group>();
  private readonly outerMat = new THREE.MeshBasicMaterial({ color: 0x48d8ff, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false });
  private readonly coreMat = new THREE.MeshBasicMaterial({ color: 0xe8fdff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
  private readonly geo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2);
  private readonly spark = new THREE.SphereGeometry(0.22, 10, 8);

  /** Show/update the beam for `playerId` from `from` to `to`, or hide it when `to` is null. */
  set(playerId: number, from: THREE.Vector3 | null, to: THREE.Vector3 | null, time: number): void {
    let g = this.beams.get(playerId);
    if (!from || !to) {
      if (g) g.visible = false;
      return;
    }
    if (!g) {
      g = new THREE.Group();
      const outer = new THREE.Mesh(this.geo, this.outerMat);
      const core = new THREE.Mesh(this.geo, this.coreMat);
      const spark = new THREE.Mesh(this.spark, this.outerMat);
      outer.name = 'outer'; core.name = 'core'; spark.name = 'spark';
      g.add(outer, core, spark);
      this.group.add(g);
      this.beams.set(playerId, g);
    }
    g.visible = true;
    const len = from.distanceTo(to);
    const pulse = 1 + Math.sin(time * 0.025 + playerId) * 0.25;
    g.position.copy(from);
    g.lookAt(to);
    g.getObjectByName('outer')!.scale.set(0.13 * pulse, 0.13 * pulse, len);
    g.getObjectByName('core')!.scale.set(0.04, 0.04, len);
    const spark = g.getObjectByName('spark')!;
    spark.position.set(0, 0, len);
    spark.scale.setScalar(pulse);
  }

  remove(playerId: number): void {
    const g = this.beams.get(playerId);
    if (g) this.group.remove(g);
    this.beams.delete(playerId);
  }
}
