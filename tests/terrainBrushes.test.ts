import { describe, expect, it } from 'vitest';
import {
  Heightfield,
  applySubRectFloat32,
  extractSubRectFloat32,
} from '../src/map/heightfield';
import { applyResourceBrush, applyTerraformBrush } from '../src/tools/terrainBrushes';

describe('terrainBrushes & sub-rect delta undo', () => {
  it('raises, lowers, levels, smooths, and cleanly restores sub-rect patches', () => {
    const res = 129;
    const hf = new Heightfield(new Float32Array(res * res).fill(20), res);
    const originalCopy = new Float32Array(hf.heights);

    // Raise center hill
    const rect = applyTerraformBrush(hf, {
      brush: 'raise',
      worldX: 0,
      worldZ: 0,
      radiusMeters: 220,
      strength: 1.0,
      deltaSec: 0.05,
    });
    expect(rect).not.toBeNull();
    expect(hf.sampleHeight(0, 0)).toBeGreaterThan(22);

    // Undo via compact sub-rect restore
    const beforePatch = extractSubRectFloat32(originalCopy, res, rect!);
    applySubRectFloat32(hf.heights, res, rect!, beforePatch);
    expect(hf.sampleHeight(0, 0)).toBeCloseTo(20, 5);

    // Level toward 50m
    for (let i = 0; i < 20; i++) {
      applyTerraformBrush(hf, {
        brush: 'level',
        worldX: 0,
        worldZ: 0,
        radiusMeters: 160,
        strength: 1.0,
        deltaSec: 0.05,
        levelTargetY: 50,
      });
    }
    expect(hf.sampleHeight(0, 0)).toBeGreaterThan(48);

    // Smooth reduces sharp spikes
    hf.setAtGrid(64, 64, 140);
    applyTerraformBrush(hf, {
      brush: 'smooth',
      worldX: 0,
      worldZ: 0,
      radiusMeters: 160,
      strength: 1.0,
      deltaSec: 0.05,
    });
    expect(hf.getAtGrid(64, 64)).toBeLessThan(120);
  });

  it('carves a monotonic slope ramp from anchor A to target B', () => {
    const res = 129;
    const hf = new Heightfield(new Float32Array(res * res).fill(10), res);
    // Elevate end plateau to 80m
    for (let z = 0; z < res; z++) {
      for (let x = Math.floor(res * 0.65); x < res; x++) {
        hf.setAtGrid(x, z, 80);
      }
    }

    for (let i = 0; i < 8; i++) {
      applyTerraformBrush(hf, {
        brush: 'slope',
        worldX: 900,
        worldZ: 0,
        radiusMeters: 240,
        strength: 1.0,
        deltaSec: 0.05,
        slopeAnchor: { x: -400, y: 10, z: 0 },
      });
    }

    const hStart = hf.sampleHeight(-300, 0);
    const hMid = hf.sampleHeight(250, 0);
    const hEnd = hf.sampleHeight(850, 0);
    expect(hMid).toBeGreaterThan(hStart + 10);
    expect(hEnd).toBeGreaterThan(hMid + 10);
  });

  it('paints and erases resource channels cleanly', () => {
    const res = 64;
    const resources = new Uint8Array(res * res * 4);

    const rect = applyResourceBrush(resources, res, 0, 0, 300, 1.0, 'ore', false, 0.05);
    expect(rect).not.toBeNull();
    const midIdx = (32 * res + 32) * 4 + 2; // ore = channel 2
    expect(resources[midIdx]!).toBeGreaterThan(0);

    for (let i = 0; i < 20; i++) {
      applyResourceBrush(resources, res, 0, 0, 300, 1.0, 'ore', true, 0.05);
    }
    expect(resources[midIdx]!).toBe(0);
  });
});
