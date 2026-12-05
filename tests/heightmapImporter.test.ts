import { describe, expect, it } from 'vitest';
import { MAX_ELEVATION_METERS, MIN_ELEVATION_METERS } from '../src/core/constants';
import { decodePngHeightmap, encodeHeightmapTo16BitPng } from '../src/io/heightmapImporter';

describe('16-bit PNG heightmap encoder & decoder', () => {
  it('round-trips a 16-bit grayscale heightmap with sub-centimeter precision', async () => {
    const res = 65;
    const original = new Float32Array(res * res);
    for (let z = 0; z < res; z++) {
      for (let x = 0; x < res; x++) {
        const u = x / (res - 1);
        const v = z / (res - 1);
        original[z * res + x] =
          -40 + 280 * Math.sin(u * Math.PI) * Math.sin(v * Math.PI) + 120 * u;
      }
    }

    const pngBytes = await encodeHeightmapTo16BitPng(
      original,
      res,
      MIN_ELEVATION_METERS,
      MAX_ELEVATION_METERS,
    );
    const decoded = await decodePngHeightmap(pngBytes, {
      targetResolution: res,
      minElevationMeters: MIN_ELEVATION_METERS,
      maxElevationMeters: MAX_ELEVATION_METERS,
    });

    expect(decoded.sourceWidth).toBe(res);
    expect(decoded.sourceHeight).toBe(res);
    expect(decoded.sourceBitDepth).toBe(16);
    expect(decoded.heights.length).toBe(res * res);

    // 16-bit step across 576m range is 576 / 65535 ≈ 0.0088m (< 1cm!)
    let maxErr = 0;
    for (let i = 0; i < original.length; i++) {
      const err = Math.abs(decoded.heights[i]! - original[i]!);
      if (err > maxErr) maxErr = err;
    }
    expect(maxErr).toBeLessThan(0.02);
  });

  it('bilinearly resamples arbitrary input dimensions to target resolution', async () => {
    const srcRes = 33;
    const src = new Float32Array(srcRes * srcRes);
    src.fill(100);

    const pngBytes = await encodeHeightmapTo16BitPng(src, srcRes);
    const decoded = await decodePngHeightmap(pngBytes, { targetResolution: 65 });

    expect(decoded.resolution).toBe(65);
    expect(decoded.heights.length).toBe(65 * 65);
    expect(decoded.heights[32 * 65 + 32]!).toBeCloseTo(100, 1);
  });

  it('rejects non-PNG byte buffers cleanly', async () => {
    const garbage = new Uint8Array(64).fill(42);
    await expect(decodePngHeightmap(garbage)).rejects.toThrow(/Invalid PNG signature/i);
  });
});
