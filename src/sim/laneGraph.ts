import type { Heightfield } from '../map/heightfield';
import { sampleBezierUniform } from '../network/bezier';
import type { RoadGraph } from '../network/roadGraph';
import { computeSegmentDeckY } from '../network/roadMeshBuilder';
import { ROAD_TYPES } from '../network/roadTypes';

/**
 * Packed 6-float stride per waypoint along a directed lane:
 * [x, y, z, yawRad, pitchRad, cumulativeS]
 */
export const LANE_POINT_STRIDE = 6;

export interface DirectedLane {
  id: number;
  segmentId: number;
  fromNodeId: number;
  toNodeId: number;
  laneIndex: number;
  isRail: boolean;
  isOutsideEntry: boolean;
  speedLimitMps: number;
  length: number;
  /** Packed waypoints: [x, y, z, yaw, pitch, s] */
  waypoints: Float32Array;
  waypointCount: number;
  /** Outgoing lane IDs reachable from toNodeId (non-U-turn preferred) */
  nextLaneIds: number[];
  /** Fallback U-turn lane ID if dead-end */
  uTurnLaneId: number | null;
  /** Signal group 0 or 1 at toNodeId (or -1 if unsignalized) */
  signalGroup: -1 | 0 | 1;
}

export interface TrafficSignalNode {
  nodeId: number;
  x: number;
  y: number;
  z: number;
  phaseOffsetSec: number;
}

export interface LaneSamplePose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

/**
 * Evaluates an interpolated 3D vehicle pose along a DirectedLane at arc distance sMeters.
 */
export function sampleLanePose(
  lane: DirectedLane,
  sMeters: number,
  out: LaneSamplePose,
): void {
  const count = lane.waypointCount;
  const wp = lane.waypoints;
  if (count <= 0) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    out.yaw = 0;
    out.pitch = 0;
    return;
  }

  const clampedS = Math.max(0, Math.min(lane.length, sMeters));
  if (count === 1 || clampedS <= 0) {
    out.x = wp[0]!;
    out.y = wp[1]!;
    out.z = wp[2]!;
    out.yaw = wp[3]!;
    out.pitch = wp[4]!;
    return;
  }

  // Binary search cumulativeS (index 5 in each 6-float stride)
  let lo = 0;
  let hi = count - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (wp[mid * LANE_POINT_STRIDE + 5]! <= clampedS) lo = mid;
    else hi = mid;
  }

  const aOff = lo * LANE_POINT_STRIDE;
  const bOff = hi * LANE_POINT_STRIDE;
  const sA = wp[aOff + 5]!;
  const sB = wp[bOff + 5]!;
  const frac = sB > sA + 1e-5 ? (clampedS - sA) / (sB - sA) : 0;

  out.x = wp[aOff]! + (wp[bOff]! - wp[aOff]!) * frac;
  out.y = wp[aOff + 1]! + (wp[bOff + 1]! - wp[aOff + 1]!) * frac;
  out.z = wp[aOff + 2]! + (wp[bOff + 2]! - wp[aOff + 2]!) * frac;

  // Shortest-angle yaw interpolation
  const yawA = wp[aOff + 3]!;
  let dYaw = wp[bOff + 3]! - yawA;
  while (dYaw > Math.PI) dYaw -= Math.PI * 2;
  while (dYaw < -Math.PI) dYaw += Math.PI * 2;
  out.yaw = yawA + dYaw * frac;
  out.pitch = wp[aOff + 4]! + (wp[bOff + 4]! - wp[aOff + 4]!) * frac;
}

/**
 * Directed lane network compiled from RoadGraph with 3D terrain/bridge elevation profiles,
 * 2-phase orthogonal traffic signals at 3+ way junctions, and A* shortest-time routing.
 */
export class LaneGraph {
  public readonly lanes: DirectedLane[] = [];
  public readonly lanesById = new Map<number, DirectedLane>();
  public readonly lanesFromNode = new Map<number, DirectedLane[]>();
  public readonly signals = new Map<number, TrafficSignalNode>();
  public readonly roadLaneIds: number[] = [];
  public readonly railLaneIds: number[] = [];
  public totalRoadLaneMeters = 0;

  public clear(): void {
    this.lanes.length = 0;
    this.lanesById.clear();
    this.lanesFromNode.clear();
    this.signals.clear();
    this.roadLaneIds.length = 0;
    this.railLaneIds.length = 0;
    this.totalRoadLaneMeters = 0;
  }

  public rebuildFromRoadGraph(
    graph: RoadGraph,
    heightfield: Heightfield,
    seaLevel: number,
  ): void {
    this.clear();

    let nextLaneId = 1;

    // 1. Identify signalized 3+ way road junctions
    for (const node of graph.getAllNodes()) {
      let roadArmCount = 0;
      for (const segId of node.segmentIds) {
        const seg = graph.getSegment(segId);
        if (seg && seg.roadTypeId !== 'rail-2') roadArmCount += 1;
      }
      if (roadArmCount >= 3 && node.mode !== 'tunnel') {
        const groundY = heightfield.sampleHeight(node.x, node.z);
        const y = node.mode === 'bridge' ? Math.max(node.y, seaLevel + 9.5) : Math.max(node.y, groundY);
        this.signals.set(node.id, {
          nodeId: node.id,
          x: node.x,
          y,
          z: node.z,
          phaseOffsetSec: ((node.id * 5.37) % 18),
        });
      }
    }

    // 2. Compile directed lanes for every road & rail segment
    for (const seg of graph.getAllSegments()) {
      const startNode = graph.getNode(seg.startNodeId);
      const endNode = graph.getNode(seg.endNodeId);
      if (!startNode || !endNode) continue;

      const spec = ROAD_TYPES[seg.roadTypeId];
      const bezier = graph.getSegmentBezier(seg);
      const samples = sampleBezierUniform(bezier, 6.0);
      if (samples.length < 2) continue;

      const deckYs = samples.map((s) =>
        computeSegmentDeckY(seg, startNode, endNode, s, heightfield, seaLevel),
      );
      const isRail = seg.roadTypeId === 'rail-2';
      const speedLimitMps = (spec.speedLimitKmh * 1000) / 3600;

      // Compute right-hand lateral offsets per direction
      const buildDirection = (forward: boolean, offsets: number[]) => {
        const fromId = forward ? startNode.id : endNode.id;
        const toId = forward ? endNode.id : startNode.id;
        const fromNode = forward ? startNode : endNode;

        for (let laneIdx = 0; laneIdx < offsets.length; laneIdx++) {
          const latOffset = offsets[laneIdx]!;
          const count = samples.length;
          const waypoints = new Float32Array(count * LANE_POINT_STRIDE);

          let cumS = 0;
          let prevX = 0;
          let prevY = 0;
          let prevZ = 0;

          for (let i = 0; i < count; i++) {
            const si = forward ? i : count - 1 - i;
            const s = samples[si]!;
            const y = deckYs[si]!;
            const wx = s.x + s.rx * latOffset;
            const wz = s.z + s.rz * latOffset;

            if (i > 0) {
              cumS += Math.hypot(wx - prevX, y - prevY, wz - prevZ);
            }

            const off = i * LANE_POINT_STRIDE;
            waypoints[off] = wx;
            waypoints[off + 1] = y;
            waypoints[off + 2] = wz;
            waypoints[off + 5] = cumS;

            prevX = wx;
            prevY = y;
            prevZ = wz;
          }

          // Compute smooth yaw & pitch from actual offset 3D positions
          for (let i = 0; i < count; i++) {
            const i0 = Math.max(0, i - 1);
            const i1 = Math.min(count - 1, i + 1);
            const o0 = i0 * LANE_POINT_STRIDE;
            const o1 = i1 * LANE_POINT_STRIDE;
            const dx = waypoints[o1]! - waypoints[o0]!;
            const dy = waypoints[o1 + 1]! - waypoints[o0 + 1]!;
            const dz = waypoints[o1 + 2]! - waypoints[o0 + 2]!;
            const horiz = Math.hypot(dx, dz) || 1;
            const off = i * LANE_POINT_STRIDE;
            waypoints[off + 3] = Math.atan2(dx, dz); // +Z = yaw 0, +X = +PI/2
            waypoints[off + 4] = Math.atan2(dy, horiz);
          }

          // Assign orthogonal traffic signal group (0 = mostly N/S, 1 = mostly E/W)
          let signalGroup: -1 | 0 | 1 = -1;
          if (!isRail && this.signals.has(toId)) {
            const lastOff = (count - 1) * LANE_POINT_STRIDE;
            const endYaw = waypoints[lastOff + 3]!;
            const dirX = Math.abs(Math.sin(endYaw));
            const dirZ = Math.abs(Math.cos(endYaw));
            signalGroup = dirZ >= dirX ? 0 : 1;
          }

          const lane: DirectedLane = {
            id: nextLaneId++,
            segmentId: seg.id,
            fromNodeId: fromId,
            toNodeId: toId,
            laneIndex: laneIdx,
            isRail,
            isOutsideEntry: Boolean(fromNode.isOutsideConnection),
            speedLimitMps,
            length: cumS,
            waypoints,
            waypointCount: count,
            nextLaneIds: [],
            uTurnLaneId: null,
            signalGroup,
          };

          this.lanes.push(lane);
          this.lanesById.set(lane.id, lane);
          if (isRail) {
            this.railLaneIds.push(lane.id);
          } else {
            this.roadLaneIds.push(lane.id);
            this.totalRoadLaneMeters += cumS;
          }

          let outList = this.lanesFromNode.get(fromId);
          if (!outList) {
            outList = [];
            this.lanesFromNode.set(fromId, outList);
          }
          outList.push(lane);
        }
      };

      if (isRail) {
        buildDirection(true, [2.1]);
        buildDirection(false, [-2.1]);
      } else if (spec.oneWay) {
        const offsets: number[] = [];
        const usable = spec.asphaltWidth * 0.78;
        for (let l = 0; l < spec.lanes; l++) {
          const frac = spec.lanes === 1 ? 0 : l / (spec.lanes - 1) - 0.5;
          offsets.push(frac * usable);
        }
        buildDirection(true, offsets);
      } else {
        const lanesPerDir = Math.max(1, Math.floor(spec.lanes / 2));
        const innerStart = spec.medianWidth * 0.5 + 1.85;
        const lanePitch = 3.1;
        const fwdOffsets: number[] = [];
        const revOffsets: number[] = [];
        for (let l = 0; l < lanesPerDir; l++) {
          const off = innerStart + l * lanePitch;
          fwdOffsets.push(off);
          revOffsets.push(-off);
        }
        buildDirection(true, fwdOffsets);
        buildDirection(false, revOffsets);
      }
    }

    // 3. Wire lane-to-lane connectivity across nodes (filtering U-turns into fallback)
    for (const lane of this.lanes) {
      const candidates = this.lanesFromNode.get(lane.toNodeId);
      if (!candidates) continue;

      for (const next of candidates) {
        if (next.isRail !== lane.isRail) continue;
        if (next.segmentId === lane.segmentId && next.toNodeId === lane.fromNodeId) {
          lane.uTurnLaneId = next.id;
        } else {
          lane.nextLaneIds.push(next.id);
        }
      }
    }
  }

  /**
   * Finds a fast travel-time-optimal A* route of DirectedLane IDs from startLaneId to goalNodeId.
   */
  public findPath(
    startLaneId: number,
    goalNodeId: number,
    maxExpansions = 220,
  ): number[] | null {
    const startLane = this.lanesById.get(startLaneId);
    if (!startLane) return null;
    if (startLane.toNodeId === goalNodeId) return [startLaneId];

    // Approximate goal XZ from any lane departing/arriving at goalNodeId
    const goalCandidates = this.lanesFromNode.get(goalNodeId);
    const goalLaneRef = goalCandidates?.[0];
    const goalX = goalLaneRef ? goalLaneRef.waypoints[0]! : 0;
    const goalZ = goalLaneRef ? goalLaneRef.waypoints[2]! : 0;
    const hasGoalPos = Boolean(goalLaneRef);

    const gScore = new Map<number, number>();
    const fScore = new Map<number, number>();
    const cameFrom = new Map<number, number>();
    const openSet: number[] = [startLaneId];
    const closedSet = new Set<number>();

    const startCost = startLane.length / Math.max(4, startLane.speedLimitMps);
    gScore.set(startLaneId, startCost);
    fScore.set(startLaneId, startCost);

    let expansions = 0;

    while (openSet.length > 0 && expansions < maxExpansions) {
      expansions += 1;

      // Pop lowest fScore entry
      let bestIdx = 0;
      let bestF = fScore.get(openSet[0]!) ?? Infinity;
      for (let i = 1; i < openSet.length; i++) {
        const f = fScore.get(openSet[i]!) ?? Infinity;
        if (f < bestF) {
          bestF = f;
          bestIdx = i;
        }
      }
      const currentId = openSet.splice(bestIdx, 1)[0]!;
      const current = this.lanesById.get(currentId);
      if (!current) continue;

      if (current.toNodeId === goalNodeId) {
        const path: number[] = [];
        let cur: number | undefined = currentId;
        while (cur !== undefined) {
          path.push(cur);
          cur = cameFrom.get(cur);
        }
        path.reverse();
        return path;
      }

      closedSet.add(currentId);
      const curG = gScore.get(currentId) ?? Infinity;

      const neighbors =
        current.nextLaneIds.length > 0
          ? current.nextLaneIds
          : current.uTurnLaneId !== null
            ? [current.uTurnLaneId]
            : [];

      for (let i = 0; i < neighbors.length; i++) {
        const nId = neighbors[i]!;
        if (closedSet.has(nId)) continue;
        const nLane = this.lanesById.get(nId);
        if (!nLane) continue;

        const edgeCost = nLane.length / Math.max(4, nLane.speedLimitMps);
        const tentativeG = curG + edgeCost;
        if (tentativeG < (gScore.get(nId) ?? Infinity)) {
          cameFrom.set(nId, currentId);
          gScore.set(nId, tentativeG);
          let h = 0;
          if (hasGoalPos && nLane.waypointCount > 0) {
            const endOff = (nLane.waypointCount - 1) * LANE_POINT_STRIDE;
            h =
              Math.hypot(nLane.waypoints[endOff]! - goalX, nLane.waypoints[endOff + 2]! - goalZ) /
              30;
          }
          fScore.set(nId, tentativeG + h);
          if (!openSet.includes(nId)) {
            openSet.push(nId);
          }
        }
      }
    }

    return null;
  }
}
