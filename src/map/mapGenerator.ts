import {
  HEIGHTFIELD_RESOLUTION,
  MAP_HALF_SIZE_METERS,
  MAP_SIZE_METERS,
  MAX_ELEVATION_METERS,
  MIN_ELEVATION_METERS,
} from '../core/constants';
import { applyHydraulicErosion } from './erosion';
import { buildNormalSplatBuffer } from './heightfield';
import { createNoise2D } from './noise';
import type { MapGenConfig, MapPresetId, MapStats, WaterSourceSpec } from './types';

export const RESOURCE_RESOLUTION = 256;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Signed distance from point (px, pz) to a smooth wandering river curve defined in normalized [-1, 1] coords.
 */
function distanceToRiverCurve(
  nx: number,
  nz: number,
  centerAtZ: (z: number) => number,
): number {
  const cx = centerAtZ(nz);
  return Math.abs(nx - cx);
}

interface PresetTerrainResult {
  heights: Float32Array;
  waterSources: WaterSourceSpec[];
}

function generatePresetHeightfield(
  preset: MapPresetId,
  seed: string,
  resolution: number,
  erosionStrength: number,
): PresetTerrainResult {
  const heights = new Float32Array(resolution * resolution);
  const macroNoise = createNoise2D(`${seed}:macro`);
  const ridgeNoise = createNoise2D(`${seed}:ridge`);
  const detailNoise = createNoise2D(`${seed}:detail`);

  // Deterministic river meander parameters
  const phaseA = (macroNoise.sample(3.1, 7.4) + 1) * Math.PI;
  const phaseB = (macroNoise.sample(-5.2, 2.9) + 1) * Math.PI;

  const waterSources: WaterSourceSpec[] = [];

  for (let gz = 0; gz < resolution; gz++) {
    // Normalized map coords in [-1, 1] (-1 = North/West, +1 = South/East)
    const nz = (gz / (resolution - 1)) * 2 - 1;
    const row = gz * resolution;

    for (let gx = 0; gx < resolution; gx++) {
      const nx = (gx / (resolution - 1)) * 2 - 1;

      const warp = macroNoise.warpedFbm(nx * 1.45, nz * 1.45, 0.42, 4);
      const ridge = ridgeNoise.ridgedFbm(nx * 2.1 + 11.4, nz * 2.1 - 4.2, 4);
      const hills = detailNoise.fbm(nx * 3.8, nz * 3.8, 3);
      const micro = detailNoise.sample(nx * 12.5, nz * 12.5);

      let h = 0;

      if (preset === 'coastal-bay') {
        // North-to-south coastal gradient: highlands in North (-Z), open ocean bay in South (+Z)
        const bayCenterDist = Math.hypot((nx - 0.08) * 1.05, (nz - 0.78) * 1.25);
        const bayCarve = 1 - smoothstep(0.28, 0.92, bayCenterDist);

        // Mountain range framing the North & Northeast skyline
        const northMountainMask = smoothstep(-0.18, -0.88, nz + warp * 0.22);
        const sideHillsMask = smoothstep(0.45, 1.05, Math.abs(nx)) * smoothstep(0.45, -0.25, nz);

        // Buildable flat coastal floodplain in center tile
        const baseLand = 14 + (0.25 - nz) * 28 + warp * 24 + hills * 10;
        const mountains = (northMountainMask * 285 + sideHillsMask * 145) * (0.35 + 0.75 * ridge);
        h = baseLand + mountains + micro * 2.2 - bayCarve * 68;

        // Carve a graceful meandering main river from northeast mountains into the southern bay
        const riverX = (z: number) =>
          0.16 * Math.sin(z * 3.1 + phaseA * 0.35) - 0.24 * z + 0.06;
        const rDist = distanceToRiverCurve(nx, nz, riverX);
        const riverWidth = 0.055 + smoothstep(-0.6, 0.55, nz) * 0.07;
        const riverChannel = 1 - smoothstep(riverWidth * 0.4, riverWidth * 2.2, rDist);
        const riverBedTarget = -14 + smoothstep(0.35, -0.95, nz) * 38;
        h = h * (1 - riverChannel * 0.92) + Math.min(h, riverBedTarget) * (riverChannel * 0.92);

        // Gentle shoreline shelf & riverfront terrace flattening for skyline building
        if (h > 3 && h < 34) {
          const terrace = smoothstep(3, 34, h);
          h = 3 + (terrace * 0.68 + terrace * terrace * 0.32) * 31;
        }
      } else if (preset === 'alpine-valley') {
        // Dramatic glacial U-shaped river valley cutting diagonally through snow-capped peaks
        const valleyCenterX = (z: number) => 0.22 * Math.sin(z * 2.6 + phaseA * 0.3) + z * 0.14;
        const vDist = distanceToRiverCurve(nx, nz, valleyCenterX);

        // Wide flat valley floor + steep alpine walls
        const wallMask = smoothstep(0.16, 0.78, vDist + warp * 0.12);
        const valleyFloorElev = 12 + (-nz * 0.5 + 0.5) * 34; // slopes gently downhill N -> S
        const peaks = Math.pow(wallMask, 1.35) * (240 + 185 * ridge) + wallMask * hills * 32;

        // Carve central alpine river channel
        const riverMask = 1 - smoothstep(0.025, 0.095, vDist);
        const riverBed = valleyFloorElev - 19;
        h = valleyFloorElev + peaks + hills * 4.5 + micro * 2.0;
        h = h * (1 - riverMask) + riverBed * riverMask;

        // Open outlet fjord at southern edge
        const southOutlet = smoothstep(0.62, 1.0, nz) * (1 - smoothstep(0.12, 0.42, vDist));
        h -= southOutlet * 26;
      } else if (preset === 'archipelago') {
        // Multi-island coastal archipelago with navigable turquoise channels
        const r = Math.hypot(nx, nz);
        const radialFalloff = 1 - smoothstep(0.35, 1.05, r);

        // Main central city island + satellite islands
        const mainIsland = 1 - smoothstep(0.18, 0.54, Math.hypot(nx * 1.1, nz * 1.15) + warp * 0.16);
        const eastIsland = 1 - smoothstep(0.14, 0.44, Math.hypot(nx - 0.54, nz + 0.22) + warp * 0.14);
        const westIsland = 1 - smoothstep(0.14, 0.46, Math.hypot(nx + 0.52, nz - 0.28) + warp * 0.14);
        const northIsland = 1 - smoothstep(0.15, 0.42, Math.hypot(nx + 0.08, nz + 0.62) + warp * 0.15);

        const islandUnion = Math.max(mainIsland, eastIsland * 0.88, westIsland * 0.85, northIsland * 0.92);
        const coastalRelief = islandUnion * (72 + 125 * ridge * islandUnion) + radialFalloff * 24;
        const oceanBed = -34 + warp * 12;

        h = oceanBed + coastalRelief + hills * 14 * islandUnion + micro * 1.8;

        // Flatten buildable coastal plateaus around 8m-28m
        if (h > 4 && h < 36) {
          h = 4 + (h - 4) * 0.62;
        }
      } else {
        // twin-rivers: two highland rivers from NW and NE converging into a wide central basin & south bay
        const leftRiverX = (z: number) =>
          z < 0.08
            ? -0.58 * (-z + 0.08) / 1.08 + 0.08 * Math.sin(z * 4.5 + phaseA)
            : 0.12 * Math.sin((z - 0.08) * 3.4 + phaseB * 0.3);
        const rightRiverX = (z: number) =>
          z < 0.08
            ? 0.62 * (-z + 0.08) / 1.08 + 0.08 * Math.cos(z * 4.2 + phaseB)
            : 0.12 * Math.sin((z - 0.08) * 3.4 + phaseB * 0.3);

        const dLeft = distanceToRiverCurve(nx, nz, leftRiverX);
        const dRight = distanceToRiverCurve(nx, nz, rightRiverX);
        const dRiver = Math.min(dLeft, dRight);

        const plateauHeight = 24 + smoothstep(0.55, -0.9, nz) * 95;
        const rimMountains =
          smoothstep(0.55, 1.05, Math.hypot(nx * 0.9, Math.min(nz, 0.25) * 1.2)) *
          (145 + 165 * ridge);

        const southBay = (1 - smoothstep(0.25, 0.82, Math.hypot(nx * 1.1, nz - 0.92))) * 68;

        h = plateauHeight + rimMountains + warp * 26 + hills * 12 + micro * 2.0 - southBay;

        const riverWidth = nz > 0.08 ? 0.085 : 0.052;
        const riverMask = 1 - smoothstep(riverWidth * 0.38, riverWidth * 2.0, dRiver);
        const riverBed = -12 + smoothstep(0.4, -0.95, nz) * 44;
        h = h * (1 - riverMask * 0.93) + Math.min(h, riverBed) * (riverMask * 0.93);
      }

      heights[row + gx] = clamp(h, MIN_ELEVATION_METERS, MAX_ELEVATION_METERS);
    }
  }

  // Hydraulic + thermal erosion for authentic geological valleys, gullies, and sediment fans
  if (erosionStrength > 0.01) {
    applyHydraulicErosion(heights, resolution, seed, erosionStrength);
    for (let i = 0; i < heights.length; i++) {
      heights[i] = clamp(heights[i]!, MIN_ELEVATION_METERS, MAX_ELEVATION_METERS);
    }
  }

  // Place headwater spring sources matching each preset's carved river headwaters
  if (preset === 'coastal-bay') {
    const startZ = -0.88;
    const startX = 0.16 * Math.sin(startZ * 3.1 + phaseA * 0.35) - 0.24 * startZ + 0.06;
    waterSources.push({
      x: startX * MAP_HALF_SIZE_METERS,
      z: startZ * MAP_HALF_SIZE_METERS,
      radius: 170,
      targetLevel: 26,
      strength: 0.72,
    });
  } else if (preset === 'alpine-valley') {
    const startZ = -0.9;
    const startX = 0.22 * Math.sin(startZ * 2.6 + phaseA * 0.3) + startZ * 0.14;
    waterSources.push({
      x: startX * MAP_HALF_SIZE_METERS,
      z: startZ * MAP_HALF_SIZE_METERS,
      radius: 190,
      targetLevel: 40,
      strength: 0.78,
    });
  } else if (preset === 'twin-rivers') {
    waterSources.push(
      {
        x: -0.52 * MAP_HALF_SIZE_METERS,
        z: -0.88 * MAP_HALF_SIZE_METERS,
        radius: 155,
        targetLevel: 36,
        strength: 0.68,
      },
      {
        x: 0.56 * MAP_HALF_SIZE_METERS,
        z: -0.88 * MAP_HALF_SIZE_METERS,
        radius: 155,
        targetLevel: 36,
        strength: 0.68,
      },
    );
  }

  return { heights, waterSources };
}

/**
 * Generates Cities: Skylines natural resource masks (Fertile, Forest, Ore, Oil)
 * as a 256x256 RGBA8 grid derived from elevation, slope, water proximity, and seeded noise.
 */
export function buildResourceMap(
  heights: Float32Array,
  heightRes: number,
  seaLevel: number,
  seed: string,
): Uint8Array {
  const res = RESOURCE_RESOLUTION;
  const out = new Uint8Array(res * res * 4);
  const resNoise = createNoise2D(`${seed}:resources`);
  const spacing = MAP_SIZE_METERS / (heightRes - 1);

  for (let rz = 0; rz < res; rz++) {
    const v = rz / (res - 1);
    const hz = Math.min(heightRes - 2, Math.max(1, Math.round(v * (heightRes - 1))));
    const nz = v * 2 - 1;

    for (let rx = 0; rx < res; rx++) {
      const u = rx / (res - 1);
      const hx = Math.min(heightRes - 2, Math.max(1, Math.round(u * (heightRes - 1))));
      const nx = u * 2 - 1;

      const idxH = hz * heightRes + hx;
      const h = heights[idxH]!;
      const dx = (heights[idxH + 1]! - heights[idxH - 1]!) / (2 * spacing);
      const dz = (heights[idxH + heightRes]! - heights[idxH - heightRes]!) / (2 * spacing);
      const slope = Math.hypot(dx, dz);

      const aboveSea = h - seaLevel;

      // R: Fertile alluvial plains (low elevation above water, gentle slope)
      const nFertile = resNoise.fbm(nx * 3.1 + 1.5, nz * 3.1 - 2.4, 3) * 0.5 + 0.5;
      const fertile =
        aboveSea > 1.5 && aboveSea < 42
          ? smoothstep(0.32, 0.06, slope) * smoothstep(42, 8, aboveSea) * smoothstep(0.42, 0.72, nFertile)
          : 0;

      // G: Dense forestry (mid-elevation hills & valley edges, moderate slope)
      const nForest = resNoise.fbm(nx * 4.4 - 6.2, nz * 4.4 + 3.1, 4) * 0.5 + 0.5;
      const forest =
        aboveSea > 4 && aboveSea < 185
          ? smoothstep(0.68, 0.18, slope) * smoothstep(185, 65, aboveSea) * smoothstep(0.36, 0.68, nForest)
          : 0;

      // B: Ore deposits (high rocky highlands & steep ridges)
      const nOre = resNoise.fbm(nx * 3.7 + 9.8, nz * 3.7 + 5.3, 3) * 0.5 + 0.5;
      const ore =
        aboveSea > 65
          ? smoothstep(65, 160, aboveSea) * smoothstep(0.48, 0.76, nOre)
          : 0;

      // A: Oil pockets (deep basins & coastal shelves)
      const nOil = resNoise.fbm(nx * 3.2 - 11.4, nz * 3.2 - 7.1, 3) * 0.5 + 0.5;
      const oil =
        aboveSea > -15 && aboveSea < 35
          ? smoothstep(0.24, 0.04, slope) * smoothstep(0.62, 0.82, nOil)
          : 0;

      const outIdx = (rz * res + rx) * 4;
      out[outIdx] = Math.round(clamp(fertile, 0, 1) * 255);
      out[outIdx + 1] = Math.round(clamp(forest, 0, 1) * 255);
      out[outIdx + 2] = Math.round(clamp(ore, 0, 1) * 255);
      out[outIdx + 3] = Math.round(clamp(oil, 0, 1) * 255);
    }
  }

  return out;
}

/**
 * Computes summary terrain statistics (min/max elevation, water coverage, buildable flat percentage).
 */
export function computeMapStats(
  heights: Float32Array,
  resolution: number,
  seaLevel: number,
  waterData: Float32Array,
  waterRes: number,
  generationMs: number,
): MapStats {
  let minElevation = Infinity;
  let maxElevation = -Infinity;
  let buildableCount = 0;
  let sampleTotal = 0;
  const spacing = MAP_SIZE_METERS / (resolution - 1);

  for (let z = 1; z < resolution - 1; z += 2) {
    const row = z * resolution;
    for (let x = 1; x < resolution - 1; x += 2) {
      const idx = row + x;
      const h = heights[idx]!;
      if (h < minElevation) minElevation = h;
      if (h > maxElevation) maxElevation = h;

      const slope = Math.hypot(
        (heights[idx + 1]! - heights[idx - 1]!) / (2 * spacing),
        (heights[idx + resolution]! - heights[idx - resolution]!) / (2 * spacing),
      );
      if (h > seaLevel + 1.5 && slope < 0.22) {
        buildableCount += 1;
      }
      sampleTotal += 1;
    }
  }

  let wetCells = 0;
  const totalWaterCells = waterRes * waterRes;
  for (let i = 0; i < totalWaterCells; i++) {
    if (waterData[i * 4 + 1]! > 0.15) {
      wetCells += 1;
    }
  }

  return {
    minElevation: Number(minElevation.toFixed(1)),
    maxElevation: Number(maxElevation.toFixed(1)),
    waterCoveragePct: Number(((wetCells / totalWaterCells) * 100).toFixed(1)),
    buildablePct: Number(((buildableCount / Math.max(1, sampleTotal)) * 100).toFixed(1)),
    generationMs: Math.round(generationMs),
  };
}

export function generateTerrainBase(
  config: MapGenConfig,
  resolution = HEIGHTFIELD_RESOLUTION,
): {
  resolution: number;
  heights: Float32Array;
  normalSplat: Uint8Array;
  resources: Uint8Array;
  waterSources: WaterSourceSpec[];
} {
  const { heights, waterSources } = generatePresetHeightfield(
    config.preset,
    config.seed,
    resolution,
    config.erosionStrength,
  );
  const normalSplat = buildNormalSplatBuffer(heights, resolution);
  const resources = buildResourceMap(heights, resolution, config.seaLevel, config.seed);

  return {
    resolution,
    heights,
    normalSplat,
    resources,
    waterSources,
  };
}
