import { CELL_SIZE_METERS, MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../core/constants';
import type { Heightfield } from '../map/heightfield';
import { closestPointOnBezier2D, sampleBezierUniform } from '../network/bezier';
import type { RoadGraph } from '../network/roadGraph';
import { ROAD_TYPES } from '../network/roadTypes';
import type { ZoneTypeId } from './zoneTypes';

export const ZONE_BLOCK_DEPTH = 4; // 4 cells deep = 32m (exact Cities: Skylines depth)

export interface ZoneCell {
  id: string;
  segmentId: number;
  side: -1 | 1;
  col: number;
  row: number; // 0 = road frontage, 3 = back lot
  x: number;
  y: number;
  z: number;
  /** Outward perpendicular unit vector pointing away from road into the lot */
  outX: number;
  outZ: number;
  /** Road forward tangent unit vector */
  tanX: number;
  tanZ: number;
  yaw: number;
  zoneType: ZoneTypeId;
}

export interface SerializedZoneAssignments {
  /** Compact array of [x, z, zoneType] entries so painted zones survive road edits & .csmap reloads */
  entries: Array<[number, number, ZoneTypeId]>;
}

const HASH_CELL_SIZE = 12;

function spatialKey(cx: number, cz: number): number {
  return ((cz + 4096) << 14) | (cx + 4096);
}

/**
 * Projects Cities: Skylines-accurate 4-deep 8m×8m roadside zoning grids along every
 * zonable ground road segment, resolving overlaps deterministically and preserving
 * painted zone assignments across road updates and .csmap save/load.
 */
export class ZoneGrid {
  private readonly cells = new Map<string, ZoneCell>();
  private readonly spatialBuckets = new Map<number, ZoneCell[]>();

  public clear(): void {
    this.cells.clear();
    this.spatialBuckets.clear();
  }

  public getCell(id: string): ZoneCell | undefined {
    return this.cells.get(id);
  }

  public getAllCells(): ZoneCell[] {
    return Array.from(this.cells.values());
  }

  public getCellCount(): number {
    return this.cells.size;
  }

  public getZonedCellCount(): number {
    let count = 0;
    for (const c of this.cells.values()) {
      if (c.zoneType !== 'none') count += 1;
    }
    return count;
  }

  /**
   * Rebuilds all roadside 8m×8m zone cells from the RoadGraph while preserving existing
   * painted zone assignments (or applying restored assignments from .csmap).
   */
  public rebuildFromRoadGraph(
    graph: RoadGraph,
    heightfield: Heightfield,
    waterData: Float32Array,
    waterRes: number,
    seaLevel: number,
    restoredAssignments?: SerializedZoneAssignments | null,
  ): void {
    // Capture prior painted assignments by spatial position so road edits don't wipe zones
    const priorAssignments =
      restoredAssignments ?? this.serializeAssignments();

    const priorBuckets = new Map<number, Array<[number, number, ZoneTypeId]>>();
    for (const entry of priorAssignments.entries) {
      const bx = Math.floor(entry[0] / HASH_CELL_SIZE);
      const bz = Math.floor(entry[1] / HASH_CELL_SIZE);
      const key = spatialKey(bx, bz);
      let list = priorBuckets.get(key);
      if (!list) {
        list = [];
        priorBuckets.set(key, list);
      }
      list.push(entry);
    }

    const findPriorZone = (x: number, z: number): ZoneTypeId => {
      const bx = Math.floor(x / HASH_CELL_SIZE);
      const bz = Math.floor(z / HASH_CELL_SIZE);
      let bestZone: ZoneTypeId = 'none';
      let bestDistSq = 4.8 * 4.8;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const list = priorBuckets.get(spatialKey(bx + dx, bz + dz));
          if (!list) continue;
          for (const e of list) {
            const dSq = (e[0] - x) * (e[0] - x) + (e[1] - z) * (e[1] - z);
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              bestZone = e[2];
            }
          }
        }
      }
      return bestZone;
    };

    this.cells.clear();
    this.spatialBuckets.clear();

    const allSegments = graph.getAllSegments().sort((a, b) => a.id - b.id);
    const segmentBeziers = allSegments.map((seg) => ({
      seg,
      spec: ROAD_TYPES[seg.roadTypeId],
      bezier: graph.getSegmentBezier(seg),
    }));

    const sampleWaterDepth = (wx: number, wz: number): number => {
      const u = (wx + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
      const v = (wz + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
      if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
      const gx = Math.min(waterRes - 1, Math.max(0, Math.round(u * (waterRes - 1))));
      const gz = Math.min(waterRes - 1, Math.max(0, Math.round(v * (waterRes - 1))));
      return waterData[(gz * waterRes + gx) * 4 + 1] ?? 0;
    };

    const overlapsExistingCell = (x: number, z: number): boolean => {
      const bx = Math.floor(x / HASH_CELL_SIZE);
      const bz = Math.floor(z / HASH_CELL_SIZE);
      const minDistSq = 6.7 * 6.7;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const bucket = this.spatialBuckets.get(spatialKey(bx + dx, bz + dz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const c = bucket[i]!;
            const dSq = (c.x - x) * (c.x - x) + (c.z - z) * (c.z - z);
            if (dSq < minDistSq) return true;
          }
        }
      }
      return false;
    };

    const overlapsAnyRoad = (x: number, z: number, ownSegId: number): boolean => {
      for (let i = 0; i < segmentBeziers.length; i++) {
        const item = segmentBeziers[i]!;
        if (item.seg.id === ownSegId) continue;
        if (item.seg.mode === 'tunnel') continue;
        const hit = closestPointOnBezier2D(item.bezier, { x, z });
        if (hit.distance < item.spec.totalWidth * 0.5 + CELL_SIZE_METERS * 0.44) {
          return true;
        }
      }
      return false;
    };

    for (const item of segmentBeziers) {
      const { seg, spec, bezier } = item;
      if (!spec.zonable || seg.mode !== 'ground') continue;

      // Trim slightly at intersections so zone grids sit cleanly behind junction aprons
      const startNode = graph.getNode(seg.startNodeId);
      const endNode = graph.getNode(seg.endNodeId);
      const startTrim = startNode && startNode.segmentIds.length >= 3 ? spec.totalWidth * 0.62 : 2;
      const endTrim = endNode && endNode.segmentIds.length >= 3 ? spec.totalWidth * 0.62 : 2;

      const usableLen = seg.length - startTrim - endTrim;
      if (usableLen < CELL_SIZE_METERS) continue;

      const samples = sampleBezierUniform(bezier, CELL_SIZE_METERS, startTrim, endTrim);
      if (samples.length < 2) continue;

      // Place one column centered in each 8m interval along the segment
      const colCount = Math.max(1, Math.floor(usableLen / CELL_SIZE_METERS));
      const baseHalfW = spec.totalWidth * 0.5;

      for (const side of [-1, 1] as const) {
        for (let col = 0; col < colCount; col++) {
          const sampleIdx = Math.min(
            samples.length - 1,
            Math.round(((col + 0.5) / colCount) * (samples.length - 1)),
          );
          const s = samples[sampleIdx]!;
          const outX = s.rx * side;
          const outZ = s.rz * side;
          const yaw = Math.atan2(s.tx, s.tz);

          for (let row = 0; row < ZONE_BLOCK_DEPTH; row++) {
            const distFromCenter = baseHalfW + (row + 0.5) * CELL_SIZE_METERS;
            const cx = s.x + outX * distFromCenter;
            const cz = s.z + outZ * distFromCenter;

            if (
              Math.abs(cx) >= MAP_HALF_SIZE_METERS - 24 ||
              Math.abs(cz) >= MAP_HALF_SIZE_METERS - 24
            ) {
              break;
            }

            const cy = heightfield.sampleHeight(cx, cz);
            if (cy < seaLevel + 0.8 || sampleWaterDepth(cx, cz) > 0.22) {
              break; // Don't extend deeper behind shoreline
            }
            if (heightfield.sampleSlopeDeg(cx, cz) > 25) {
              break;
            }
            if (overlapsAnyRoad(cx, cz, seg.id) || overlapsExistingCell(cx, cz)) {
              // If front row blocked, skip deeper cells behind it
              if (row === 0) break;
              continue;
            }

            const id = `${seg.id}:${side}:${col}:${row}`;
            const cell: ZoneCell = {
              id,
              segmentId: seg.id,
              side,
              col,
              row,
              x: cx,
              y: cy,
              z: cz,
              outX,
              outZ,
              tanX: s.tx,
              tanZ: s.tz,
              yaw,
              zoneType: findPriorZone(cx, cz),
            };
            this.cells.set(id, cell);
            const bKey = spatialKey(
              Math.floor(cx / HASH_CELL_SIZE),
              Math.floor(cz / HASH_CELL_SIZE),
            );
            let bucket = this.spatialBuckets.get(bKey);
            if (!bucket) {
              bucket = [];
              this.spatialBuckets.set(bKey, bucket);
            }
            bucket.push(cell);
          }
        }
      }
    }
  }

  /**
   * Paints or clears all zone cells inside a world brush circle.
   * Returns a compact list of modified cells with their before/after zone types (for Undo/Redo).
   */
  public paintInCircle(
    worldX: number,
    worldZ: number,
    radiusMeters: number,
    nextZone: ZoneTypeId,
  ): Array<{ id: string; prev: ZoneTypeId; next: ZoneTypeId }> {
    const rSq = radiusMeters * radiusMeters;
    const minBx = Math.floor((worldX - radiusMeters) / HASH_CELL_SIZE);
    const maxBx = Math.floor((worldX + radiusMeters) / HASH_CELL_SIZE);
    const minBz = Math.floor((worldZ - radiusMeters) / HASH_CELL_SIZE);
    const maxBz = Math.floor((worldZ + radiusMeters) / HASH_CELL_SIZE);

    const changes: Array<{ id: string; prev: ZoneTypeId; next: ZoneTypeId }> = [];

    for (let bz = minBz; bz <= maxBz; bz++) {
      for (let bx = minBx; bx <= maxBx; bx++) {
        const bucket = this.spatialBuckets.get(spatialKey(bx, bz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const cell = bucket[i]!;
          const dSq = (cell.x - worldX) * (cell.x - worldX) + (cell.z - worldZ) * (cell.z - worldZ);
          if (dSq <= rSq && cell.zoneType !== nextZone) {
            changes.push({ id: cell.id, prev: cell.zoneType, next: nextZone });
            cell.zoneType = nextZone;
          }
        }
      }
    }

    return changes;
  }

  /**
   * Classic Cities: Skylines "Fill" zoning tool: paints the entire contiguous roadside flank
   * containing the clicked cell.
   */
  public fillBlockAt(
    worldX: number,
    worldZ: number,
    nextZone: ZoneTypeId,
  ): Array<{ id: string; prev: ZoneTypeId; next: ZoneTypeId }> {
    const hit = this.findClosestCell(worldX, worldZ, 12);
    if (!hit) return [];

    const targetSeg = hit.segmentId;
    const targetSide = hit.side;
    const changes: Array<{ id: string; prev: ZoneTypeId; next: ZoneTypeId }> = [];

    for (const cell of this.cells.values()) {
      if (cell.segmentId === targetSeg && cell.side === targetSide && cell.zoneType !== nextZone) {
        changes.push({ id: cell.id, prev: cell.zoneType, next: nextZone });
        cell.zoneType = nextZone;
      }
    }

    return changes;
  }

  public applyChanges(changes: Array<{ id: string; zoneType: ZoneTypeId }>): void {
    for (const ch of changes) {
      const cell = this.cells.get(ch.id);
      if (cell) cell.zoneType = ch.zoneType;
    }
  }

  public findClosestCell(worldX: number, worldZ: number, maxRadius = 10): ZoneCell | null {
    const bx = Math.floor(worldX / HASH_CELL_SIZE);
    const bz = Math.floor(worldZ / HASH_CELL_SIZE);
    let best: ZoneCell | null = null;
    let bestDistSq = maxRadius * maxRadius;

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = this.spatialBuckets.get(spatialKey(bx + dx, bz + dz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const c = bucket[i]!;
          const dSq = (c.x - worldX) * (c.x - worldX) + (c.z - worldZ) * (c.z - worldZ);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            best = c;
          }
        }
      }
    }

    return best;
  }

  public serializeAssignments(): SerializedZoneAssignments {
    const entries: Array<[number, number, ZoneTypeId]> = [];
    for (const c of this.cells.values()) {
      if (c.zoneType !== 'none') {
        entries.push([Math.round(c.x * 10) / 10, Math.round(c.z * 10) / 10, c.zoneType]);
      }
    }
    return { entries };
  }
}
