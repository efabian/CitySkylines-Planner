import { describe, expect, it } from 'vitest';
import { MAP_HALF_SIZE_METERS } from '../src/core/constants';
import { HydrologySim } from '../src/map/hydrology';

describe('HydrologySim shallow-water virtual-pipe simulation', () => {
  it('fills ocean basins below sea level and keeps dry highlands dry', () => {
    const res = 65;
    const heights = new Float32Array(res * res);
    for (let z = 0; z < res; z++) {
      for (let x = 0; x < res; x++) {
        // Northern half is highland (+40m), southern half is ocean floor (-20m)
        heights[z * res + x] = z < res / 2 ? 40 : -20;
      }
    }

    const sim = new HydrologySim(heights, res, 0, [], 32);
    sim.bakeSteadyState(30);

    // North dry highland
    expect(sim.depth[3 * 32 + 16]!).toBe(0);
    // South ocean basin equilibrated to 20m depth
    expect(sim.depth[26 * 32 + 16]!).toBeCloseTo(20, 0);
  });

  it('flows water downhill from a headwater source with positive southward velocity and zero NaNs', () => {
    const res = 65;
    const heights = new Float32Array(res * res);

    // Sloping valley descending from North (-Z) to South (+Z) with a central carved channel
    for (let z = 0; z < res; z++) {
      const t = z / (res - 1);
      const baseSlope = 35 * (1 - t) - 10;
      for (let x = 0; x < res; x++) {
        const dx = Math.abs(x - res / 2) / (res / 2);
        const channelCarve = dx < 0.18 ? -12 * (1 - dx / 0.18) : 0;
        heights[z * res + x] = baseSlope + dx * 45 + channelCarve;
      }
    }

    const sim = new HydrologySim(
      heights,
      res,
      0,
      [
        {
          x: 0,
          z: -0.82 * MAP_HALF_SIZE_METERS,
          radius: 360,
          targetLevel: 30,
          strength: 0.85,
        },
      ],
      48,
    );

    sim.bakeSteadyState(120);
    const packed = sim.packWaterData();

    let maxSouthVel = 0;
    for (let i = 0; i < sim.depth.length; i++) {
      const d = sim.depth[i]!;
      expect(Number.isFinite(d)).toBe(true);
      expect(d).toBeGreaterThanOrEqual(0);
      if (sim.velZ[i]! > maxSouthVel) maxSouthVel = sim.velZ[i]!;
    }

    expect(maxSouthVel).toBeGreaterThan(0.2);
    expect(packed.length).toBe(48 * 48 * 4);
    for (let i = 0; i < packed.length; i++) {
      expect(Number.isFinite(packed[i]!)).toBe(true);
    }
  });
});
