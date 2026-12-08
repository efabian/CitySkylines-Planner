import { PLOPPABLE_SPECS, type PloppableInstance } from '../buildings/ploppables';
import { MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../core/constants';
import type { Heightfield } from '../map/heightfield';
import { sampleBezierUniform } from '../network/bezier';
import type { RoadGraph } from '../network/roadGraph';
import type { ZoneGrid } from '../zoning/zoneGrid';

export const SIM_FIELD_RESOLUTION = 128;

export interface RciDemand {
  /** -100 to +100 (Cities: Skylines demand bars) */
  residential: number;
  commercial: number;
  industrial: number;
}

export interface CitySimMetrics {
  rci: RciDemand;
  averageLandValue: number; // $/m²
  averageNoisePct: number;
  jobsCapacity: number;
  housingCapacity: number;
}

export interface CitySimFieldResult {
  resolution: number;
  /** Packed RGBA8: R = landValue, G = noise, B = groundPollution, A = 255 */
  fieldBuffer: Uint8Array;
  metrics: CitySimMetrics;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function addRadialSplat(
  grid: Float32Array,
  res: number,
  worldX: number,
  worldZ: number,
  radiusMeters: number,
  intensity: number,
): void {
  const cellSize = MAP_SIZE_METERS / (res - 1);
  const cx = ((worldX + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS) * (res - 1);
  const cz = ((worldZ + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS) * (res - 1);
  const radCells = Math.ceil(radiusMeters / cellSize);

  const x0 = Math.max(0, Math.floor(cx - radCells));
  const x1 = Math.min(res - 1, Math.ceil(cx + radCells));
  const z0 = Math.max(0, Math.floor(cz - radCells));
  const z1 = Math.min(res - 1, Math.ceil(cz + radCells));

  for (let z = z0; z <= z1; z++) {
    const dz = (z - cz) * cellSize;
    const row = z * res;
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) * cellSize;
      const dist = Math.hypot(dx, dz);
      if (dist >= radiusMeters) continue;
      const falloff = 1 - dist / radiusMeters;
      grid[row + x]! += intensity * falloff * falloff;
    }
  }
}

/**
 * Computes Cities: Skylines spatial simulation heatmaps (Land Value, Noise Pollution,
 * Ground Pollution) and dynamic RCI demand bars from the live terrain, water, roads, and zones.
 */
export function computeCitySimFields(
  heightfield: Heightfield,
  waterData: Float32Array,
  waterRes: number,
  seaLevel: number,
  roadGraph: RoadGraph,
  zoneGrid: ZoneGrid,
  ploppables: readonly PloppableInstance[] = [],
): CitySimFieldResult {
  const res = SIM_FIELD_RESOLUTION;
  const count = res * res;
  const landValue = new Float32Array(count);
  const noise = new Float32Array(count);
  const pollution = new Float32Array(count);

  const cellSize = MAP_SIZE_METERS / (res - 1);

  // 1. Base environmental land value from waterfront views + gentle scenic elevation
  for (let gz = 0; gz < res; gz++) {
    const wz = -MAP_HALF_SIZE_METERS + gz * cellSize;
    const v = gz / (res - 1);
    const wzWater = Math.min(waterRes - 1, Math.max(0, Math.round(v * (waterRes - 1))));

    for (let gx = 0; gx < res; gx++) {
      const wx = -MAP_HALF_SIZE_METERS + gx * cellSize;
      const u = gx / (res - 1);
      const wxWater = Math.min(waterRes - 1, Math.max(0, Math.round(u * (waterRes - 1))));

      const h = heightfield.sampleHeight(wx, wz);
      const slope = heightfield.sampleSlopeDeg(wx, wz);
      const waterDepth = waterData[(wzWater * waterRes + wxWater) * 4 + 1] ?? 0;

      if (waterDepth > 0.25 || h < seaLevel + 0.5) {
        landValue[gz * res + gx] = 0;
        continue;
      }

      // Check waterfront proximity within ~240m
      let nearWater = 0;
      const step = 6;
      for (let dz = -step; dz <= step; dz += 3) {
        for (let dx = -step; dx <= step; dx += 3) {
          const nx = Math.min(waterRes - 1, Math.max(0, wxWater + dx));
          const nz = Math.min(waterRes - 1, Math.max(0, wzWater + dz));
          if ((waterData[(nz * waterRes + nx) * 4 + 1] ?? 0) > 0.45) {
            const d = Math.hypot(dx, dz) / step;
            nearWater = Math.max(nearWater, 1 - d * 0.7);
          }
        }
      }

      const elevationBonus = clamp((h - seaLevel) / 140, 0, 0.26);
      const slopePenalty = clamp((slope - 14) / 28, 0, 0.22);
      landValue[gz * res + gx] = clamp(0.22 + nearWater * 0.44 + elevationBonus - slopePenalty, 0.05, 0.9);
    }
  }

  // 2. Road noise emitters (highways, rail, 6-lane boulevards) & accessibility value bonus
  for (const seg of roadGraph.getAllSegments()) {
    const bezier = roadGraph.getSegmentBezier(seg);
    const samples = sampleBezierUniform(bezier, 38);
    const isHighway = seg.roadTypeId === 'highway-3' || seg.roadTypeId === 'ramp-1';
    const isBlvd = seg.roadTypeId === 'boulevard-6';
    const isRail = seg.roadTypeId === 'rail-2';

    for (const s of samples) {
      if (isHighway) {
        addRadialSplat(noise, res, s.x, s.z, 260, 0.36);
      } else if (isBlvd) {
        addRadialSplat(noise, res, s.x, s.z, 190, 0.22);
        addRadialSplat(landValue, res, s.x, s.z, 180, 0.09);
      } else if (isRail) {
        addRadialSplat(noise, res, s.x, s.z, 220, 0.28);
      } else {
        addRadialSplat(landValue, res, s.x, s.z, 130, 0.05);
      }
    }
  }

  // 3. Zone emitters (Office/Commercial prestige vs Commercial/Industrial noise & pollution) & RCI balance
  let resLow = 0;
  let resHigh = 0;
  let comLow = 0;
  let comHigh = 0;
  let office = 0;
  let industrial = 0;

  let zoneSampleStep = 0;
  for (const cell of zoneGrid.getAllCells()) {
    if (cell.zoneType === 'none') continue;
    zoneSampleStep += 1;

    switch (cell.zoneType) {
      case 'res-low':
        resLow += 1;
        break;
      case 'res-high':
        resHigh += 1;
        break;
      case 'com-low':
        comLow += 1;
        break;
      case 'com-high':
        comHigh += 1;
        break;
      case 'office':
        office += 1;
        break;
      case 'industrial':
        industrial += 1;
        break;
    }

    // Splat every 3rd zone cell for smooth fast field accumulation
    if (zoneSampleStep % 3 !== 0) continue;
    if (cell.zoneType === 'office') {
      addRadialSplat(landValue, res, cell.x, cell.z, 200, 0.055);
    } else if (cell.zoneType === 'com-high') {
      addRadialSplat(landValue, res, cell.x, cell.z, 160, 0.04);
      addRadialSplat(noise, res, cell.x, cell.z, 150, 0.065);
    } else if (cell.zoneType === 'industrial') {
      addRadialSplat(noise, res, cell.x, cell.z, 230, 0.12);
      addRadialSplat(pollution, res, cell.x, cell.z, 240, 0.16);
    }
  }

  // 3b. Ploppable landmarks, parks & utilities boost Land Value (and emit realistic localized noise)
  for (let i = 0; i < ploppables.length; i++) {
    const p = ploppables[i]!;
    const spec = PLOPPABLE_SPECS[p.typeId];
    if (spec.landValueRadius > 0 && spec.landValueBoost > 0) {
      addRadialSplat(landValue, res, p.x, p.z, spec.landValueRadius, spec.landValueBoost);
    }
    if (spec.noiseRadius > 0 && spec.noiseIntensity > 0) {
      addRadialSplat(noise, res, p.x, p.z, spec.noiseRadius, spec.noiseIntensity);
    }
  }

  // 4. Combine into final RGBA8 GPU texture & summary KPIs
  const fieldBuffer = new Uint8Array(count * 4);
  let lvSum = 0;
  let lvCount = 0;
  let noiseSum = 0;

  for (let i = 0; i < count; i++) {
    const nVal = clamp(noise[i]!, 0, 1);
    const pVal = clamp(pollution[i]!, 0, 1);
    const rawLv = landValue[i]!;
    const lv = rawLv > 0 ? clamp(rawLv - nVal * 0.28 - pVal * 0.55, 0.04, 1) : 0;

    if (rawLv > 0) {
      lvSum += lv;
      noiseSum += nVal;
      lvCount += 1;
    }

    const o = i * 4;
    fieldBuffer[o] = Math.round(lv * 255);
    fieldBuffer[o + 1] = Math.round(nVal * 255);
    fieldBuffer[o + 2] = Math.round(pVal * 255);
    fieldBuffer[o + 3] = 255;
  }

  // RCI demand model: balances housing vs retail shoppers vs office/industrial jobs
  const housingCapacity = resLow * 5 + resHigh * 22;
  const comJobs = comLow * 7 + comHigh * 24;
  const indOfficeJobs = industrial * 16 + office * 28;
  const jobsCapacity = comJobs + indOfficeJobs;

  let rDemand: number;
  let cDemand: number;
  let iDemand: number;

  if (housingCapacity + jobsCapacity === 0) {
    // Fresh city has strong balanced starter demand (just like a brand new CS map!)
    rDemand = 78;
    cDemand = 46;
    iDemand = 62;
  } else {
    const idealHousing = jobsCapacity * 1.15;
    const idealCom = housingCapacity * 0.36;
    const idealInd = housingCapacity * 0.52;

    rDemand = clamp(Math.round(((idealHousing - housingCapacity) / Math.max(120, idealHousing)) * 100 + 24), -40, 100);
    cDemand = clamp(Math.round(((idealCom - comJobs) / Math.max(80, idealCom)) * 100 + 18), -40, 100);
    iDemand = clamp(Math.round(((idealInd - indOfficeJobs) / Math.max(100, idealInd)) * 100 + 20), -40, 100);
  }

  const avgLvNorm = lvCount > 0 ? lvSum / lvCount : 0.35;
  const avgNoiseNorm = lvCount > 0 ? noiseSum / lvCount : 0;

  return {
    resolution: res,
    fieldBuffer,
    metrics: {
      rci: {
        residential: rDemand,
        commercial: cDemand,
        industrial: iDemand,
      },
      averageLandValue: Math.round(18 + avgLvNorm * 112), // $18 - $130 / m²
      averageNoisePct: Math.round(avgNoiseNorm * 100),
      jobsCapacity,
      housingCapacity,
    },
  };
}
