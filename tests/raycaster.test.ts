import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../src/core/constants';
import { Heightfield } from '../src/map/heightfield';
import { raycastHeightfield } from '../src/render/raycaster';

describe('raycastHeightfield CPU raymarch + binary refinement', () => {
  it('intersects a sloping mountain heightfield with sub-meter precision', () => {
    const res = 129;
    const heights = new Float32Array(res * res);
    for (let z = 0; z < res; z++) {
      const wz = -MAP_HALF_SIZE_METERS + (z / (res - 1)) * MAP_SIZE_METERS;
      for (let x = 0; x < res; x++) {
        const wx = -MAP_HALF_SIZE_METERS + (x / (res - 1)) * MAP_SIZE_METERS;
        const r = Math.hypot(wx, wz);
        heights[z * res + x] = Math.max(0, 180 - r * 0.15);
      }
    }

    const hf = new Heightfield(heights, res);
    const origin = new THREE.Vector3(600, 600, 600);
    const target = new THREE.Vector3(0, 180, 0);
    const dir = target.clone().sub(origin).normalize();

    const hit = raycastHeightfield(new THREE.Ray(origin, dir), hf, 0);
    expect(hit).not.toBeNull();
    expect(hit!.hitWaterPlane).toBe(false);
    expect(hit!.point.x).toBeCloseTo(0, 0);
    expect(hit!.point.z).toBeCloseTo(0, 0);
    expect(hit!.elevation).toBeCloseTo(hf.sampleHeight(hit!.point.x, hit!.point.z), 1);
  });

  it('returns null when pointing away from the playable map into the sky', () => {
    const hf = new Heightfield(new Float32Array(65 * 65), 65);
    const ray = new THREE.Ray(new THREE.Vector3(0, 100, 0), new THREE.Vector3(0, 1, 0));
    expect(raycastHeightfield(ray, hf, 0)).toBeNull();
  });
});
