import { CELL_SIZE_METERS, MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../core/constants';
import { hash2D, hashSeed } from '../core/prng';
import type { Heightfield } from '../map/heightfield';
import { ZONE_BLOCK_DEPTH, type ZoneCell, type ZoneGrid } from './zoneGrid';
import { ZONE_TYPES, type ZoneTypeId } from './zoneTypes';

export interface BuildingLot {
  id: string;
  zoneType: Exclude<ZoneTypeId, 'none'>;
  segmentId: number;
  side: -1 | 1;
  /** Lot center in world meters */
  x: number;
  y: number;
  z: number;
  /** Footprint dimensions in meters (width along road, depth away from road) */
  widthMeters: number;
  depthMeters: number;
  /** Cell dimensions */
  widthCells: number;
  depthCells: number;
  /** Rotation angle facing the road */
  yaw: number;
  /** Outward perpendicular normal */
  outX: number;
  outZ: number;
  /** Road forward tangent */
  tanX: number;
  tanZ: number;
  /** Building architectural level 1..5 driven by land value / centrality */
  level: 1 | 2 | 3 | 4 | 5;
  /** Target roof height in meters */
  heightMeters: number;
  /** Deterministic per-building style & window seed */
  seed: number;
}

/**
 * Greedy Cities: Skylines lot subdivision packer:
 * Groups contiguous same-zone roadside cells into buildable 1x1..4x4 lots facing the road
 * (row 0 frontage required) with organic skyline height falloff from downtown core to suburbs.
 */
export function packZoneLots(
  zoneGrid: ZoneGrid,
  heightfield: Heightfield,
  waterData: Float32Array,
  waterRes: number,
  worldSeed: string,
): BuildingLot[] {
  const baseSeed = hashSeed(worldSeed);
  const lots: BuildingLot[] = [];

  // Group zoned cells by (segmentId, side)
  const flanks = new Map<string, Map<string, ZoneCell>>();
  const flankMaxCol = new Map<string, number>();

  for (const cell of zoneGrid.getAllCells()) {
    if (cell.zoneType === 'none') continue;
    const fk = `${cell.segmentId}:${cell.side}`;
    let map = flanks.get(fk);
    if (!map) {
      map = new Map();
      flanks.set(fk, map);
    }
    map.set(`${cell.col}:${cell.row}`, cell);
    const prevMax = flankMaxCol.get(fk) ?? 0;
    if (cell.col > prevMax) flankMaxCol.set(fk, cell.col);
  }

  // Compute centroid of all high-density / office cells so skyscrapers peak dramatically in the core
  let coreSumX = 0;
  let coreSumZ = 0;
  let coreCount = 0;
  for (const cell of zoneGrid.getAllCells()) {
    if (cell.zoneType === 'office' || cell.zoneType === 'com-high') {
      coreSumX += cell.x;
      coreSumZ += cell.z;
      coreCount += 1;
    }
  }
  const coreX = coreCount > 0 ? coreSumX / coreCount : 0;
  const coreZ = coreCount > 0 ? coreSumZ / coreCount : 0;

  const sampleWaterProximity = (wx: number, wz: number): number => {
    const u = (wx + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
    const v = (wz + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
    const gx = Math.min(waterRes - 1, Math.max(0, Math.round(u * (waterRes - 1))));
    const gz = Math.min(waterRes - 1, Math.max(0, Math.round(v * (waterRes - 1))));
    // Check 120m radius around cell for scenic waterfront land-value bonus
    const step = 4;
    for (let dz = -step; dz <= step; dz += 2) {
      for (let dx = -step; dx <= step; dx += 2) {
        const nx = Math.min(waterRes - 1, Math.max(0, gx + dx));
        const nz = Math.min(waterRes - 1, Math.max(0, gz + dz));
        if ((waterData[(nz * waterRes + nx) * 4 + 1] ?? 0) > 0.35) {
          return 1;
        }
      }
    }
    return 0;
  };

  for (const [flankKey, gridMap] of flanks.entries()) {
    const maxCol = flankMaxCol.get(flankKey) ?? 0;
    const used = new Set<string>();

    for (let col = 0; col <= maxCol; col++) {
      const frontCell = gridMap.get(`${col}:0`);
      if (!frontCell || frontCell.zoneType === 'none' || used.has(`${col}:0`)) continue;

      const zType = frontCell.zoneType;
      const spec = ZONE_TYPES[zType];
      const cellSeed = hash2D(Math.round(frontCell.x), Math.round(frontCell.z), baseSeed);

      // Measure max contiguous width available along row 0
      let maxAvailW = 0;
      while (maxAvailW < spec.maxLotWidth) {
        const k = `${col + maxAvailW}:0`;
        const c = gridMap.get(k);
        if (!c || c.zoneType !== zType || used.has(k)) break;
        maxAvailW += 1;
      }

      if (maxAvailW < spec.minLotWidth) continue;

      // Deterministic preferred lot width so skylines have natural rhythmic variation (e.g. 2x3, 3x4, 4x4)
      const preferredW =
        spec.minLotWidth +
        Math.floor(cellSeed * (Math.min(maxAvailW, spec.maxLotWidth) - spec.minLotWidth + 0.999));
      const lotW = Math.max(spec.minLotWidth, Math.min(maxAvailW, preferredW));

      // Measure max uniform depth across all lotW columns
      let maxAvailD = 0;
      for (let r = 0; r < Math.min(ZONE_BLOCK_DEPTH, spec.maxLotDepth); r++) {
        let rowComplete = true;
        for (let dc = 0; dc < lotW; dc++) {
          const k = `${col + dc}:${r}`;
          const c = gridMap.get(k);
          if (!c || c.zoneType !== zType || used.has(k)) {
            rowComplete = false;
            break;
          }
        }
        if (!rowComplete) break;
        maxAvailD += 1;
      }

      let chosenW = lotW;
      if (maxAvailD < spec.minLotDepth) {
        // Fallback: try narrower width if deep lot was partially blocked
        if (lotW > spec.minLotWidth) {
          maxAvailD = 0;
          for (let r = 0; r < Math.min(ZONE_BLOCK_DEPTH, spec.maxLotDepth); r++) {
            let ok = true;
            for (let dc = 0; dc < spec.minLotWidth; dc++) {
              const k = `${col + dc}:${r}`;
              const c = gridMap.get(k);
              if (!c || c.zoneType !== zType || used.has(k)) {
                ok = false;
                break;
              }
            }
            if (!ok) break;
            maxAvailD += 1;
          }
          if (maxAvailD < spec.minLotDepth) continue;
          chosenW = spec.minLotWidth;
        } else {
          continue;
        }
      }

      const finalW = chosenW;
      const finalD = Math.min(maxAvailD, spec.maxLotDepth);

      // Mark lot cells consumed and average exact world center
      let sumX = 0;
      let sumZ = 0;
      let count = 0;
      let maxCornerY = -Infinity;
      let minCornerY = Infinity;

      for (let dc = 0; dc < finalW; dc++) {
        for (let dr = 0; dr < finalD; dr++) {
          const k = `${col + dc}:${dr}`;
          used.add(k);
          const c = gridMap.get(k)!;
          sumX += c.x;
          sumZ += c.z;
          const h = heightfield.sampleHeight(c.x, c.z);
          if (h > maxCornerY) maxCornerY = h;
          if (h < minCornerY) minCornerY = h;
          count += 1;
        }
      }

      const cx = sumX / count;
      const cz = sumZ / count;
      const cy = heightfield.sampleHeight(cx, cz);

      // Skyline height envelope: taller near downtown core & waterfront, varied by lot area + seed
      const distToCore = Math.hypot(cx - coreX, cz - coreZ);
      const coreFactor = Math.exp(-(distToCore * distToCore) / (420 * 420));
      const waterfrontBonus = sampleWaterProximity(cx, cz) * 0.16;
      const areaBonus = ((finalW * finalD) / 16) * 0.25;
      const randH = hash2D(Math.round(cx * 2), Math.round(cz * 2), baseSeed ^ 0x51f15e);

      const heightT = Math.max(
        0,
        Math.min(1, coreFactor * 0.55 + waterfrontBonus + areaBonus + randH * 0.42 - 0.14),
      );
      // Skew supertalls slightly upward so iconic hero towers punctuate the skyline
      const shapedT =
        zType === 'office' || zType === 'com-high' ? Math.pow(heightT, 1.25) : heightT;

      const heightMeters =
        spec.minHeightMeters + shapedT * (spec.maxHeightMeters - spec.minHeightMeters);
      const level = Math.max(1, Math.min(5, Math.ceil(shapedT * 5))) as 1 | 2 | 3 | 4 | 5;

      lots.push({
        id: `${frontCell.segmentId}:${frontCell.side}:${col}:${finalW}x${finalD}`,
        zoneType: zType,
        segmentId: frontCell.segmentId,
        side: frontCell.side,
        x: cx,
        y: Math.max(cy, (minCornerY + maxCornerY) * 0.5),
        z: cz,
        widthMeters: finalW * CELL_SIZE_METERS,
        depthMeters: finalD * CELL_SIZE_METERS,
        widthCells: finalW,
        depthCells: finalD,
        yaw: frontCell.yaw,
        outX: frontCell.outX,
        outZ: frontCell.outZ,
        tanX: frontCell.tanX,
        tanZ: frontCell.tanZ,
        level,
        heightMeters,
        seed: cellSeed,
      });
    }
  }

  return lots;
}
