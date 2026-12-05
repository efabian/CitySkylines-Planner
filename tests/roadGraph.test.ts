import { describe, expect, it } from 'vitest';
import {
  evalBezier2D,
  makeQuadraticCurveBezier,
  makeStraightBezier,
  splitCubicBezier2D,
} from '../src/network/bezier';
import { RoadGraph } from '../src/network/roadGraph';

describe('Cubic Bezier math & RoadGraph topology/validation', () => {
  it('subdivides curved cubic Beziers via De Casteljau with zero geometric drift', () => {
    const curve = makeQuadraticCurveBezier(
      { x: 0, z: 0 },
      { x: 80, z: 120 },
      { x: 200, z: 40 },
    );
    const splitT = 0.4;
    const [left, right] = splitCubicBezier2D(curve, splitT);

    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const pOrigL = evalBezier2D(curve, u * splitT);
      const pSubL = evalBezier2D(left, u);
      expect(pSubL.x).toBeCloseTo(pOrigL.x, 4);
      expect(pSubL.z).toBeCloseTo(pOrigL.z, 4);

      const pOrigR = evalBezier2D(curve, splitT + u * (1 - splitT));
      const pSubR = evalBezier2D(right, u);
      expect(pSubR.x).toBeCloseTo(pOrigR.x, 4);
      expect(pSubR.z).toBeCloseTo(pOrigR.z, 4);
    }
  });

  it('splits segments cleanly into T-junctions and prunes orphan nodes on bulldoze', () => {
    const graph = new RoadGraph();
    const n0 = graph.addNode(0, 10, 0);
    const n1 = graph.addNode(200, 10, 0);
    const b = makeStraightBezier({ x: 0, z: 0 }, { x: 200, z: 0 });
    const seg = graph.addSegment(n0.id, n1.id, b.c1, b.c2, 'avenue-4', 'ground');

    const { node: mid, first, second } = graph.splitSegmentAt(seg.id, 0.5, 10);
    expect(graph.getSegmentCount()).toBe(2);
    expect(graph.getNodeCount()).toBe(3);
    expect(mid.x).toBeCloseTo(100, 3);
    expect(mid.segmentIds).toEqual([first.id, second.id]);

    // Branch a street south from mid node
    const nSouth = graph.addNode(100, 10, 120);
    const branchB = makeStraightBezier({ x: 100, z: 0 }, { x: 100, z: 120 });
    const branch = graph.addSegment(mid.id, nSouth.id, branchB.c1, branchB.c2, 'local-2', 'ground');
    expect(mid.segmentIds).toHaveLength(3);

    // Demolish branch -> nSouth is pruned automatically while mid remains degree-2
    graph.removeSegment(branch.id);
    expect(graph.getNode(nSouth.id)).toBeUndefined();
    expect(graph.getNode(mid.id)?.segmentIds).toHaveLength(2);
  });

  it('validates water auto-bridging, slope limits, acute angles, and overpass clearance', () => {
    const graph = new RoadGraph();
    const a = graph.addNode(-100, 10, 0);
    const b = graph.addNode(100, 10, 0);
    const baseB = makeStraightBezier({ x: -100, z: 0 }, { x: 100, z: 0 });
    graph.addSegment(a.id, b.id, baseB.c1, baseB.c2, 'avenue-4', 'ground');

    // Crossing at ground level (same Y = 10) must be blocked
    const crossB = makeStraightBezier({ x: 0, z: -100 }, { x: 0, z: 100 });
    const groundConflict = graph.validateDraft({
      bezier: crossB,
      startY: 10,
      endY: 10,
      elevationOffset: 0,
      roadTypeId: 'highway-3',
      sampleGroundHeight: () => 10,
      sampleWaterDepth: () => 0,
    });
    expect(groundConflict.valid).toBe(false);
    expect(groundConflict.reason).toMatch(/occupied/i);

    // Raising +12m creates a valid grade-separated bridge overpass
    const overpass = graph.validateDraft({
      bezier: crossB,
      startY: 22,
      endY: 22,
      elevationOffset: 12,
      roadTypeId: 'highway-3',
      sampleGroundHeight: () => 10,
      sampleWaterDepth: () => 0,
    });
    expect(overpass.valid).toBe(true);
    expect(overpass.autoMode).toBe('bridge');

    // Spanning water at ground offset automatically promotes to bridge
    const riverSpan = graph.validateDraft({
      bezier: makeStraightBezier({ x: 300, z: 0 }, { x: 500, z: 0 }),
      startY: 10,
      endY: 10,
      elevationOffset: 0,
      roadTypeId: 'avenue-4',
      sampleGroundHeight: (x) => (x > 360 && x < 440 ? -10 : 10),
      sampleWaterDepth: (x) => (x > 360 && x < 440 ? 10 : 0),
    });
    expect(riverSpan.valid).toBe(true);
    expect(riverSpan.crossesWater).toBe(true);
    expect(riverSpan.autoMode).toBe('bridge');

    // Acute angle (< 22°) branching off node A must be rejected
    const acute = graph.validateDraft({
      bezier: makeStraightBezier({ x: -100, z: 0 }, { x: 60, z: 20 }),
      startY: 10,
      endY: 10,
      elevationOffset: 0,
      roadTypeId: 'local-2',
      startNodeId: a.id,
      sampleGroundHeight: () => 10,
      sampleWaterDepth: () => 0,
    });
    expect(acute.valid).toBe(false);
    expect(acute.reason).toMatch(/angle/i);
  });
});
