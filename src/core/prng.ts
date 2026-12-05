/**
 * Deterministic seeded PRNG utilities (FNV-1a seed hashing + Mulberry32).
 * Guarantees identical map, foliage, and skyline generation across reloads.
 */

export interface SeededRng {
  /** Uniform float in [0, 1). */
  nextFloat(): number;
  /** Uniform float in [min, max). */
  nextRange(min: number, max: number): number;
  /** Uniform integer in [min, max] inclusive. */
  nextInt(min: number, max: number): number;
  /** Approximate standard normal (mean 0, stddev 1) via Box-Muller transform. */
  nextGaussian(): number;
  /** Creates a deterministically forked child RNG for an independent subsystem. */
  fork(salt: string): SeededRng;
}

/**
 * Hashes a string or number seed into an unsigned 32-bit integer (FNV-1a).
 */
export function hashSeed(input: string | number): number {
  const str = String(input);
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Stateless deterministic 2D coordinate hash returning float in [0, 1).
 */
export function hash2D(x: number, z: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/**
 * Creates a fast, deterministic Mulberry32 PRNG.
 */
export function createRng(seed: string | number): SeededRng {
  const baseSeed = typeof seed === 'number' ? seed >>> 0 : hashSeed(seed);
  let state = baseSeed;

  const nextFloat = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const nextRange = (min: number, max: number): number => {
    return min + nextFloat() * (max - min);
  };

  const nextInt = (min: number, max: number): number => {
    const low = Math.ceil(min);
    const high = Math.floor(max);
    return Math.floor(nextFloat() * (high - low + 1)) + low;
  };

  const nextGaussian = (): number => {
    const u1 = Math.max(nextFloat(), 1e-12);
    const u2 = nextFloat();
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  };

  const fork = (salt: string): SeededRng => {
    return createRng(hashSeed(`${baseSeed}:${salt}`));
  };

  return {
    nextFloat,
    nextRange,
    nextInt,
    nextGaussian,
    fork,
  };
}
