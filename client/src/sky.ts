import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hash2 } from '@hearthguard/shared';

/**
 * Painted sky: a gradient dome (zenith -> warm horizon haze -> ground tone) with a soft sun/moon glow, and a ring of
 * chunky drifting clouds. Colours are driven each frame by DayNight.
 */
export class Sky {
  readonly group = new THREE.Group();
  readonly zenith = new THREE.Color(0x7ab8e6);
  readonly horizon = new THREE.Color(0xf0e8cf);
  readonly glow = new THREE.Color(0xfff0c8);
  readonly sunDir = new THREE.Vector3(0, 1, 0);
  private readonly dome: THREE.Mesh;
  private readonly clouds: THREE.InstancedMesh;
  private readonly cloudMat: THREE.MeshLambertMaterial;
  private readonly cloudSeeds: Array<{ x: number; z: number; y: number; s: number; v: number; r: number }> = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private readonly sc = new THREE.Vector3();

  constructor() {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        uZenith: { value: this.zenith }, uHorizon: { value: this.horizon }, uGlow: { value: this.glow },
        uSunDir: { value: this.sunDir }, uGlowStrength: { value: 1 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = p.xyww;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith, uHorizon, uGlow, uSunDir;
        uniform float uGlowStrength;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 col = mix(uHorizon, uZenith, pow(smoothstep(-0.02, 0.75, h), 0.7));
          col = mix(col, uHorizon * 0.92, smoothstep(0.0, -0.25, h));
          float s = max(dot(d, normalize(uSunDir)), 0.0);
          col += uGlow * (pow(s, 14.0) * 0.45 + pow(s, 400.0) * 1.5) * uGlowStrength;
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(350, 32, 16), mat);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -10;
    this.group.add(this.dome);

    // One lumpy cloud shape (a few merged boxes), instanced with varied scale.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) {
      const w = 6 + hash2(5, i, 1) * 8, h = 2 + hash2(5, i, 2) * 2.5, d = 5 + hash2(5, i, 3) * 6;
      parts.push(new THREE.BoxGeometry(w, h, d).translate((hash2(5, i, 4) - 0.5) * 14, h / 2 + (i % 3 === 0 ? 1 : 0), (hash2(5, i, 5) - 0.5) * 8));
    }
    this.cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.55, fog: false, transparent: true, opacity: 0.92 });
    const N = 26;
    this.clouds = new THREE.InstancedMesh(mergeGeometries(parts)!, this.cloudMat, N);
    this.clouds.frustumCulled = false;
    for (let i = 0; i < N; i++) {
      this.cloudSeeds.push({ x: hash2(6, i, 1) * 360, z: hash2(6, i, 2) * 360, y: 70 + hash2(6, i, 3) * 25, s: 0.7 + hash2(6, i, 4) * 0.9, v: 0.6 + hash2(6, i, 5) * 0.6, r: hash2(6, i, 6) * 0.6 });
    }
    this.group.add(this.clouds);
  }

  /** Keep the dome centred on the camera, drift clouds, tint them with the light. */
  update(camera: THREE.Camera, timeSec: number, daylight: number, cloudTint: THREE.Color): void {
    this.dome.position.copy(camera.position);
    const cx = camera.position.x, cz = camera.position.z;
    const R = 180;
    for (let i = 0; i < this.cloudSeeds.length; i++) {
      const c = this.cloudSeeds[i]!;
      const x = ((((c.x + timeSec * c.v - cx) % (2 * R)) + 2 * R) % (2 * R)) - R + cx;
      const z = ((((c.z - cz) % (2 * R)) + 2 * R) % (2 * R)) - R + cz;
      this.q.setFromAxisAngle(this.v.set(0, 1, 0), c.r);
      this.m.compose(this.v.set(x, c.y, z), this.q, this.sc.set(c.s, c.s * 0.8, c.s));
      this.clouds.setMatrixAt(i, this.m);
    }
    this.clouds.instanceMatrix.needsUpdate = true;
    this.cloudMat.emissive.copy(cloudTint);
    this.cloudMat.emissiveIntensity = 0.25 + 0.45 * daylight;
    this.cloudMat.opacity = 0.55 + 0.37 * daylight;
    (this.dome.material as THREE.ShaderMaterial).uniforms.uGlowStrength!.value = 0.35 + 0.65 * daylight;
  }
}
