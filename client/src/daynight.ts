import * as THREE from 'three';
import { DAY_LENGTH_SECONDS, NIGHT_START } from '@hearthguard/shared';
import type { Sky } from './sky';

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const C = (hex: number) => new THREE.Color(hex);
// Horizon haze doubles as fog colour, so distant hills melt into a warm painted backdrop.
const SKY_DAY = C(0xe6e2cc), SKY_DUSK = C(0xffa26a), SKY_NIGHT = C(0x1a2444);
const ZENITH_DAY = C(0x6fb0e2), ZENITH_DUSK = C(0x6a6aa8), ZENITH_NIGHT = C(0x060a1c);
const SUN_DAY = C(0xffe2b4), SUN_DUSK = C(0xff9050), MOON = C(0x9fb4ff);
const HEMI_SKY_DAY = C(0xcfe4ff), HEMI_SKY_NIGHT = C(0x34467e);
const HEMI_GROUND_DAY = C(0xa88660), HEMI_GROUND_NIGHT = C(0x221a14);
const CLOUD_DAY = C(0xfff6e8), CLOUD_DUSK = C(0xffb48a), CLOUD_NIGHT = C(0x2a3458);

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
  /** Colour clouds glow with (set by apply). */
  readonly cloud = new THREE.Color();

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

  apply(scene: THREE.Scene, hemi: THREE.HemisphereLight, sun: THREE.DirectionalLight, sunOffset: THREE.Vector3, zoomFog: number, sky?: Sky): void {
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
    fog.near = 48 * (0.75 + 0.25 * d) + zoomFog * 0.9;
    fog.far = 105 * (0.8 + 0.2 * d) + zoomFog * 1.4;
    if (sky) {
      sky.horizon.copy(this.sky);
      sky.zenith.copy(ZENITH_NIGHT).lerp(ZENITH_DAY, d).lerp(ZENITH_DUSK, warm * 0.7);
    }
    this.cloud.copy(CLOUD_NIGHT).lerp(CLOUD_DAY, d).lerp(CLOUD_DUSK, warm * 0.8);

    // Sun arcs east to west through the day; at night the same light becomes a cool, dim moon.
    const a = Math.min(1, Math.max(0, tp / NIGHT_START)) * Math.PI;
    const sunDir = new THREE.Vector3(Math.cos(a) * 60, 18 + Math.sin(a) * 56, -40);
    const moonDir = new THREE.Vector3(30, 64, 24);
    sunOffset.copy(moonDir).lerp(sunDir, d);
    this.tmp.copy(SUN_DAY).lerp(SUN_DUSK, warm);
    sun.color.copy(MOON).lerp(this.tmp, d);
    sun.intensity = 0.3 + 2.2 * d;
    hemi.intensity = 0.45 + 0.8 * d;
    if (sky) {
      sky.sunDir.copy(sunOffset).normalize();
      sky.glow.copy(sun.color);
    }
    hemi.color.copy(HEMI_SKY_NIGHT).lerp(HEMI_SKY_DAY, d).lerp(SUN_DUSK, warm * 0.25);
    hemi.groundColor.copy(HEMI_GROUND_NIGHT).lerp(HEMI_GROUND_DAY, d);
  }
}
