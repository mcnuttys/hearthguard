import * as THREE from 'three';
import { DAY_LENGTH_SECONDS, NIGHT_START } from '@hearthguard/shared';

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const C = (hex: number) => new THREE.Color(hex);
const SKY_DAY = C(0xa8d8f0), SKY_DUSK = C(0xf2a66e), SKY_NIGHT = C(0x0b1228);
const SUN_DAY = C(0xffe1b0), SUN_DUSK = C(0xff8d48), MOON = C(0x8ea6ff);
const HEMI_SKY_DAY = C(0xd6ecff), HEMI_SKY_NIGHT = C(0x3a4c7a);
const HEMI_GROUND_DAY = C(0xb48c62), HEMI_GROUND_NIGHT = C(0x1e1812);

/**
 * Client side of the authoritative day/night clock. The server sends the time of day every few seconds;
 * between messages it is advanced locally. Lighting is a pure function of the time.
 */
export class DayNight {
  time = 0.25;
  day = 1;
  dayLength = DAY_LENGTH_SECONDS;
  /** 0 = full night, 1 = full daylight (smoothed). */
  daylight = 1;
  private readonly sky = new THREE.Color();
  private readonly tmp = new THREE.Color();

  sync(time: number, dayLength: number, day: number): void {
    // Snap on big differences (debug skips, joins), otherwise ease to avoid a visible pop.
    let d = time - this.time;
    if (d > 0.5) d -= 1;
    if (d < -0.5) d += 1;
    this.time = Math.abs(d) > 0.02 ? time : (this.time + d * 0.5 + 1) % 1;
    this.dayLength = dayLength;
    this.day = day;
  }

  get night(): boolean {
    return this.time >= NIGHT_START;
  }

  /** "Day 2 · Dusk" style label. */
  label(): string {
    const t = this.time;
    const phase = t < 0.06 ? 'Dawn' : t < 0.25 ? 'Morning' : t < 0.42 ? 'Midday' : t < 0.54 ? 'Afternoon' : t < NIGHT_START ? 'Dusk' : t < 0.94 ? 'Night' : 'Before dawn';
    return `Day ${this.day} · ${phase}`;
  }

  update(dt: number): void {
    this.time = (this.time + dt / this.dayLength) % 1;
  }

  apply(scene: THREE.Scene, hemi: THREE.HemisphereLight, sun: THREE.DirectionalLight, sunOffset: THREE.Vector3, zoomFog: number): void {
    const t = this.time;
    const tp = t > 0.9 ? t - 1 : t; // continuous through dawn
    const rise = smooth(-0.04, 0.07, tp);
    const set = 1 - smooth(0.53, 0.64, t);
    const d = t > 0.9 ? rise : Math.min(rise, set);
    this.daylight = d;
    const warm = Math.max(Math.exp(-(((t - 0.585) / 0.045) ** 2)), Math.exp(-(((tp - 0.01) / 0.045) ** 2)));

    this.sky.copy(SKY_NIGHT).lerp(SKY_DAY, d).lerp(SKY_DUSK, warm * 0.65);
    (scene.background as THREE.Color).copy(this.sky);
    const fog = scene.fog as THREE.Fog;
    fog.color.copy(this.sky);
    fog.near = 55 * (0.75 + 0.25 * d) + zoomFog * 0.9;
    fog.far = 100 * (0.8 + 0.2 * d) + zoomFog * 1.4;

    // Sun arcs east to west through the day; at night the same light becomes a cool, dim moon.
    const a = Math.min(1, Math.max(0, tp / NIGHT_START)) * Math.PI;
    const sunDir = new THREE.Vector3(Math.cos(a) * 60, 18 + Math.sin(a) * 56, -40);
    const moonDir = new THREE.Vector3(30, 64, 24);
    sunOffset.copy(moonDir).lerp(sunDir, d);
    this.tmp.copy(SUN_DAY).lerp(SUN_DUSK, warm);
    sun.color.copy(MOON).lerp(this.tmp, d);
    sun.intensity = 0.5 + 1.8 * d;
    hemi.intensity = 0.5 + 0.85 * d;
    hemi.color.copy(HEMI_SKY_NIGHT).lerp(HEMI_SKY_DAY, d).lerp(SUN_DUSK, warm * 0.25);
    hemi.groundColor.copy(HEMI_GROUND_NIGHT).lerp(HEMI_GROUND_DAY, d);
  }
}
