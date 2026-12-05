import {
  approximateBezierLength,
  closestPointOnBezier2D,
  evalBezier2D,
  evalBezierTangent2D,
  findFirstBezierIntersection2D,
  splitCubicBezier2D,
  type CubicBezier2D,
  type Vec2,
} from './bezier';
import { ROAD_TYPES, type RoadElevationMode, type RoadTypeId } from './roadTypes';

export interface RoadNode {
  id: number;
  x: number;
  y: number;
  z: number;
  elevationOffset: number;
  mode: RoadElevationMode;
  segmentIds: number[];
  isOutsideConnection?: boolean;
}

export interface RoadSegment {
  id: number;
  startNodeId: number;
  endNodeId: number;
  c1x: number;
  c1z: number;
  c2x: number;
  c2z: number;
  roadTypeId: RoadTypeId;
  mode: RoadElevationMode;
  length: number;
}

export interface SerializedRoadGraph {
  nextNodeId: number;
  nextSegmentId: number;
  nodes: RoadNode[];
  segments: RoadSegment[];
}

export interface RoadDraftValidation {
  valid: boolean;
  reason: string | null;
  autoMode: RoadElevationMode;
  length: number;
  maxGradeRatio: number;
  crossesWater: boolean;
}

const MIN_SEGMENT_LENGTH = 16;
const MAX_SEGMENT_LENGTH = 720;
const MIN_JUNCTION_ANGLE_RAD = (22 * Math.PI) / 180;
const MIN_GRADE_SEPARATION_METERS = 6.0;

/**
 * Pure-TypeScript spline road & rail network graph supporting De Casteljau segment splitting,
 * elevation modes (ground/bridge/tunnel), topological validation, and clean JSON serialization.
 */
export class RoadGraph {
  private readonly nodes = new Map<number, RoadNode>();
  private readonly segments = new Map<number, RoadSegment>();
  private nextNodeId = 1;
  private nextSegmentId = 1;

  public clear(): void {
    this.nodes.clear();
    this.segments.clear();
    this.nextNodeId = 1;
    this.nextSegmentId = 1;
  }

  public getNode(id: number): RoadNode | undefined {
    return this.nodes.get(id);
  }

  public getSegment(id: number): RoadSegment | undefined {
    return this.segments.get(id);
  }

  public getAllNodes(): RoadNode[] {
    return Array.from(this.nodes.values());
  }

  public getAllSegments(): RoadSegment[] {
    return Array.from(this.segments.values());
  }

  public getNodeCount(): number {
    return this.nodes.size;
  }

  public getSegmentCount(): number {
    return this.segments.size;
  }

  public getSegmentBezier(segment: RoadSegment): CubicBezier2D {
    const start = this.nodes.get(segment.startNodeId);
    const end = this.nodes.get(segment.endNodeId);
    if (!start || !end) {
      throw new Error(`Segment ${segment.id} references missing node(s)`);
    }
    return {
      p0: { x: start.x, z: start.z },
      c1: { x: segment.c1x, z: segment.c1z },
      c2: { x: segment.c2x, z: segment.c2z },
      p3: { x: end.x, z: end.z },
    };
  }

  /**
   * Returns unit outgoing tangent vector at a node along one of its connected segments.
   */
  public getOutgoingTangent(nodeId: number, segmentId: number): Vec2 {
    const seg = this.segments.get(segmentId);
    if (!seg) return { x: 1, z: 0 };
    const b = this.getSegmentBezier(seg);
    if (seg.startNodeId === nodeId) {
      return evalBezierTangent2D(b, 0.01);
    }
    const t = evalBezierTangent2D(b, 0.99);
    return { x: -t.x, z: -t.z };
  }

  public addNode(
    x: number,
    y: number,
    z: number,
    elevationOffset = 0,
    mode: RoadElevationMode = 'ground',
    isOutsideConnection = false,
  ): RoadNode {
    const node: RoadNode = {
      id: this.nextNodeId++,
      x,
      y,
      z,
      elevationOffset,
      mode,
      segmentIds: [],
      isOutsideConnection,
    };
    this.nodes.set(node.id, node);
    return node;
  }

  public addSegment(
    startNodeId: number,
    endNodeId: number,
    c1: Vec2,
    c2: Vec2,
    roadTypeId: RoadTypeId,
    mode: RoadElevationMode,
  ): RoadSegment {
    const start = this.nodes.get(startNodeId);
    const end = this.nodes.get(endNodeId);
    if (!start || !end) {
      throw new Error(`Cannot add segment: missing node ${startNodeId} or ${endNodeId}`);
    }
    if (startNodeId === endNodeId) {
      throw new Error('Cannot add self-loop road segment');
    }

    const bezier: CubicBezier2D = {
      p0: { x: start.x, z: start.z },
      c1: { ...c1 },
      c2: { ...c2 },
      p3: { x: end.x, z: end.z },
    };
    const length = approximateBezierLength(bezier);

    const segment: RoadSegment = {
      id: this.nextSegmentId++,
      startNodeId,
      endNodeId,
      c1x: c1.x,
      c1z: c1.z,
      c2x: c2.x,
      c2z: c2.z,
      roadTypeId,
      mode,
      length,
    };

    this.segments.set(segment.id, segment);
    start.segmentIds.push(segment.id);
    end.segmentIds.push(segment.id);
    return segment;
  }

  /**
   * Splits an existing segment at parameter t in (0, 1) using exact De Casteljau subdivision,
   * inserting a new junction node and replacing the original segment with two sub-segments.
   */
  public splitSegmentAt(
    segmentId: number,
    t: number,
    nodeY: number,
    elevationOffset = 0,
  ): { node: RoadNode; first: RoadSegment; second: RoadSegment } {
    const seg = this.segments.get(segmentId);
    if (!seg) {
      throw new Error(`Segment ${segmentId} not found for splitting`);
    }

    const clampedT = Math.max(0.05, Math.min(0.95, t));
    const bezier = this.getSegmentBezier(seg);
    const [b1, b2] = splitCubicBezier2D(bezier, clampedT);

    const startId = seg.startNodeId;
    const endId = seg.endNodeId;
    const roadTypeId = seg.roadTypeId;
    const mode = seg.mode;

    // Detach original segment without pruning start/end nodes
    this.detachSegmentOnly(segmentId);

    const splitNode = this.addNode(b1.p3.x, nodeY, b1.p3.z, elevationOffset, mode);
    const first = this.addSegment(startId, splitNode.id, b1.c1, b1.c2, roadTypeId, mode);
    const second = this.addSegment(splitNode.id, endId, b2.c1, b2.c2, roadTypeId, mode);

    return { node: splitNode, first, second };
  }

  public upgradeSegment(segmentId: number, nextRoadTypeId: RoadTypeId): boolean {
    const seg = this.segments.get(segmentId);
    if (!seg || seg.roadTypeId === nextRoadTypeId) return false;
    seg.roadTypeId = nextRoadTypeId;
    return true;
  }

  /**
   * Deletes a segment and automatically prunes any endpoint nodes that become degree-0.
   */
  public removeSegment(segmentId: number): boolean {
    const seg = this.segments.get(segmentId);
    if (!seg) return false;

    const startId = seg.startNodeId;
    const endId = seg.endNodeId;
    this.detachSegmentOnly(segmentId);

    const startNode = this.nodes.get(startId);
    if (startNode && startNode.segmentIds.length === 0) {
      this.nodes.delete(startId);
    }
    const endNode = this.nodes.get(endId);
    if (endNode && endNode.segmentIds.length === 0) {
      this.nodes.delete(endId);
    }
    return true;
  }

  public findClosestNode(point: Vec2, maxRadius: number): { node: RoadNode; distance: number } | null {
    let best: RoadNode | null = null;
    let bestDist = maxRadius;

    for (const node of this.nodes.values()) {
      const d = Math.hypot(node.x - point.x, node.z - point.z);
      if (d <= bestDist) {
        bestDist = d;
        best = node;
      }
    }

    return best ? { node: best, distance: bestDist } : null;
  }

  public findClosestSegment(
    point: Vec2,
    maxRadius: number,
  ): { segment: RoadSegment; t: number; point: Vec2; distance: number } | null {
    let best: { segment: RoadSegment; t: number; point: Vec2; distance: number } | null = null;

    for (const seg of this.segments.values()) {
      const b = this.getSegmentBezier(seg);
      const hit = closestPointOnBezier2D(b, point);
      if (hit.distance <= maxRadius && (!best || hit.distance < best.distance)) {
        best = {
          segment: seg,
          t: hit.t,
          point: hit.point,
          distance: hit.distance,
        };
      }
    }

    return best;
  }

  /**
   * Validates a draft road segment against Cities: Skylines rules:
   * length, max grade, minimum junction angles, water crossing -> auto-bridge, and overpass clearance.
   */
  public validateDraft(params: {
    bezier: CubicBezier2D;
    startY: number;
    endY: number;
    elevationOffset: number;
    roadTypeId: RoadTypeId;
    startNodeId?: number;
    endNodeId?: number;
    ignoreSegmentIds?: Set<number>;
    sampleGroundHeight: (x: number, z: number) => number;
    sampleWaterDepth: (x: number, z: number) => number;
  }): RoadDraftValidation {
    const spec = ROAD_TYPES[params.roadTypeId];
    const length = approximateBezierLength(params.bezier);

    if (length < MIN_SEGMENT_LENGTH) {
      return {
        valid: false,
        reason: `Too short (min ${MIN_SEGMENT_LENGTH}m)`,
        autoMode: 'ground',
        length,
        maxGradeRatio: 0,
        crossesWater: false,
      };
    }

    if (length > MAX_SEGMENT_LENGTH) {
      return {
        valid: false,
        reason: `Too long (max ${MAX_SEGMENT_LENGTH}m)`,
        autoMode: 'ground',
        length,
        maxGradeRatio: 0,
        crossesWater: false,
      };
    }

    // Detect water crossings & compute grade along the curve
    let crossesWater = false;
    let maxGradeRatio = Math.abs(params.endY - params.startY) / length;
    const samples = 14;
    let prevX = params.bezier.p0.x;
    let prevZ = params.bezier.p0.z;
    let prevY = params.startY;

    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const pt = evalBezier2D(params.bezier, t);
      const depth = params.sampleWaterDepth(pt.x, pt.z);
      if (depth > 0.55 && i > 1 && i < samples) {
        crossesWater = true;
      }

      const groundY = params.sampleGroundHeight(pt.x, pt.z);
      const linearY = params.startY + (params.endY - params.startY) * t;
      const deckY =
        params.elevationOffset >= 4.5 || params.elevationOffset <= -5.5 || crossesWater
          ? linearY
          : linearY * 0.25 + groundY * 0.75;

      const segDist = Math.hypot(pt.x - prevX, pt.z - prevZ);
      if (segDist > 1) {
        const localGrade = Math.abs(deckY - prevY) / segDist;
        if (localGrade > maxGradeRatio) maxGradeRatio = localGrade;
      }
      prevX = pt.x;
      prevZ = pt.z;
      prevY = deckY;
    }

    let autoMode: RoadElevationMode = 'ground';
    if (params.elevationOffset <= -5.5) {
      autoMode = 'tunnel';
    } else if (params.elevationOffset >= 4.5 || crossesWater) {
      autoMode = 'bridge';
    }

    // Bridges span smoothly from startY to endY rather than dipping into the riverbed
    if (autoMode === 'bridge' || autoMode === 'tunnel') {
      maxGradeRatio = Math.abs(params.endY - params.startY) / length;
    }

    if (maxGradeRatio > spec.maxGradeRatio) {
      return {
        valid: false,
        reason: `Slope too steep (${Math.round(maxGradeRatio * 100)}% > ${Math.round(spec.maxGradeRatio * 100)}%)`,
        autoMode,
        length,
        maxGradeRatio,
        crossesWater,
      };
    }

    // Prevent acute-angle overlap at snapped start/end nodes
    const checkNodeAngles = (nodeId: number | undefined, draftDir: Vec2): boolean => {
      if (nodeId === undefined) return true;
      const node = this.nodes.get(nodeId);
      if (!node) return true;
      for (const segId of node.segmentIds) {
        if (params.ignoreSegmentIds?.has(segId)) continue;
        const otherDir = this.getOutgoingTangent(nodeId, segId);
        const dot = Math.max(-1, Math.min(1, draftDir.x * otherDir.x + draftDir.z * otherDir.z));
        const angle = Math.acos(dot);
        if (angle < MIN_JUNCTION_ANGLE_RAD) return false;
      }
      return true;
    };

    const startTan = evalBezierTangent2D(params.bezier, 0.02);
    const endTan = evalBezierTangent2D(params.bezier, 0.98);
    if (!checkNodeAngles(params.startNodeId, startTan)) {
      return {
        valid: false,
        reason: 'Junction angle too sharp at start node',
        autoMode,
        length,
        maxGradeRatio,
        crossesWater,
      };
    }
    if (!checkNodeAngles(params.endNodeId, { x: -endTan.x, z: -endTan.z })) {
      return {
        valid: false,
        reason: 'Junction angle too sharp at end node',
        autoMode,
        length,
        maxGradeRatio,
        crossesWater,
      };
    }

    // Check grade-separated overpass clearance against non-connected segments
    for (const seg of this.segments.values()) {
      if (params.ignoreSegmentIds?.has(seg.id)) continue;
      if (
        seg.startNodeId === params.startNodeId ||
        seg.endNodeId === params.startNodeId ||
        seg.startNodeId === params.endNodeId ||
        seg.endNodeId === params.endNodeId
      ) {
        continue;
      }

      const otherBezier = this.getSegmentBezier(seg);
      const hit = findFirstBezierIntersection2D(params.bezier, otherBezier, 16);
      if (!hit) continue;

      const sNode = this.nodes.get(seg.startNodeId)!;
      const eNode = this.nodes.get(seg.endNodeId)!;
      const otherY = sNode.y + (eNode.y - sNode.y) * hit.tB;
      const draftY = params.startY + (params.endY - params.startY) * hit.tA;

      if (Math.abs(draftY - otherY) < MIN_GRADE_SEPARATION_METERS) {
        return {
          valid: false,
          reason: 'Space occupied — snap to road or raise with PgUp for overpass',
          autoMode,
          length,
          maxGradeRatio,
          crossesWater,
        };
      }
    }

    return {
      valid: true,
      reason: null,
      autoMode,
      length,
      maxGradeRatio,
      crossesWater,
    };
  }

  public serialize(): SerializedRoadGraph {
    return {
      nextNodeId: this.nextNodeId,
      nextSegmentId: this.nextSegmentId,
      nodes: this.getAllNodes().map((n) => ({
        ...n,
        segmentIds: [...n.segmentIds],
      })),
      segments: this.getAllSegments().map((s) => ({ ...s })),
    };
  }

  public deserialize(snapshot: SerializedRoadGraph): void {
    this.nodes.clear();
    this.segments.clear();
    this.nextNodeId = Math.max(1, snapshot.nextNodeId);
    this.nextSegmentId = Math.max(1, snapshot.nextSegmentId);

    for (const n of snapshot.nodes) {
      this.nodes.set(n.id, { ...n, segmentIds: [...n.segmentIds] });
    }
    for (const s of snapshot.segments) {
      this.segments.set(s.id, { ...s });
    }
  }

  private detachSegmentOnly(segmentId: number): void {
    const seg = this.segments.get(segmentId);
    if (!seg) return;
    this.segments.delete(segmentId);

    const sNode = this.nodes.get(seg.startNodeId);
    if (sNode) {
      sNode.segmentIds = sNode.segmentIds.filter((id) => id !== segmentId);
    }
    const eNode = this.nodes.get(seg.endNodeId);
    if (eNode) {
      eNode.segmentIds = eNode.segmentIds.filter((id) => id !== segmentId);
    }
  }
}
