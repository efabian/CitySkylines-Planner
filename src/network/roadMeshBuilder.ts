import * as THREE from 'three';
import type { Heightfield } from '../map/heightfield';
import { sampleBezierUniform, type BezierSample, type CubicBezier2D } from './bezier';
import type { RoadGraph, RoadNode, RoadSegment } from './roadGraph';
import { ROAD_TYPES, type RoadTypeId } from './roadTypes';

interface GeometryAccumulator {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

function createAccumulator(): GeometryAccumulator {
  return { positions: [], normals: [], uvs: [], indices: [] };
}

function finalizeAccumulator(acc: GeometryAccumulator): THREE.BufferGeometry | null {
  if (acc.indices.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uvs, 2));
  geo.setIndex(acc.indices);
  return geo;
}

/**
 * Adds a quad (a, b, c, d) with explicit unit normal (nx, ny, nz).
 * Winding: (a, b, c) and (a, c, d).
 */
function pushQuad(
  acc: GeometryAccumulator,
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
  uvA: [number, number],
  uvB: [number, number],
  uvC: [number, number],
  uvD: [number, number],
  n: [number, number, number],
): void {
  const base = acc.positions.length / 3;
  acc.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  acc.normals.push(
    n[0], n[1], n[2],
    n[0], n[1], n[2],
    n[0], n[1], n[2],
    n[0], n[1], n[2],
  );
  acc.uvs.push(uvA[0], uvA[1], uvB[0], uvB[1], uvC[0], uvC[1], uvD[0], uvD[1]);
  acc.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/**
 * Computes a clean vertical deck height along a segment sample at normalized progress t in [0..1].
 */
export function computeSegmentDeckY(
  seg: RoadSegment,
  startNode: RoadNode,
  endNode: RoadNode,
  sample: BezierSample,
  heightfield: Heightfield,
  seaLevel: number,
): number {
  const t = sample.t;
  const smoothT = t * t * (3 - 2 * t);
  const linearY = startNode.y + (endNode.y - startNode.y) * smoothT;
  const groundY = heightfield.sampleHeight(sample.x, sample.z);

  if (seg.mode === 'bridge') {
    // Graceful subtle arch clearance over water while honoring elevated bridge endpoint heights
    const minWaterClearance = seaLevel + 9.5;
    const archBoost = Math.sin(t * Math.PI) * 1.4;
    return Math.max(linearY + archBoost, minWaterClearance * Math.sin(t * Math.PI) + linearY * (1 - Math.sin(t * Math.PI)));
  }

  if (seg.mode === 'tunnel') {
    return linearY;
  }

  // Ground road: pin endpoints to exact node elevations, follow graded terrain across middle
  const pinWeight = Math.pow(Math.sin(t * Math.PI), 0.7);
  const deckBase = linearY + (groundY - linearY) * 0.72 * pinWeight;
  return Math.max(deckBase, groundY) + 0.16;
}

interface ArmInfo {
  segment: RoadSegment;
  isStart: boolean;
  angle: number; // atan2(dz, dx)
  tx: number;
  tz: number;
  rx: number;
  rz: number;
  halfWidth: number;
  pullback: number;
}

/**
 * Computes junction pullback distances for every (nodeId, segmentId) arm so intersecting
 * roads never overlap or Z-fight inside junctions.
 */
function computeAllNodeArms(graph: RoadGraph): Map<number, ArmInfo[]> {
  const result = new Map<number, ArmInfo[]>();

  for (const node of graph.getAllNodes()) {
    const arms: ArmInfo[] = [];
    for (const segId of node.segmentIds) {
      const seg = graph.getSegment(segId);
      if (!seg) continue;
      const tan = graph.getOutgoingTangent(node.id, segId);
      const spec = ROAD_TYPES[seg.roadTypeId];
      arms.push({
        segment: seg,
        isStart: seg.startNodeId === node.id,
        angle: Math.atan2(tan.z, tan.x),
        tx: tan.x,
        tz: tan.z,
        rx: -tan.z,
        rz: tan.x,
        halfWidth: spec.totalWidth * 0.5,
        pullback: 0,
      });
    }

    // Sort by atan2(z, x) ascending (clockwise around node when viewed from +Y)
    arms.sort((a, b) => a.angle - b.angle);

    if (arms.length === 2) {
      const a0 = arms[0]!;
      const a1 = arms[1]!;
      const dot = Math.max(-1, Math.min(1, a0.tx * a1.tx + a0.tz * a1.tz));
      const angle = Math.acos(dot);
      const maxHW = Math.max(a0.halfWidth, a1.halfWidth);
      const basePull =
        angle > 2.75
          ? 2.0
          : Math.min(maxHW * 1.45, Math.max(3.5, (maxHW / Math.max(Math.tan(angle * 0.5), 0.35)) * 0.65));
      a0.pullback = Math.min(basePull, a0.segment.length * 0.32);
      a1.pullback = Math.min(basePull, a1.segment.length * 0.32);
    } else if (arms.length >= 3) {
      for (let i = 0; i < arms.length; i++) {
        const cur = arms[i]!;
        const prev = arms[(i - 1 + arms.length) % arms.length]!;
        const next = arms[(i + 1) % arms.length]!;

        const angTo = (other: ArmInfo): number => {
          const d = Math.max(-1, Math.min(1, cur.tx * other.tx + cur.tz * other.tz));
          return Math.max(0.42, Math.acos(d));
        };

        const pPrev = (prev.halfWidth + cur.halfWidth * 0.45) / Math.sin(angTo(prev));
        const pNext = (next.halfWidth + cur.halfWidth * 0.45) / Math.sin(angTo(next));
        const desired = Math.max(cur.halfWidth * 0.85, Math.min(26, Math.max(pPrev, pNext) * 0.62));
        cur.pullback = Math.min(desired, cur.segment.length * 0.36);
      }
    }

    result.set(node.id, arms);
  }

  return result;
}

function appendBoxPier(
  acc: GeometryAccumulator,
  cx: number,
  topY: number,
  bottomY: number,
  cz: number,
  rx: number,
  rz: number,
  tx: number,
  tz: number,
  halfSpanW: number,
  halfThick: number,
): void {
  if (topY - bottomY < 0.8) return;

  // 4 corners in XZ oriented with road frame
  const c0x = cx - rx * halfSpanW - tx * halfThick;
  const c0z = cz - rz * halfSpanW - tz * halfThick;
  const c1x = cx + rx * halfSpanW - tx * halfThick;
  const c1z = cz + rz * halfSpanW - tz * halfThick;
  const c2x = cx + rx * halfSpanW + tx * halfThick;
  const c2z = cz + rz * halfSpanW + tz * halfThick;
  const c3x = cx - rx * halfSpanW + tx * halfThick;
  const c3z = cz - rz * halfSpanW + tz * halfThick;

  const h = topY - bottomY;
  const vMax = h / 4;

  // 4 outward-facing vertical faces
  pushQuad(
    acc,
    [c0x, bottomY, c0z], [c1x, bottomY, c1z], [c1x, topY, c1z], [c0x, topY, c0z],
    [0, 0], [1, 0], [1, vMax], [0, vMax],
    [-tx, 0, -tz],
  );
  pushQuad(
    acc,
    [c1x, bottomY, c1z], [c2x, bottomY, c2z], [c2x, topY, c2z], [c1x, topY, c1z],
    [0, 0], [1, 0], [1, vMax], [0, vMax],
    [rx, 0, rz],
  );
  pushQuad(
    acc,
    [c2x, bottomY, c2z], [c3x, bottomY, c3z], [c3x, topY, c3z], [c2x, topY, c2z],
    [0, 0], [1, 0], [1, vMax], [0, vMax],
    [tx, 0, tz],
  );
  pushQuad(
    acc,
    [c3x, bottomY, c3z], [c0x, bottomY, c0z], [c0x, topY, c0z], [c3x, topY, c3z],
    [0, 0], [1, 0], [1, vMax], [0, vMax],
    [-rx, 0, -rz],
  );
}

export interface StreetlightPlacement {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface BuiltRoadNetworkGeometry {
  surfaceByType: Partial<Record<RoadTypeId, THREE.BufferGeometry>>;
  junctionAprons: THREE.BufferGeometry | null;
  crosswalks: THREE.BufferGeometry | null;
  concreteStructures: THREE.BufferGeometry | null;
  tunnelTubes: THREE.BufferGeometry | null;
  streetlights: StreetlightPlacement[];
}

/**
 * Compiles the entire RoadGraph into batched, draw-call-minimized Three.js BufferGeometries:
 * - Road decks by RoadTypeId (arc-length UV mapped)
 * - Pullback-trimmed junction aprons with smooth corner fillets (zero overlap / Z-fighting)
 * - Crisp zebra crosswalks at zonable 3+ way intersections
 * - Curb embankment skirts, solid bridge box-girders, safety parapets, and tapered concrete piers
 * - Translucent tunnel shells & streetlight placements
 */
export function buildRoadNetworkGeometry(
  graph: RoadGraph,
  heightfield: Heightfield,
  seaLevel: number,
): BuiltRoadNetworkGeometry {
  const surfaceAccs: Record<RoadTypeId, GeometryAccumulator> = {
    'local-2': createAccumulator(),
    'avenue-4': createAccumulator(),
    'boulevard-6': createAccumulator(),
    'highway-3': createAccumulator(),
    'ramp-1': createAccumulator(),
    'rail-2': createAccumulator(),
  };
  const junctionAcc = createAccumulator();
  const crosswalkAcc = createAccumulator();
  const concreteAcc = createAccumulator();
  const tunnelAcc = createAccumulator();
  const streetlights: StreetlightPlacement[] = [];

  const nodeArms = computeAllNodeArms(graph);

  const getPullback = (nodeId: number, segmentId: number): number => {
    const arms = nodeArms.get(nodeId);
    if (!arms) return 0;
    const found = arms.find((a) => a.segment.id === segmentId);
    return found ? found.pullback : 0;
  };

  // 1. Extrude every road segment between its start/end pullbacks
  for (const seg of graph.getAllSegments()) {
    const startNode = graph.getNode(seg.startNodeId);
    const endNode = graph.getNode(seg.endNodeId);
    if (!startNode || !endNode) continue;

    const spec = ROAD_TYPES[seg.roadTypeId];
    const halfW = spec.totalWidth * 0.5;
    const trimStart = getPullback(startNode.id, seg.id);
    const trimEnd = getPullback(endNode.id, seg.id);
    const bezier = graph.getSegmentBezier(seg);
    const samples = sampleBezierUniform(bezier, 4.5, trimStart, trimEnd);
    if (samples.length < 2) continue;

    const deckYs = samples.map((s) =>
      computeSegmentDeckY(seg, startNode, endNode, s, heightfield, seaLevel),
    );
    const surfAcc = surfaceAccs[seg.roadTypeId];
    const isBridge = seg.mode === 'bridge';
    const isTunnel = seg.mode === 'tunnel';

    for (let i = 0; i < samples.length - 1; i++) {
      const s0 = samples[i]!;
      const s1 = samples[i + 1]!;
      const y0 = deckYs[i]!;
      const y1 = deckYs[i + 1]!;
      const v0 = s0.s / 16;
      const v1 = s1.s / 16;

      const l0: [number, number, number] = [s0.x - s0.rx * halfW, y0, s0.z - s0.rz * halfW];
      const r0: [number, number, number] = [s0.x + s0.rx * halfW, y0, s0.z + s0.rz * halfW];
      const l1: [number, number, number] = [s1.x - s1.rx * halfW, y1, s1.z - s1.rz * halfW];
      const r1: [number, number, number] = [s1.x + s1.rx * halfW, y1, s1.z + s1.rz * halfW];

      // Top driving deck (+Y normal; verified CCW winding (L0, R0, R1, L1))
      if (!isTunnel) {
        pushQuad(surfAcc, l0, r0, r1, l1, [0, v0], [1, v0], [1, v1], [0, v1], [0, 1, 0]);
      } else {
        // Subterranean translucent tunnel shell (top + side walls)
        const roofH = 6.2;
        const tl0: [number, number, number] = [l0[0], y0 + roofH, l0[2]];
        const tr0: [number, number, number] = [r0[0], y0 + roofH, r0[2]];
        const tl1: [number, number, number] = [l1[0], y1 + roofH, l1[2]];
        const tr1: [number, number, number] = [r1[0], y1 + roofH, r1[2]];
        pushQuad(tunnelAcc, tl0, tr0, tr1, tl1, [0, v0], [1, v0], [1, v1], [0, v1], [0, 1, 0]);
        pushQuad(tunnelAcc, l0, l1, tl1, tl0, [0, v0], [0, v1], [1, v1], [1, v0], [-s0.rx, 0, -s0.rz]);
        pushQuad(tunnelAcc, r1, r0, tr0, tr1, [0, v1], [0, v0], [1, v0], [1, v1], [s0.rx, 0, s0.rz]);
      }

      // Ground curb embankment skirts OR Bridge solid box girder + concrete safety parapets
      if (!isTunnel) {
        const dropDepth = isBridge ? 1.8 : 1.5;
        const bl0: [number, number, number] = [l0[0], y0 - dropDepth, l0[2]];
        const br0: [number, number, number] = [r0[0], y0 - dropDepth, r0[2]];
        const bl1: [number, number, number] = [l1[0], y1 - dropDepth, l1[2]];
        const br1: [number, number, number] = [r1[0], y1 - dropDepth, r1[2]];

        // Left & right side fascia walls
        pushQuad(concreteAcc, bl0, l0, l1, bl1, [0, v0], [1, v0], [1, v1], [0, v1], [-s0.rx, 0, -s0.rz]);
        pushQuad(concreteAcc, r0, br0, br1, r1, [0, v0], [1, v0], [1, v1], [0, v1], [s0.rx, 0, s0.rz]);

        if (isBridge) {
          // Bridge underside soffit (-Y normal)
          pushQuad(concreteAcc, br0, bl0, bl1, br1, [0, v0], [1, v0], [1, v1], [0, v1], [0, -1, 0]);

          // Concrete bridge parapet barriers (1.15m tall along both edges)
          const railH = 1.15;
          const pL0: [number, number, number] = [l0[0], y0 + railH, l0[2]];
          const pL1: [number, number, number] = [l1[0], y1 + railH, l1[2]];
          const pR0: [number, number, number] = [r0[0], y0 + railH, r0[2]];
          const pR1: [number, number, number] = [r1[0], y1 + railH, r1[2]];

          // Outer & inner faces of both bridge rails
          pushQuad(concreteAcc, l0, pL0, pL1, l1, [0, v0], [1, v0], [1, v1], [0, v1], [-s0.rx, 0, -s0.rz]);
          pushQuad(concreteAcc, pL0, l0, l1, pL1, [0, v0], [1, v0], [1, v1], [0, v1], [s0.rx, 0, s0.rz]);
          pushQuad(concreteAcc, pR0, r0, r1, pR1, [0, v0], [1, v0], [1, v1], [0, v1], [s0.rx, 0, s0.rz]);
          pushQuad(concreteAcc, r0, pR0, pR1, r1, [0, v0], [1, v0], [1, v1], [0, v1], [-s0.rx, 0, -s0.rz]);
        }
      }
    }

    // Bridge concrete support piers spaced every ~38m straight down into terrain/riverbed
    if (isBridge) {
      let nextPierS = Math.max(trimStart + 18, 22);
      for (let i = 1; i < samples.length - 1; i++) {
        const s = samples[i]!;
        if (s.s < nextPierS || s.s > seg.length - trimEnd - 16) continue;
        nextPierS = s.s + 38;
        const deckY = deckYs[i]!;
        const groundY = heightfield.sampleHeight(s.x, s.z);
        if (deckY - groundY > 2.2) {
          const pierW = Math.max(1.8, halfW * 0.42);
          appendBoxPier(
            concreteAcc,
            s.x,
            deckY - 1.5,
            groundY - 2.5,
            s.z,
            s.rx,
            s.rz,
            s.tx,
            s.tz,
            pierW,
            1.35,
          );
        }
      }
    }

    // Streetlights spaced every ~48m along zonable roads & highways (alternating sides on 2-lane)
    if (spec.hasStreetlights && !isTunnel) {
      let nextLampS = trimStart + 22;
      let sideToggle = 1;
      for (let i = 1; i < samples.length - 1; i++) {
        const s = samples[i]!;
        if (s.s < nextLampS || s.s > seg.length - trimEnd - 18) continue;
        nextLampS = s.s + 48;
        const deckY = deckYs[i]!;
        const offset = halfW - 1.1;
        const yaw = Math.atan2(s.tx, s.tz);

        if (spec.totalWidth >= 24) {
          // Both sides on wide avenues/boulevards
          streetlights.push(
            { x: s.x + s.rx * offset, y: deckY, z: s.z + s.rz * offset, yaw: yaw - Math.PI / 2 },
            { x: s.x - s.rx * offset, y: deckY, z: s.z - s.rz * offset, yaw: yaw + Math.PI / 2 },
          );
        } else {
          streetlights.push({
            x: s.x + s.rx * offset * sideToggle,
            y: deckY,
            z: s.z + s.rz * offset * sideToggle,
            yaw: yaw - (Math.PI / 2) * sideToggle,
          });
          sideToggle *= -1;
        }
      }
    }
  }

  // 2. Build triangulated junction aprons + crosswalks for every degree >= 2 node
  for (const [nodeId, arms] of nodeArms.entries()) {
    if (arms.length < 2) continue;
    const node = graph.getNode(nodeId);
    if (!node || node.mode === 'tunnel') continue;

    // Determine smooth junction surface elevation
    const groundY = heightfield.sampleHeight(node.x, node.z);
    const isBridgeNode = arms.every((a) => a.segment.mode === 'bridge');
    const jY = isBridgeNode ? Math.max(node.y, seaLevel + 9.5) : Math.max(node.y, groundY) + 0.16;

    // Collect clockwise perimeter points around junction (connecting each arm's left & right edges + fillets)
    const ringPoints: Array<{ x: number; y: number; z: number }> = [];

    for (let i = 0; i < arms.length; i++) {
      const arm = arms[i]!;
      const nextArm = arms[(i + 1) % arms.length]!;
      const pb = arm.pullback;
      const spec = ROAD_TYPES[arm.segment.roadTypeId];

      // Exact arm entrance center at pullback distance
      const cx = node.x + arm.tx * pb;
      const cz = node.z + arm.tz * pb;
      const hw = arm.halfWidth;

      // Left edge (viewed looking outward along arm) comes BEFORE Right edge in clockwise atan2 order
      const leftX = cx - arm.rx * hw;
      const leftZ = cz - arm.rz * hw;
      const rightX = cx + arm.rx * hw;
      const rightZ = cz + arm.rz * hw;

      ringPoints.push({ x: leftX, y: jY, z: leftZ }, { x: rightX, y: jY, z: rightZ });

      // Smooth 2-step corner fillet toward next arm's left edge
      const nextCx = node.x + nextArm.tx * nextArm.pullback;
      const nextCz = node.z + nextArm.tz * nextArm.pullback;
      const nextLeftX = nextCx - nextArm.rx * nextArm.halfWidth;
      const nextLeftZ = nextCz - nextArm.rz * nextArm.halfWidth;

      // Midpoint control pulled gently inward toward node center for authentic curved sidewalks
      const midX = 0.5 * (rightX + nextLeftX);
      const midZ = 0.5 * (rightZ + nextLeftZ);
      const ctrlX = midX + (node.x - midX) * 0.28;
      const ctrlZ = midZ + (node.z - midZ) * 0.28;

      for (const ft of [0.33, 0.67]) {
        const u = 1 - ft;
        const fx = u * u * rightX + 2 * u * ft * ctrlX + ft * ft * nextLeftX;
        const fz = u * u * rightZ + 2 * u * ft * ctrlZ + ft * ft * nextLeftZ;
        ringPoints.push({ x: fx, y: jY, z: fz });
      }

      // Stamp crisp zebra crosswalk stripes on zonable 3+ way intersections
      if (arms.length >= 3 && spec.hasCrosswalks) {
        const cwCenterX = node.x + arm.tx * Math.max(2, pb - 2.1);
        const cwCenterZ = node.z + arm.tz * Math.max(2, pb - 2.1);
        const halfAsphalt = spec.asphaltWidth * 0.48;
        const stripeCount = Math.max(4, Math.floor((halfAsphalt * 2) / 1.9));
        const stripeHalfLen = 1.45;
        const stripeHalfW = 0.36;

        for (let st = 0; st < stripeCount; st++) {
          const frac = (st + 0.5) / stripeCount;
          const lat = -halfAsphalt + frac * (halfAsphalt * 2);
          const sx = cwCenterX + arm.rx * lat;
          const sz = cwCenterZ + arm.rz * lat;
          const cy = jY + 0.035;

          const p0: [number, number, number] = [
            sx - arm.rx * stripeHalfW - arm.tx * stripeHalfLen,
            cy,
            sz - arm.rz * stripeHalfW - arm.tz * stripeHalfLen,
          ];
          const p1: [number, number, number] = [
            sx + arm.rx * stripeHalfW - arm.tx * stripeHalfLen,
            cy,
            sz + arm.rz * stripeHalfW - arm.tz * stripeHalfLen,
          ];
          const p2: [number, number, number] = [
            sx + arm.rx * stripeHalfW + arm.tx * stripeHalfLen,
            cy,
            sz + arm.rz * stripeHalfW + arm.tz * stripeHalfLen,
          ];
          const p3: [number, number, number] = [
            sx - arm.rx * stripeHalfW + arm.tx * stripeHalfLen,
            cy,
            sz - arm.rz * stripeHalfW + arm.tz * stripeHalfLen,
          ];
          pushQuad(crosswalkAcc, p0, p1, p2, p3, [0, 0], [1, 0], [1, 1], [0, 1], [0, 1, 0]);
        }
      }
    }

    // Fan-triangulate the junction polygon around (node.x, jY, node.z) with upward +Y normal
    const centerIdx = junctionAcc.positions.length / 3;
    junctionAcc.positions.push(node.x, jY, node.z);
    junctionAcc.normals.push(0, 1, 0);
    junctionAcc.uvs.push(0.5, 0.5);

    const ringBase = junctionAcc.positions.length / 3;
    for (const p of ringPoints) {
      junctionAcc.positions.push(p.x, p.y, p.z);
      junctionAcc.normals.push(0, 1, 0);
      junctionAcc.uvs.push((p.x - node.x) * 0.04 + 0.5, (p.z - node.z) * 0.04 + 0.5);
    }

    // ringPoints are clockwise around center when viewed from +Y -> (center, next, curr) yields +Y normal
    for (let i = 0; i < ringPoints.length; i++) {
      const curr = ringBase + i;
      const next = ringBase + ((i + 1) % ringPoints.length);
      junctionAcc.indices.push(centerIdx, next, curr);
    }
  }

  const surfaceByType: Partial<Record<RoadTypeId, THREE.BufferGeometry>> = {};
  (Object.keys(surfaceAccs) as RoadTypeId[]).forEach((typeId) => {
    const geo = finalizeAccumulator(surfaceAccs[typeId]!);
    if (geo) surfaceByType[typeId] = geo;
  });

  return {
    surfaceByType,
    junctionAprons: finalizeAccumulator(junctionAcc),
    crosswalks: finalizeAccumulator(crosswalkAcc),
    concreteStructures: finalizeAccumulator(concreteAcc),
    tunnelTubes: finalizeAccumulator(tunnelAcc),
    streetlights,
  };
}

/**
 * Builds a lightweight preview ribbon geometry for the live Road Build ghost cursor.
 */
export function buildRoadGhostGeometry(
  bezier: CubicBezier2D,
  startY: number,
  endY: number,
  roadTypeId: RoadTypeId,
  mode: 'ground' | 'bridge' | 'tunnel',
  heightfield: Heightfield,
  seaLevel: number,
): THREE.BufferGeometry | null {
  const spec = ROAD_TYPES[roadTypeId];
  const halfW = spec.totalWidth * 0.5;
  const samples = sampleBezierUniform(bezier, 4.5);
  if (samples.length < 2) return null;

  const dummyStart: RoadNode = {
    id: 0,
    x: bezier.p0.x,
    y: startY,
    z: bezier.p0.z,
    elevationOffset: 0,
    mode,
    segmentIds: [],
  };
  const dummyEnd: RoadNode = {
    id: 1,
    x: bezier.p3.x,
    y: endY,
    z: bezier.p3.z,
    elevationOffset: 0,
    mode,
    segmentIds: [],
  };
  const dummySeg: RoadSegment = {
    id: 0,
    startNodeId: 0,
    endNodeId: 1,
    c1x: bezier.c1.x,
    c1z: bezier.c1.z,
    c2x: bezier.c2.x,
    c2z: bezier.c2.z,
    roadTypeId,
    mode,
    length: 100,
  };

  const acc = createAccumulator();
  const ys = samples.map(
    (s) => computeSegmentDeckY(dummySeg, dummyStart, dummyEnd, s, heightfield, seaLevel) + 0.55,
  );

  for (let i = 0; i < samples.length - 1; i++) {
    const s0 = samples[i]!;
    const s1 = samples[i + 1]!;
    const y0 = ys[i]!;
    const y1 = ys[i + 1]!;
    pushQuad(
      acc,
      [s0.x - s0.rx * halfW, y0, s0.z - s0.rz * halfW],
      [s0.x + s0.rx * halfW, y0, s0.z + s0.rz * halfW],
      [s1.x + s1.rx * halfW, y1, s1.z + s1.rz * halfW],
      [s1.x - s1.rx * halfW, y1, s1.z - s1.rz * halfW],
      [0, i],
      [1, i],
      [1, i + 1],
      [0, i + 1],
      [0, 1, 0],
    );
  }

  return finalizeAccumulator(acc);
}
