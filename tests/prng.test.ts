import { describe, expect, it } from 'vitest';
import { createRng, hash2D, hashSeed } from '../src/core/prng';

describe('deterministic PRNG utilities', () => {
  it('produces identical sequences for the same string seed', () => {
    const a = createRng('skylines-bay-01');
    const b = createRng('skylines-bay-01');

    const seqA = Array.from({ length: 20 }, () => a.nextFloat());
    const seqB = Array.from({ length: 20 }, () => b.nextFloat());
    expect(seqA).toEqual(seqB);
  });

  it('diverges cleanly across different seeds and forked streams', () => {
    const a = createRng('seed-alpha');
    const b = createRng('seed-beta');
    expect(a.nextFloat()).not.toBe(b.nextFloat());

    const terrainRng = a.fork('terrain');
    const foliageRng = a.fork('foliage');
    expect(terrainRng.nextFloat()).not.toBe(foliageRng.nextFloat());
  });

  it('respects nextRange and nextInt bounds', () => {
    const rng = createRng(42);
    for (let i = 0; i < 200; i++) {
      const f = rng.nextRange(-10, 25);
      expect(f).toBeGreaterThanOrEqual(-10);
      expect(f).toBeLessThan(25);

      const n = rng.nextInt(1, 5);
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(5);
    }
  });

  it('produces deterministic [0, 1) values for hash2D', () => {
    const s = hashSeed('city-grid');
    const v1 = hash2D(12, -34, s);
    const v2 = hash2D(12, -34, s);
    const v3 = hash2D(13, -34, s);
    expect(v1).toBe(v2);
    expect(v1).not.toBe(v3);
    expect(v1).toBeGreaterThanOrEqual(0);
    expect(v1).toBeLessThan(1);
  });
});
