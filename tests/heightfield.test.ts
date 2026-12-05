import { describe, expect, it } from 'vitest';
import { MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../src/core/constants';
import { Heightfield, buildNormalSplatBuffer } from '../src/map/heightfield';

describe('Heightfield sampling, normals & chunk bounds', () => {
  it('interpolates exact elevations on a tilted linear plane', () => {
    const res = 65;
    const heights = new Float32Array(res * res);
    for (let z = 0; z < res; z++) {
      const wz = -MAP_HALF_SIZE_METERS + (z / (res - 1)) * MAP_SIZE_METERS;
      for (let x = 0; x < res; x++) {
        const wx = -MAP_HALF_SIZE_METERS + (x / (res - 1)) * MAP_SIZE_METERS;
        heights[z * res + x] = 20 + 0.05 * wx - 0.025 * wz;
      }
    }

    const hf = new Heightfield(heights, res);
    expect(hf.sampleHeight(0, 0)).toBeCloseTo(20, 4);
    expect(hf.sampleHeight(400, -200)).toBeCloseTo(20 + 0.05 * 400 - 0.025 * -200, 3);
  });

  it('computes accurate surface normals and slope angles', () => {
    const res = 65;
    const heights = new Float32Array(res * res);
    // Exact 45-degree ramp rising in +X (dh/dx = 1 -> normal = (-1/sqrt2, 1/sqrt2, 0))
    for (let z = 0; z < res; z++) {
      for (let x = 0; x < res; x++) {
        const wx = -MAP_HALF_SIZE_METERS + (x / (res - 1)) * MAP_SIZE_METERS;
        heights[z * res + x] = wx;
      }
    }

    const hf = new Heightfield(heights, res);
    const n = hf.sampleNormal(0, 0);
    expect(n.x).toBeCloseTo(-Math.SQRT1_2, 2);
    expect(n.y).toBeCloseTo(Math.SQRT1_2, 2);
    expect(n.z).toBeCloseTo(0, 3);
    expect(hf.sampleSlopeDeg(0, 0)).toBeCloseTo(45, 1);
  });

  it('computes per-chunk min/max elevation bounds and valid RGBA8 splat buffers', () => {
    const res = 65;
    const heights = new Float32Array(res * res);
    heights.fill(10);
    heights[0] = -40;
    heights[res * res - 1] = 220;

    const hf = new Heightfield(heights, res);
    const bounds = hf.computeChunkBounds(4);
    expect(bounds).toHaveLength(16);
    expect(bounds[0]!.minY).toBe(-40);
    expect(bounds[15]!.maxY).toBe(220);

    const splat = buildNormalSplatBuffer(heights, res);
    expect(splat.length).toBe(res * res * 4);
    // Flat interior pixel normal should be (0, 1, 0) -> R≈128, G≈128, A(slope)≈0
    const midIdx = (32 * res + 32) * 4;
    expect(Math.abs(splat[midIdx]! - 128)).toBeLessThanOrEqual(1);
    expect(Math.abs(splat[midIdx + 1]! - 128)).toBeLessThanOrEqual(1);
    expect(splat[midIdx + 3]!).toBeLessThanOrEqual(2);
  });
});
