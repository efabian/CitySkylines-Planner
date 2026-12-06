import { MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../core/constants';
import type { Heightfield } from '../map/heightfield';
import { makeStraightBezier } from '../network/bezier';
import type { RoadGraph } from '../network/roadGraph';
import type { RoadTypeId } from '../network/roadTypes';
import type { ZoneGrid } from './zoneGrid';
import type { ZoneTypeId } from './zoneTypes';

export interface ShowcaseCityResult {
  centerX: number;
  centerZ: number;
  addedSegments: number;
  zonedCells: number;
}

function sampleWaterDepth(
  waterData: Float32Array,
  waterRes: number,
  wx: number,
  wz: number,
): number {
  const u = (wx + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
  const v = (wz + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
  if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
  const gx = Math.min(waterRes - 1, Math.max(0, Math.round(u * (waterRes - 1))));
  const gz = Math.min(waterRes - 1, Math.max(0, Math.round(v * (waterRes - 1))));
  return waterData[(gz * waterRes + gx) * 4 + 1] ?? 0;
}

/**
 * Finds the highest-value flat, dry waterfront/valley center inside the inner playable region
 * to anchor an iconic downtown skyline.
 */
function findBestDowntownCenter(
  heightfield: Heightfield,
  waterData: Float32Array,
  waterRes: number,
  seaLevel: number,
): { x: number; z: number } {
  let bestX = 0;
  let bestZ = 160;
  let bestScore = -Infinity;

  for (let z = -960; z <= 960; z += 120) {
    for (let x = -960; x <= 960; x += 120) {
      // Score a 5x5 local patch around (x, z) for flatness, dryness, and waterfront proximity
      let dryFlatCount = 0;
      let nearbyWaterCount = 0;
      let validCenter = true;

      for (let dz = -240; dz <= 240; dz += 120) {
        for (let dx = -240; dx <= 240; dx += 120) {
          const sx = x + dx;
          const sz = z + dz;
          const h = heightfield.sampleHeight(sx, sz);
          const wd = sampleWaterDepth(waterData, waterRes, sx, sz);
          const slope = heightfield.sampleSlopeDeg(sx, sz);

          if (wd > 0.25 || h < seaLevel + 1.2) {
            nearbyWaterCount += 1;
            if (dx === 0 && dz === 0) validCenter = false;
          } else if (slope < 15 && h < seaLevel + 95) {
            dryFlatCount += 1;
          }
        }
      }

      if (!validCenter || dryFlatCount < 10) continue;

      const distFromOrigin = Math.hypot(x, z);
      const waterfrontBonus = nearbyWaterCount > 0 && nearbyWaterCount <= 9 ? 5.5 : 0;
      const score = dryFlatCount * 1.4 + waterfrontBonus - distFromOrigin * 0.004;
      if (score > bestScore) {
        bestScore = score;
        bestX = x;
        bestZ = z;
      }
    }
  }

  return { x: bestX, z: bestZ };
}

/**
 * One-click Cities: Skylines Showcase Downtown Generator:
 * 1) Locates the prime flat/waterfront basin on ANY generated or imported map
 * 2) Constructs an organic multi-tier road grid (6-lane spine, 4-lane avenues, 2-lane side streets,
 *    auto-bridging across river channels and respecting cliffs)
 * 3) Projects roadside 8m×8m zoning grids and paints layered urban districts:
 *    Office & High-Commercial core -> High-Residential midtown -> Low-Residential suburbs -> Industrial edge
 */
export function generateShowcaseCity(
  roadGraph: RoadGraph,
  zoneGrid: ZoneGrid,
  heightfield: Heightfield,
  waterData: Float32Array,
  waterRes: number,
  seaLevel: number,
): ShowcaseCityResult {
  const center = findBestDowntownCenter(heightfield, waterData, waterRes, seaLevel);

  const blockX = 112; // 14 cells -> fits 24m avenue + two 4-cell (32m) opposing blocks cleanly
  const blockZ = 104;
  const gridHalfX = 3; // 7x7 node grid = 6x6 city blocks (~672m x 624m metropolis core)
  const gridHalfZ = 3;

  // Create valid grid nodes on dry, buildable terrain (avoiding existing nodes & cliffs)
  const gridNodeIds = new Map<string, number>();

  for (let gz = -gridHalfZ; gz <= gridHalfZ; gz++) {
    for (let gx = -gridHalfX; gx <= gridHalfX; gx++) {
      // Slightly trim outer corners for a more organic skyline footprint instead of a rigid square
      if (Math.abs(gx) === gridHalfX && Math.abs(gz) === gridHalfZ) continue;

      const wx = center.x + gx * blockX;
      const wz = center.z + gz * blockZ;
      if (Math.abs(wx) > MAP_HALF_SIZE_METERS - 120 || Math.abs(wz) > MAP_HALF_SIZE_METERS - 120) {
        continue;
      }

      const h = heightfield.sampleHeight(wx, wz);
      const wd = sampleWaterDepth(waterData, waterRes, wx, wz);
      const slope = heightfield.sampleSlopeDeg(wx, wz);
      if (wd > 0.3 || h < seaLevel + 1.2 || slope > 21) continue;

      // Reuse nearby node if already close
      const near = roadGraph.findClosestNode({ x: wx, z: wz }, 24);
      if (near) {
        gridNodeIds.set(`${gx}:${gz}`, near.node.id);
      } else {
        const node = roadGraph.addNode(wx, h, wz, 0, 'ground');
        gridNodeIds.set(`${gx}:${gz}`, node.id);
      }
    }
  }

  let addedSegments = 0;

  const tryConnect = (gx0: number, gz0: number, gx1: number, gz1: number, roadType: RoadTypeId) => {
    const idA = gridNodeIds.get(`${gx0}:${gz0}`);
    const idB = gridNodeIds.get(`${gx1}:${gz1}`);
    if (idA === undefined || idB === undefined || idA === idB) return;

    const nA = roadGraph.getNode(idA);
    const nB = roadGraph.getNode(idB);
    if (!nA || !nB) return;

    // Avoid duplicate parallel segment between same node pair
    for (const segId of nA.segmentIds) {
      const seg = roadGraph.getSegment(segId);
      if (seg && (seg.startNodeId === idB || seg.endNodeId === idB)) return;
    }

    const bezier = makeStraightBezier({ x: nA.x, z: nA.z }, { x: nB.x, z: nB.z });
    const validation = roadGraph.validateDraft({
      bezier,
      startY: nA.y,
      endY: nB.y,
      elevationOffset: 0,
      roadTypeId: roadType,
      startNodeId: idA,
      endNodeId: idB,
      sampleGroundHeight: (x, z) => heightfield.sampleHeight(x, z),
      sampleWaterDepth: (x, z) => sampleWaterDepth(waterData, waterRes, x, z),
    });

    if (!validation.valid) return;
    roadGraph.addSegment(idA, idB, bezier.c1, bezier.c2, roadType, validation.autoMode);
    addedSegments += 1;
  };

  // Connect horizontal & vertical grid streets with hierarchical arterial sizing
  for (let gz = -gridHalfZ; gz <= gridHalfZ; gz++) {
    for (let gx = -gridHalfX; gx <= gridHalfX; gx++) {
      const roadH: RoadTypeId =
        gz === 0 ? 'boulevard-6' : Math.abs(gz) === 1 ? 'avenue-4' : 'local-2';
      const roadV: RoadTypeId =
        gx === 0 ? 'boulevard-6' : Math.abs(gx) === 1 ? 'avenue-4' : 'local-2';

      tryConnect(gx, gz, gx + 1, gz, roadH);
      tryConnect(gx, gz, gx, gz + 1, roadV);
    }
  }

  // Project roadside 8m×8m zoning grids along all new zonable ground roads
  zoneGrid.rebuildFromRoadGraph(roadGraph, heightfield, waterData, waterRes, seaLevel);

  // Paint realistic concentric Cities: Skylines urban districts around the downtown core
  let zonedCells = 0;
  for (const cell of zoneGrid.getAllCells()) {
    const dx = cell.x - center.x;
    const dz = cell.z - center.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 480) continue;

    let zone: ZoneTypeId;
    if (dist < 155) {
      // Supertall Financial / Office Core
      zone = dx + dz * 0.4 > -35 ? 'office' : 'com-high';
    } else if (dist < 265) {
      // High-Density Commercial & Residential Midtown Ring
      zone = dx < -65 ? 'res-high' : dz > 45 ? 'com-high' : 'office';
    } else if (dist < 365) {
      // Mid-rise Residential & Local Retail
      zone = dx > 165 && dz < -70 ? 'industrial' : dz < 0 ? 'res-high' : 'com-low';
    } else {
      // Outer Terraced Suburban Homes + small Industrial edge pocket
      zone = dx > 200 && dz < -80 ? 'industrial' : 'res-low';
    }

    cell.zoneType = zone;
    zonedCells += 1;
  }

  return {
    centerX: center.x,
    centerZ: center.z,
    addedSegments,
    zonedCells,
  };
}
