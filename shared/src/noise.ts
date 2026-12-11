/** Small deterministic hash + value-noise helpers (no dependencies, identical on server and client). */

/** 32-bit integer hash of (seed, x, z) -> [0, 1). */
export function hash2(seed: number, x: number, z: number): number {
  let h = (seed ^ Math.imul(x, 0x27d4eb2d) ^ Math.imul(z, 0x165667b1)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const smooth = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);

/** 2D value noise in [0, 1). */
export function valueNoise2(seed: number, x: number, z: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = smooth(x - x0);
  const tz = smooth(z - z0);
  const a = hash2(seed, x0, z0);
  const b = hash2(seed, x0 + 1, z0);
  const c = hash2(seed, x0, z0 + 1);
  const d = hash2(seed, x0 + 1, z0 + 1);
  const ab = a + (b - a) * tx;
  const cd = c + (d - c) * tx;
  return ab + (cd - ab) * tz;
}

/** Fractal value noise, normalised to [0, 1). */
export function fbm2(seed: number, x: number, z: number, octaves: number): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2(seed + i * 1013, x * f, z * f) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / norm;
}

/** 3D value noise in [0, 1) (ore veins). */
export function valueNoise3(seed: number, x: number, y: number, z: number): number {
  const y0 = Math.floor(y);
  const ty = smooth(y - y0);
  const lo = valueNoise2((seed ^ Math.imul(y0, 0x5bd1e995)) | 0, x, z);
  const hi = valueNoise2((seed ^ Math.imul(y0 + 1, 0x5bd1e995)) | 0, x, z);
  return lo + (hi - lo) * ty;
}
