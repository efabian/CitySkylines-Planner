import type { FoliageSystem, TreeRecord } from '../buildings/foliageSystem';
import {
  MAP_HALF_SIZE_METERS,
  MAP_SIZE_METERS,
  MAX_ELEVATION_METERS,
  MIN_ELEVATION_METERS,
} from '../core/constants';
import type { GridRect, Heightfield } from '../map/heightfield';
import { sampleBezierUniform, type CubicBezier2D } from './bezier';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function worldToGridClamped(worldCoord: number, resolution: number): number {
  const u = (worldCoord + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
  return Math.max(0, Math.min(resolution - 1, Math.round(u * (resolution - 1))));
}

/**
 * Performs smooth cut-and-fill terrain grading underneath a newly placed ground road so curbs
 * sit flush against hillsides without floating or Z-fighting.
 * Returns the exact dirty GridRect for incremental GPU texture sync & Undo snapshots.
 */
export function gradeTerrainAlongRoad(
  heightfield: Heightfield,
  bezier: CubicBezier2D,
  startY: number,
  endY: number,
  roadWidthMeters: number,
): GridRect | null {
  const samples = sampleBezierUniform(bezier, 4.0);
  if (samples.length < 2) return null;

  const halfRoad = roadWidthMeters * 0.5 + 1.8;
  const embankmentOuter = halfRoad + 13.0;

  // Compute smooth target elevation along each road centerline sample (blending linear endpoints + terrain)
  const sampleYs = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    const t = i / (samples.length - 1);
    const linearY = startY + (endY - startY) * t;
    const rawGround = heightfield.sampleHeight(s.x, s.z);
    // Keep exact endpoint heights locked, gently smoothing bumps across interior
    const endpointPin = Math.pow(Math.sin(t * Math.PI), 0.75);
    sampleYs[i] = linearY + (rawGround - linearY) * 0.42 * endpointPin;
  }

  // Smooth the longitudinal profile slightly (3-pass moving average) for graceful road grades
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 1; i < samples.length - 1; i++) {
      sampleYs[i] = sampleYs[i - 1]! * 0.25 + sampleYs[i]! * 0.5 + sampleYs[i + 1]! * 0.25;
    }
  }

  // Compute bounding box of the graded corridor
  let minWX = Infinity;
  let maxWX = -Infinity;
  let minWZ = Infinity;
  let maxWZ = -Infinity;
  for (const s of samples) {
    if (s.x < minWX) minWX = s.x;
    if (s.x > maxWX) maxWX = s.x;
    if (s.z < minWZ) minWZ = s.z;
    if (s.z > maxWZ) maxWZ = s.z;
  }

  const res = heightfield.resolution;
  const spacing = heightfield.cellSpacing;
  const x0 = worldToGridClamped(minWX - embankmentOuter, res);
  const x1 = worldToGridClamped(maxWX + embankmentOuter, res);
  const z0 = worldToGridClamped(minWZ - embankmentOuter, res);
  const z1 = worldToGridClamped(maxWZ + embankmentOuter, res);
  if (x1 < x0 || z1 < z0) return null;

  const heights = heightfield.heights;
  const outerSq = embankmentOuter * embankmentOuter;
  let touched = false;

  for (let gz = z0; gz <= z1; gz++) {
    const wz = -MAP_HALF_SIZE_METERS + gz * spacing;
    const row = gz * res;

    for (let gx = x0; gx <= x1; gx++) {
      const wx = -MAP_HALF_SIZE_METERS + gx * spacing;

      // Find nearest point on centerline polyline
      let bestDistSq = outerSq;
      let bestTargetY = 0;
      let found = false;

      for (let i = 0; i < samples.length - 1; i++) {
        const a = samples[i]!;
        const b = samples[i + 1]!;
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const abLenSq = abx * abx + abz * abz;
        const t = abLenSq > 1e-6 ? clamp(((wx - a.x) * abx + (wz - a.z) * abz) / abLenSq, 0, 1) : 0;
        const cx = a.x + abx * t;
        const cz = a.z + abz * t;
        const dSq = (wx - cx) * (wx - cx) + (wz - cz) * (wz - cz);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestTargetY = sampleYs[i]! + (sampleYs[i + 1]! - sampleYs[i]!) * t;
          found = true;
        }
      }

      if (!found) continue;

      const dist = Math.sqrt(bestDistSq);
      let blend = 1.0;
      if (dist > halfRoad) {
        const u = (dist - halfRoad) / (embankmentOuter - halfRoad);
        blend = 0.5 + 0.5 * Math.cos(Math.PI * u);
      }

      const idx = row + gx;
      const curr = heights[idx]!;
      const graded = curr + (bestTargetY - 0.1 - curr) * blend;
      heights[idx] = clamp(graded, MIN_ELEVATION_METERS, MAX_ELEVATION_METERS);
      touched = true;
    }
  }

  return touched ? { x0, z0, x1, z1 } : null;
}

/**
 * Automatically clears trees overlapping a placed road corridor and returns removed TreeRecords
 * so Undo cleanly restores every tree.
 */
export function clearTreesAlongRoad(
  foliage: FoliageSystem,
  bezier: CubicBezier2D,
  roadWidthMeters: number,
): TreeRecord[] {
  const samples = sampleBezierUniform(bezier, Math.max(8, roadWidthMeters * 0.55));
  const clearRadius = roadWidthMeters * 0.55 + 4;
  const removedAll: TreeRecord[] = [];
  for (const s of samples) {
    const removed = foliage.eraseTreesInCircle(s.x, s.z, clearRadius);
    if (removed.length > 0) {
      removedAll.push(...removed);
    }
  }
  return removedAll;
}
