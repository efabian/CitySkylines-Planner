import { CELL_SIZE_METERS, MAP_HALF_SIZE_METERS } from '../core/constants';
import type { Vec2 } from './bezier';
import type { RoadGraph } from './roadGraph';

export type SnapKind = 'none' | 'node' | 'segment' | 'angle' | 'grid';

export interface GuideLine2D {
  from: Vec2;
  to: Vec2;
}

export interface SnapResult {
  point: Vec2;
  kind: SnapKind;
  snappedNodeId?: number;
  snappedSegmentId?: number;
  snappedSegmentT?: number;
  snappedCells?: number;
  guideLines: GuideLine2D[];
}

export interface SnapOptions {
  enableSnapping: boolean;
  snapToGridLength: boolean;
  anchorPoint?: Vec2;
  anchorNodeId?: number;
  /** Optional reference tangent direction (e.g. from previous curve segment) */
  referenceTangent?: Vec2;
}

const NODE_SNAP_RADIUS = 16;
const SEGMENT_SNAP_RADIUS = 11;
const ANGLE_SNAP_TOLERANCE_RAD = (6.0 * Math.PI) / 180;
const ANGLE_STEP_RAD = Math.PI / 4; // 45-degree increments (90° & 45° guides)

function clampToMap(pt: Vec2): Vec2 {
  const limit = MAP_HALF_SIZE_METERS - 24;
  return {
    x: Math.max(-limit, Math.min(limit, pt.x)),
    z: Math.max(-limit, Math.min(limit, pt.z)),
  };
}

/**
 * Priority-ordered Cities: Skylines road snapping resolver:
 * 1. Existing RoadNode (<= 16m)
 * 2. Existing RoadSegment interior (<= 11m -> triggers De Casteljau auto-split)
 * 3. Angular guidelines (90° / 45° / 180° from connected road tangent or cardinal axes) + 8m cell length snap
 * 4. Optional 8m world grid snap
 */
export function resolveRoadSnap(
  rawPoint: Vec2,
  graph: RoadGraph,
  options: SnapOptions,
): SnapResult {
  const clampedRaw = clampToMap(rawPoint);
  if (!options.enableSnapping) {
    return { point: clampedRaw, kind: 'none', guideLines: [] };
  }

  // 1. Existing node snap (highest priority)
  const nodeHit = graph.findClosestNode(clampedRaw, NODE_SNAP_RADIUS);
  if (nodeHit && nodeHit.node.id !== options.anchorNodeId) {
    return {
      point: { x: nodeHit.node.x, z: nodeHit.node.z },
      kind: 'node',
      snappedNodeId: nodeHit.node.id,
      guideLines: [],
    };
  }

  // 2. Existing segment interior snap (for auto-splitting T-junctions and intersections)
  const segHit = graph.findClosestSegment(clampedRaw, SEGMENT_SNAP_RADIUS);
  if (segHit && segHit.t >= 0.06 && segHit.t <= 0.94) {
    return {
      point: { ...segHit.point },
      kind: 'segment',
      snappedSegmentId: segHit.segment.id,
      snappedSegmentT: segHit.t,
      guideLines: [],
    };
  }

  // 3. Angular & zoning-cell length guidelines relative to start anchor
  if (options.anchorPoint) {
    const dx = clampedRaw.x - options.anchorPoint.x;
    const dz = clampedRaw.z - options.anchorPoint.z;
    const rawDist = Math.hypot(dx, dz);

    if (rawDist > 6) {
      // Determine base orientation angle from connected road tangent (or world X/Z cardinal axes)
      let baseAngle = 0;
      if (options.referenceTangent) {
        baseAngle = Math.atan2(options.referenceTangent.z, options.referenceTangent.x);
      } else if (options.anchorNodeId !== undefined) {
        const anchorNode = graph.getNode(options.anchorNodeId);
        const firstSegId = anchorNode?.segmentIds[0];
        if (anchorNode && firstSegId !== undefined) {
          const tan = graph.getOutgoingTangent(anchorNode.id, firstSegId);
          baseAngle = Math.atan2(tan.z, tan.x);
        }
      }

      const rawAngle = Math.atan2(dz, dx);
      const relAngle = rawAngle - baseAngle;
      const snappedSteps = Math.round(relAngle / ANGLE_STEP_RAD);
      const snappedRel = snappedSteps * ANGLE_STEP_RAD;
      let diff = relAngle - snappedRel;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;

      if (Math.abs(diff) <= ANGLE_SNAP_TOLERANCE_RAD) {
        const finalAngle = baseAngle + snappedRel;
        const dirX = Math.cos(finalAngle);
        const dirZ = Math.sin(finalAngle);

        const snappedDist = options.snapToGridLength
          ? Math.max(CELL_SIZE_METERS * 2, Math.round(rawDist / CELL_SIZE_METERS) * CELL_SIZE_METERS)
          : rawDist;

        const pt = clampToMap({
          x: options.anchorPoint.x + dirX * snappedDist,
          z: options.anchorPoint.z + dirZ * snappedDist,
        });

        const guideExtend = Math.max(snappedDist + 48, 160);
        return {
          point: pt,
          kind: 'angle',
          snappedCells: Math.round(snappedDist / CELL_SIZE_METERS),
          guideLines: [
            {
              from: {
                x: options.anchorPoint.x - dirX * 32,
                z: options.anchorPoint.z - dirZ * 32,
              },
              to: {
                x: options.anchorPoint.x + dirX * guideExtend,
                z: options.anchorPoint.z + dirZ * guideExtend,
              },
            },
          ],
        };
      }
    }
  } else if (options.snapToGridLength) {
    // Subtle 8m cell grid snap when dropping a free initial start node
    const gx = Math.round(clampedRaw.x / CELL_SIZE_METERS) * CELL_SIZE_METERS;
    const gz = Math.round(clampedRaw.z / CELL_SIZE_METERS) * CELL_SIZE_METERS;
    if (Math.hypot(gx - clampedRaw.x, gz - clampedRaw.z) <= 2.8) {
      return {
        point: clampToMap({ x: gx, z: gz }),
        kind: 'grid',
        guideLines: [],
      };
    }
  }

  return {
    point: clampedRaw,
    kind: 'none',
    guideLines: [],
  };
}
