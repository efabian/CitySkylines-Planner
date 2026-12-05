import { describe, expect, it } from 'vitest';
import {
  HEIGHTFIELD_RESOLUTION,
  MAX_ELEVATION_METERS,
  MIN_ELEVATION_METERS,
} from '../src/core/constants';
import { generateTerrainBase } from '../src/map/mapGenerator';
import type { MapPresetId } from '../src/map/types';

describe('procedural map presets', () => {
  it('generates bit-identical full-resolution heightfields for the same seed and preset', () => {
    const config = {
      seed: 'deterministic-bay-99',
      preset: 'coastal-bay' as const,
      biome: 'temperate' as const,
      seaLevel: 0,
      erosionStrength: 0.25,
    };

    const a = generateTerrainBase(config, 257);
    const b = generateTerrainBase(config, 257);

    expect(a.heights.length).toBe(257 * 257);
    for (let i = 0; i < a.heights.length; i++) {
      expect(a.heights[i]).toBe(b.heights[i]);
    }
  });

  it('validates elevation bounds and finite samples across all 4 presets', () => {
    const presets: MapPresetId[] = ['coastal-bay', 'alpine-valley', 'archipelago', 'twin-rivers'];

    for (const preset of presets) {
      const out = generateTerrainBase(
        {
          seed: `preset-check-${preset}`,
          preset,
          biome: 'temperate',
          seaLevel: 0,
          erosionStrength: 0.2,
        },
        257,
      );

      let minH = Infinity;
      let maxH = -Infinity;
      for (let i = 0; i < out.heights.length; i++) {
        const h = out.heights[i]!;
        expect(Number.isFinite(h)).toBe(true);
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }

      expect(minH).toBeGreaterThanOrEqual(MIN_ELEVATION_METERS);
      expect(maxH).toBeLessThanOrEqual(MAX_ELEVATION_METERS);
      expect(maxH - minH).toBeGreaterThan(60);
      expect(out.resources.length).toBe(256 * 256 * 4);
    }
  });

  it('generates a full 1025x1025 production heightfield quickly', () => {
    const start = performance.now();
    const out = generateTerrainBase({
      seed: 'skylines-bay-01',
      preset: 'coastal-bay',
      biome: 'temperate',
      seaLevel: 0,
      erosionStrength: 1.0,
    });
    const elapsedMs = performance.now() - start;

    expect(out.resolution).toBe(HEIGHTFIELD_RESOLUTION);
    expect(out.heights.length).toBe(HEIGHTFIELD_RESOLUTION * HEIGHTFIELD_RESOLUTION);
    expect(elapsedMs).toBeLessThan(4000);
  });
});
