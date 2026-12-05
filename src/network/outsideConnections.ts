import { MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../core/constants';
import type { Heightfield } from '../map/heightfield';
import type { MapPresetId } from '../map/types';
import { evalBezier2D, makeStraightBezier, type CubicBezier2D, type Vec2 } from './bezier';
import type { RoadGraph } from './roadGraph';
import type { RoadElevationMode } from './roadTypes';

function sampleWaterDepth(
  waterData: Float32Array,
  waterRes: number,
  worldX: number,
  worldZ: number,
): number {
  const u = (worldX + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
  const v = (worldZ + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
  if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
  const gx = Math.min(waterRes - 1, Math.max(0, Math.round(u * (waterRes - 1))));
  const gz = Math.min(waterRes - 1, Math.max(0, Math.round(v * (waterRes - 1))));
  return waterData[(gz * waterRes + gx) * 4 + 1] ?? 0;
}

/**
 * Generates a terrain-adaptive regional highway corridor crossing the map from border to border
 * (with automatic bridges across rivers/channels) plus a starter avenue spur into the center tile.
 */
export function generateOutsideConnections(
  graph: RoadGraph,
  heightfield: Heightfield,
  waterData: Float32Array,
  waterRes: number,
  seaLevel: number,
  preset: MapPresetId,
): void {
  graph.clear();

  const edge = MAP_HALF_SIZE_METERS - 28;
  let waypoints: Vec2[];
  let spurEnd: Vec2;
  let spurAnchorIdx: number;

  if (preset === 'alpine-valley') {
    // Runs North -> South gracefully down the glacial valley corridor
    waypoints = [
      { x: -160, z: -edge },
      { x: -120, z: -1550 },
      { x: 140, z: -650 },
      { x: 240, z: 220 },
      { x: 120, z: 1200 },
      { x: 260, z: edge },
    ];
    spurAnchorIdx = 3;
    spurEnd = { x: -40, z: 240 };
  } else if (preset === 'archipelago') {
    // Sweeps West -> East hopping across central islands via scenic sea bridges
    waypoints = [
      { x: -edge, z: -120 },
      { x: -1450, z: 160 },
      { x: -420, z: 80 },
      { x: 380, z: -80 },
      { x: 1380, z: -260 },
      { x: edge, z: -180 },
    ];
    spurAnchorIdx = 2;
    spurEnd = { x: -120, z: 220 };
  } else if (preset === 'twin-rivers') {
    // Sweeps across the lower plateau crossing both river tributaries
    waypoints = [
      { x: -edge, z: -140 },
      { x: -1480, z: 60 },
      { x: -460, z: 160 },
      { x: 420, z: 140 },
      { x: 1480, z: 20 },
      { x: edge, z: -160 },
    ];
    spurAnchorIdx = 2;
    spurEnd = { x: -180, z: -120 };
  } else {
    // coastal-bay: iconic East-West regional highway skirting the northern bay plain & bridging the river
    waypoints = [
      { x: -edge, z: -260 },
      { x: -1460, z: -180 },
      { x: -480, z: -220 },
      { x: 380, z: -180 },
      { x: 1420, z: -80 },
      { x: edge, z: 140 },
    ];
    spurAnchorIdx = 2;
    spurEnd = { x: -240, z: 110 };
  }

  // Compute smooth highway elevations at each waypoint (elevated safely above water/low terrain)
  const rawYs = waypoints.map((pt) => {
    const g = heightfield.sampleHeight(pt.x, pt.z);
    const wDepth = sampleWaterDepth(waterData, waterRes, pt.x, pt.z);
    if (wDepth > 0.4 || g < seaLevel + 3) {
      return seaLevel + 12;
    }
    return Math.min(g, seaLevel + 72);
  });

  // Smooth waypoint vertical profile so highway grades stay realistic
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 1; i < rawYs.length - 1; i++) {
      rawYs[i] = Math.max(
        rawYs[i]!,
        rawYs[i - 1]! * 0.25 + rawYs[i]! * 0.5 + rawYs[i + 1]! * 0.25,
      );
    }
  }

  // Create highway nodes
  const nodeIds: number[] = [];
  for (let i = 0; i < waypoints.length; i++) {
    const pt = waypoints[i]!;
    const y = rawYs[i]!;
    const groundY = heightfield.sampleHeight(pt.x, pt.z);
    const mode: RoadElevationMode = y - groundY > 4.2 ? 'bridge' : 'ground';
    const isBorder = i === 0 || i === waypoints.length - 1;
    const node = graph.addNode(pt.x, y, pt.z, Math.max(0, y - groundY), mode, isBorder);
    nodeIds.push(node.id);
  }

  // Connect highway segments with Catmull-Rom-derived smooth cubic Bezier handles
  for (let i = 0; i < waypoints.length - 1; i++) {
    const pPrev = waypoints[Math.max(0, i - 1)]!;
    const p0 = waypoints[i]!;
    const p3 = waypoints[i + 1]!;
    const pNext = waypoints[Math.min(waypoints.length - 1, i + 2)]!;

    const c1: Vec2 = {
      x: p0.x + (p3.x - pPrev.x) / 6,
      z: p0.z + (p3.z - pPrev.z) / 6,
    };
    const c2: Vec2 = {
      x: p3.x - (pNext.x - p0.x) / 6,
      z: p3.z - (pNext.z - p0.z) / 6,
    };

    const bezier: CubicBezier2D = { p0, c1, c2, p3 };

    // Auto-bridge whenever segment spans water or elevated chasm
    let needsBridge = rawYs[i]! - heightfield.sampleHeight(p0.x, p0.z) > 4.2 ||
      rawYs[i + 1]! - heightfield.sampleHeight(p3.x, p3.z) > 4.2;

    if (!needsBridge) {
      for (let s = 1; s < 12; s++) {
        const pt = evalBezier2D(bezier, s / 12);
        if (sampleWaterDepth(waterData, waterRes, pt.x, pt.z) > 0.5) {
          needsBridge = true;
          break;
        }
      }
    }

    graph.addSegment(
      nodeIds[i]!,
      nodeIds[i + 1]!,
      c1,
      c2,
      'highway-3',
      needsBridge ? 'bridge' : 'ground',
    );
  }

  // Add a clean starter 4-Lane Avenue connection branching from the highway into the starting tile
  const anchorNode = graph.getNode(nodeIds[spurAnchorIdx]!);
  if (anchorNode) {
    const spurGround = heightfield.sampleHeight(spurEnd.x, spurEnd.z);
    const spurWater = sampleWaterDepth(waterData, waterRes, spurEnd.x, spurEnd.z);
    if (spurWater < 0.4 && spurGround > seaLevel + 1.5 && spurGround < seaLevel + 85) {
      const spurNode = graph.addNode(spurEnd.x, spurGround, spurEnd.z, 0, 'ground');
      const rampBezier = makeStraightBezier(
        { x: anchorNode.x, z: anchorNode.z },
        { x: spurNode.x, z: spurNode.z },
      );
      const isBridgeSpur = anchorNode.mode === 'bridge';
      graph.addSegment(
        anchorNode.id,
        spurNode.id,
        rampBezier.c1,
        rampBezier.c2,
        'avenue-4',
        isBridgeSpur ? 'bridge' : 'ground',
      );
    }
  }
}
