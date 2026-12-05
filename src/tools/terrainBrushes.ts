import {
  MAP_HALF_SIZE_METERS,
  MAP_SIZE_METERS,
  MAX_ELEVATION_METERS,
  MIN_ELEVATION_METERS,
} from '../core/constants';
import type { GridRect, Heightfield } from '../map/heightfield';
import type { ResourceBrushId, TerraformBrushId } from './types';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function worldToGridClamped(worldCoord: number, resolution: number): number {
  const u = (worldCoord + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
  return Math.max(0, Math.min(resolution - 1, Math.round(u * (resolution - 1))));
}

export function unionRect(a: GridRect | null, b: GridRect | null): GridRect | null {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  return {
    x0: Math.min(a.x0, b.x0),
    z0: Math.min(a.z0, b.z0),
    x1: Math.max(a.x1, b.x1),
    z1: Math.max(a.z1, b.z1),
  };
}

export interface TerraformStrokeParams {
  brush: TerraformBrushId;
  worldX: number;
  worldZ: number;
  radiusMeters: number;
  strength: number;
  deltaSec: number;
  /** Target plateau elevation used by the Level brush */
  levelTargetY?: number;
  /** Anchor point A used by the Slope ramp brush */
  slopeAnchor?: { x: number; y: number; z: number };
}

/**
 * Pure CPU heightfield sculpting kernel supporting Raise, Lower, Level, Smooth, and Slope.
 * Modifies heightfield in-place and returns the exact touched GridRect for partial GPU upload.
 */
export function applyTerraformBrush(
  heightfield: Heightfield,
  params: TerraformStrokeParams,
): GridRect | null {
  const res = heightfield.resolution;
  const heights = heightfield.heights;
  const spacing = heightfield.cellSpacing;
  const radius = Math.max(spacing * 1.5, params.radiusMeters);

  // Slope brush operates along the capsule from anchor A -> cursor B
  if (params.brush === 'slope' && params.slopeAnchor) {
    const ax = params.slopeAnchor.x;
    const ay = params.slopeAnchor.y;
    const az = params.slopeAnchor.z;
    const bx = params.worldX;
    const bz = params.worldZ;
    const by = heightfield.sampleHeight(bx, bz);

    const abx = bx - ax;
    const abz = bz - az;
    const segLenSq = abx * abx + abz * abz;
    if (segLenSq < 16) return null;

    const minWX = Math.min(ax, bx) - radius;
    const maxWX = Math.max(ax, bx) + radius;
    const minWZ = Math.min(az, bz) - radius;
    const maxWZ = Math.max(az, bz) + radius;

    const x0 = worldToGridClamped(minWX, res);
    const x1 = worldToGridClamped(maxWX, res);
    const z0 = worldToGridClamped(minWZ, res);
    const z1 = worldToGridClamped(maxWZ, res);

    const blendRate = clamp(params.strength * 0.45, 0.05, 0.85);
    let touched = false;

    for (let gz = z0; gz <= z1; gz++) {
      const wz = -MAP_HALF_SIZE_METERS + gz * spacing;
      const row = gz * res;
      for (let gx = x0; gx <= x1; gx++) {
        const wx = -MAP_HALF_SIZE_METERS + gx * spacing;
        const apx = wx - ax;
        const apz = wz - az;
        const t = clamp((apx * abx + apz * abz) / segLenSq, 0, 1);
        const closestX = ax + abx * t;
        const closestZ = az + abz * t;
        const dist = Math.hypot(wx - closestX, wz - closestZ);
        if (dist > radius) continue;

        const falloff = Math.pow(0.5 + 0.5 * Math.cos((Math.PI * dist) / radius), 1.4);
        const targetY = ay + (by - ay) * t;
        const idx = row + gx;
        const curr = heights[idx]!;
        heights[idx] = clamp(
          curr + (targetY - curr) * falloff * blendRate,
          MIN_ELEVATION_METERS,
          MAX_ELEVATION_METERS,
        );
        touched = true;
      }
    }

    return touched ? { x0, z0, x1, z1 } : null;
  }

  const x0 = worldToGridClamped(params.worldX - radius, res);
  const x1 = worldToGridClamped(params.worldX + radius, res);
  const z0 = worldToGridClamped(params.worldZ - radius, res);
  const z1 = worldToGridClamped(params.worldZ + radius, res);
  if (x1 < x0 || z1 < z0) return null;

  const w = x1 - x0 + 1;
  const h = z1 - z0 + 1;
  const dt = Math.min(Math.max(params.deltaSec, 0.008), 0.06);

  // Smooth brush reads from an immutable copy to avoid directional sweep bias
  let smoothSnapshot: Float32Array | null = null;
  if (params.brush === 'smooth') {
    smoothSnapshot = new Float32Array(w * h);
    for (let z = 0; z < h; z++) {
      const srcOff = (z0 + z) * res + x0;
      smoothSnapshot.set(heights.subarray(srcOff, srcOff + w), z * w);
    }
  }

  let touched = false;
  const maxRateMetersPerSec = 58 * params.strength;

  for (let gz = z0; gz <= z1; gz++) {
    const wz = -MAP_HALF_SIZE_METERS + gz * spacing;
    const dz = wz - params.worldZ;
    const row = gz * res;

    for (let gx = x0; gx <= x1; gx++) {
      const wx = -MAP_HALF_SIZE_METERS + gx * spacing;
      const dx = wx - params.worldX;
      const dist = Math.hypot(dx, dz);
      if (dist > radius) continue;

      const u = dist / radius;
      const falloff = Math.pow(0.5 + 0.5 * Math.cos(Math.PI * u), 1.45);
      const idx = row + gx;
      const curr = heights[idx]!;
      let next = curr;

      if (params.brush === 'raise') {
        next = curr + maxRateMetersPerSec * dt * falloff;
      } else if (params.brush === 'lower') {
        next = curr - maxRateMetersPerSec * dt * falloff;
      } else if (params.brush === 'level' && params.levelTargetY !== undefined) {
        const rate = clamp(params.strength * dt * 8.5 * falloff, 0, 1);
        next = curr + (params.levelTargetY - curr) * rate;
      } else if (params.brush === 'smooth' && smoothSnapshot) {
        const lx = gx - x0;
        const lz = gz - z0;
        let sum = 0;
        let weightSum = 0;
        for (let oz = -1; oz <= 1; oz++) {
          const nz = Math.max(0, Math.min(h - 1, lz + oz));
          for (let ox = -1; ox <= 1; ox++) {
            const nx = Math.max(0, Math.min(w - 1, lx + ox));
            const kw = ox === 0 && oz === 0 ? 4 : ox === 0 || oz === 0 ? 2 : 1;
            sum += smoothSnapshot[nz * w + nx]! * kw;
            weightSum += kw;
          }
        }
        const avg = sum / weightSum;
        const rate = clamp(params.strength * dt * 11 * falloff, 0, 0.92);
        next = curr + (avg - curr) * rate;
      }

      heights[idx] = clamp(next, MIN_ELEVATION_METERS, MAX_ELEVATION_METERS);
      touched = true;
    }
  }

  return touched ? { x0, z0, x1, z1 } : null;
}

const RESOURCE_CHANNEL: Record<ResourceBrushId, 0 | 1 | 2 | 3> = {
  fertile: 0,
  forest: 1,
  ore: 2,
  oil: 3,
};

/**
 * Paints or erases natural resources (Fertile/Forest/Ore/Oil) directly into the 256x256 RGBA8 grid.
 */
export function applyResourceBrush(
  resources: Uint8Array,
  resolution: number,
  worldX: number,
  worldZ: number,
  radiusMeters: number,
  strength: number,
  channelId: ResourceBrushId,
  erase: boolean,
  deltaSec: number,
): GridRect | null {
  const spacing = MAP_SIZE_METERS / (resolution - 1);
  const radius = Math.max(spacing, radiusMeters);
  const x0 = worldToGridClamped(worldX - radius, resolution);
  const x1 = worldToGridClamped(worldX + radius, resolution);
  const z0 = worldToGridClamped(worldZ - radius, resolution);
  const z1 = worldToGridClamped(worldZ + radius, resolution);
  if (x1 < x0 || z1 < z0) return null;

  const ch = RESOURCE_CHANNEL[channelId];
  const dt = Math.min(Math.max(deltaSec, 0.01), 0.08);
  const deltaPerSec = 420 * strength;
  let touched = false;

  for (let gz = z0; gz <= z1; gz++) {
    const wz = -MAP_HALF_SIZE_METERS + gz * spacing;
    for (let gx = x0; gx <= x1; gx++) {
      const wx = -MAP_HALF_SIZE_METERS + gx * spacing;
      const dist = Math.hypot(wx - worldX, wz - worldZ);
      if (dist > radius) continue;

      const falloff = 0.5 + 0.5 * Math.cos((Math.PI * dist) / radius);
      const idx = (gz * resolution + gx) * 4 + ch;
      const curr = resources[idx]!;
      const step = deltaPerSec * dt * falloff;
      resources[idx] = erase
        ? Math.max(0, Math.round(curr - step))
        : Math.min(255, Math.round(curr + step));
      touched = true;
    }
  }

  return touched ? { x0, z0, x1, z1 } : null;
}
