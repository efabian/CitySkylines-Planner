import { describe, expect, it } from 'vitest';
import { CELL_SIZE_METERS } from '../src/core/constants';
import { Heightfield } from '../src/map/heightfield';
import { makeStraightBezier } from '../src/network/bezier';
import { generateOutsideConnections } from '../src/network/outsideConnections';
import { RoadGraph } from '../src/network/roadGraph';
import { buildRoadNetworkGeometry } from '../src/network/roadMeshBuilder';
import { resolveRoadSnap } from '../src/network/snapping';
import { gradeTerrainAlongRoad } from '../src/network/terrainGrading';

describe('road snapping, terrain grading & mesh generation', () => {
  it('snaps with node > segment > 90-degree angle + 8m cell priority', () => {
    const graph = new RoadGraph();
    const n0 = graph.addNode(0, 10, 0);
    const n1 = graph.addNode(160, 10, 0);
    const b = makeStraightBezier({ x: 0, z: 0 }, { x: 160, z: 0 });
    const seg = graph.addSegment(n0.id, n1.id, b.c1, b.c2, 'avenue-4', 'ground');

    // Near node n1 -> node snap wins
    const snapNode = resolveRoadSnap({ x: 155, z: 5 }, graph, {
      enableSnapping: true,
      snapToGridLength: true,
    });
    expect(snapNode.kind).toBe('node');
    expect(snapNode.snappedNodeId).toBe(n1.id);

    // Near midpoint of segment -> segment snap returns t ≈ 0.5
    const snapSeg = resolveRoadSnap({ x: 80, z: 4 }, graph, {
      enableSnapping: true,
      snapToGridLength: true,
    });
    expect(snapSeg.kind).toBe('segment');
    expect(snapSeg.snappedSegmentId).toBe(seg.id);
    expect(snapSeg.snappedSegmentT).toBeCloseTo(0.5, 2);

    // Dragging roughly 90° south from n1 snaps strictly to exact 90° and 8m cell multiples
    const snapAngle = resolveRoadSnap({ x: 164, z: 97 }, graph, {
      enableSnapping: true,
      snapToGridLength: true,
      anchorPoint: { x: 160, z: 0 },
      anchorNodeId: n1.id,
    });
    expect(snapAngle.kind).toBe('angle');
    expect(snapAngle.point.x).toBeCloseTo(160, 2);
    expect(snapAngle.point.z % CELL_SIZE_METERS).toBeCloseTo(0, 2);
    expect(snapAngle.guideLines.length).toBeGreaterThan(0);
  });

  it('grades hillside terrain smoothly along a placed ground road corridor', () => {
    const res = 129;
    const hf = new Heightfield(new Float32Array(res * res).fill(10), res);
    // Add a 45m bump right in the middle of the road corridor
    hf.setAtGrid(64, 64, 45);
    hf.setAtGrid(65, 64, 45);
    hf.setAtGrid(64, 65, 45);

    const rect = gradeTerrainAlongRoad(
      hf,
      makeStraightBezier({ x: -200, z: 0 }, { x: 200, z: 0 }),
      10,
      10,
      24,
    );
    expect(rect).not.toBeNull();
    // Bump should be smoothly graded down near road elevation
    expect(hf.sampleHeight(0, 0)).toBeLessThan(26);
  });

  it('builds valid road, bridge pier, junction apron, crosswalk & outside connection meshes', () => {
    const res = 65;
    const hf = new Heightfield(new Float32Array(res * res).fill(16), res);
    const waterData = new Float32Array(32 * 32 * 4);
    const graph = new RoadGraph();

    generateOutsideConnections(graph, hf, waterData, 32, 0, 'coastal-bay');
    expect(graph.getSegmentCount()).toBeGreaterThanOrEqual(5);

    // Add a 4-way city intersection with crosswalks and a bridge segment
    const c = graph.addNode(0, 16, 400);
    const n = graph.addNode(0, 16, 300);
    const s = graph.addNode(0, 16, 500);
    const w = graph.addNode(-100, 16, 400);
    const e = graph.addNode(100, 28, 400, 12, 'bridge');

    for (const target of [n, s, w]) {
      const b = makeStraightBezier({ x: c.x, z: c.z }, { x: target.x, z: target.z });
      graph.addSegment(c.id, target.id, b.c1, b.c2, 'avenue-4', 'ground');
    }
    const bridgeB = makeStraightBezier({ x: c.x, z: c.z }, { x: e.x, z: e.z });
    graph.addSegment(c.id, e.id, bridgeB.c1, bridgeB.c2, 'avenue-4', 'bridge');

    const built = buildRoadNetworkGeometry(graph, hf, 0);
    expect(built.surfaceByType['highway-3']).toBeDefined();
    expect(built.surfaceByType['avenue-4']).toBeDefined();
    expect(built.junctionAprons).not.toBeNull();
    expect(built.crosswalks).not.toBeNull();
    expect(built.concreteStructures).not.toBeNull();
    expect(built.streetlights.length).toBeGreaterThan(0);

    // Ensure every vertex coordinate in junction aprons is finite
    const pos = built.junctionAprons!.attributes['position']!;
    for (let i = 0; i < pos.count; i++) {
      expect(Number.isFinite(pos.getX(i))).toBe(true);
      expect(Number.isFinite(pos.getY(i))).toBe(true);
      expect(Number.isFinite(pos.getZ(i))).toBe(true);
    }
  });
});
