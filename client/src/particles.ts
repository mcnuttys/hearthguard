import * as THREE from 'three';

const CAP = 700;

interface P { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; age: number; size: number; spin: number; grav: number; color: THREE.Color }

/**
 * Pooled cube particles: block debris (lit) and golden sparkles / hit flashes (unlit).
 * Two InstancedMeshes, a fixed pool each; the oldest particle is recycled when the pool is full.
 */
export class Particles {
  readonly group = new THREE.Group();
  private readonly pools: Array<{ mesh: THREE.InstancedMesh; ps: P[] }> = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  spawned = 0;

  constructor() {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    for (const mat of [new THREE.MeshLambertMaterial({ color: 0xffffff }), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 })]) {
      const mesh = new THREE.InstancedMesh(geo, mat, CAP);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3), 3);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.pools.push({ mesh, ps: [] });
    }
  }

  private add(glow: boolean, p: Omit<P, 'age' | 'color'> & { color: number }): void {
    const pool = this.pools[glow ? 1 : 0]!;
    if (pool.ps.length >= CAP) pool.ps.shift();
    pool.ps.push({ ...p, age: 0, color: new THREE.Color(p.color) });
    this.spawned++;
  }

  /** Voxel debris bursting out of a broken block. */
  debris(x: number, y: number, z: number, color: number, n = 14): void {
    for (let i = 0; i < n; i++) {
      const c = new THREE.Color(color).multiplyScalar(0.8 + Math.random() * 0.35).getHex();
      this.add(false, {
        x: x + 0.2 + Math.random() * 0.6, y: y + 0.2 + Math.random() * 0.6, z: z + 0.2 + Math.random() * 0.6,
        vx: (Math.random() - 0.5) * 4, vy: 2 + Math.random() * 3.5, vz: (Math.random() - 0.5) * 4,
        life: 0.6 + Math.random() * 0.5, size: 0.1 + Math.random() * 0.1, spin: (Math.random() - 0.5) * 12, grav: 16, color: c,
      });
    }
  }

  /** Small dust puff where a block was placed. */
  puff(x: number, y: number, z: number, color: number): void {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      this.add(false, {
        x: x + 0.5 + Math.cos(a) * 0.55, y: y + 0.05, z: z + 0.5 + Math.sin(a) * 0.55,
        vx: Math.cos(a) * 1.2, vy: 0.6 + Math.random(), vz: Math.sin(a) * 1.2, life: 0.35, size: 0.08, spin: 4, grav: 2, color,
      });
    }
  }

  /** Rising golden sparkles (promotions, finished buildings, revives). */
  sparkles(x: number, y: number, z: number, n = 24, color = 0xffd45a, spread = 0.8): void {
    for (let i = 0; i < n; i++) {
      this.add(true, {
        x: x + (Math.random() - 0.5) * spread * 2, y: y + Math.random() * 1.5, z: z + (Math.random() - 0.5) * spread * 2,
        vx: (Math.random() - 0.5) * 0.6, vy: 1 + Math.random() * 1.8, vz: (Math.random() - 0.5) * 0.6,
        life: 0.9 + Math.random() * 0.8, size: 0.06 + Math.random() * 0.07, spin: 6, grav: -0.5, color,
      });
    }
  }

  /** Short bright flash on a struck unit. */
  hit(x: number, y: number, z: number, color = 0xff5a3a): void {
    for (let i = 0; i < 9; i++) {
      this.add(true, {
        x, y, z, vx: (Math.random() - 0.5) * 6, vy: Math.random() * 4, vz: (Math.random() - 0.5) * 6,
        life: 0.25 + Math.random() * 0.15, size: 0.07, spin: 10, grav: 8, color,
      });
    }
  }

  update(dt: number): void {
    for (const pool of this.pools) {
      let i = 0;
      pool.ps = pool.ps.filter((p) => (p.age += dt) < p.life);
      for (const p of pool.ps) {
        p.vy -= p.grav * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        const k = 1 - p.age / p.life;
        this.e.set(p.age * p.spin, p.age * p.spin * 0.7, 0);
        this.q.setFromEuler(this.e);
        this.s.setScalar(p.size * (0.4 + 0.6 * k));
        this.m.compose(this.v.set(p.x, p.y, p.z), this.q, this.s);
        pool.mesh.setMatrixAt(i, this.m);
        pool.mesh.setColorAt(i, p.color);
        i++;
      }
      pool.mesh.count = i;
      pool.mesh.instanceMatrix.needsUpdate = true;
      if (pool.mesh.instanceColor) pool.mesh.instanceColor.needsUpdate = true;
    }
  }
}
