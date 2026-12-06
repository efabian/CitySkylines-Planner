import { describe, expect, it } from 'vitest';
import { Heightfield } from '../src/map/heightfield';
import { makeStraightBezier } from '../src/network/bezier';
import { RoadGraph } from '../src/network/roadGraph';
import { computeCitySimFields, SIM_FIELD_RESOLUTION } from '../src/sim/citySim';
import { LaneGraph, sampleLanePose } from '../src/sim/laneGraph';
import { TrafficSim, evaluateSignalLight } from '../src/sim/trafficSim';
import { ZoneGrid } from '../src/zoning/zoneGrid';

describe('Phase 5 LaneGraph, A* routing, TrafficSim & CitySim', () => {
  it('compiles directed right-hand lanes, orthogonal signals & finds multi-hop A* paths', () => {
    const hf = new Heightfield(new Float32Array(65 * 65).fill(15), 65);
    const graph = new RoadGraph();

    // Build a 4-way avenue intersection at origin (0, 0)
    const center = graph.addNode(0, 15, 0);
    const west = graph.addNode(-200, 15, 0);
    const east = graph.addNode(200, 15, 0);
    const north = graph.addNode(0, 15, -200);
    const south = graph.addNode(0, 15, 200);

    const addSeg = (a: typeof center, b: typeof center) => {
      const bz = makeStraightBezier({ x: a.x, z: a.z }, { x: b.x, z: b.z });
      graph.addSegment(a.id, b.id, bz.c1, bz.c2, 'avenue-4', 'ground');
    };
    addSeg(west, center);
    addSeg(center, east);
    addSeg(north, center);
    addSeg(center, south);

    // Add a separate twin-track rail line
    const r0 = graph.addNode(-200, 15, 400);
    const r1 = graph.addNode(200, 15, 400);
    const rB = makeStraightBezier({ x: -200, z: 400 }, { x: 200, z: 400 });
    graph.addSegment(r0.id, r1.id, rB.c1, rB.c2, 'rail-2', 'ground');

    const laneGraph = new LaneGraph();
    laneGraph.rebuildFromRoadGraph(graph, hf, 0);

    // 4 avenue segments × 4 lanes (2 fwd + 2 rev) = 16 road lanes; 1 rail seg × 2 tracks = 2 rail lanes
    expect(laneGraph.roadLaneIds).toHaveLength(16);
    expect(laneGraph.railLaneIds).toHaveLength(2);

    // Center 4-way node must be signalized with mutually exclusive green phases
    const sig = laneGraph.signals.get(center.id);
    expect(sig).toBeDefined();
    for (let t = 0; t < 20; t += 0.5) {
      const g0 = evaluateSignalLight(sig!, 0, t);
      const g1 = evaluateSignalLight(sig!, 1, t);
      expect(g0 === 'green' && g1 === 'green').toBe(false);
    }

    // A* route from a lane leaving west node -> east node must succeed in 2 hops
    const westOut = laneGraph.lanesFromNode.get(west.id)![0]!;
    const path = laneGraph.findPath(westOut.id, east.id);
    expect(path).not.toBeNull();
    expect(path!.length).toBe(2);

    // Pose sampling stays finite and elevated near deck height
    const pose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    sampleLanePose(westOut, westOut.length * 0.5, pose);
    expect(pose.y).toBeGreaterThan(14.5);
    expect(Number.isFinite(pose.yaw)).toBe(true);
  });

  it('simulates multi-lane vehicles & commuter trains cleanly without NaNs', () => {
    const hf = new Heightfield(new Float32Array(65 * 65).fill(15), 65);
    const graph = new RoadGraph();

    // Closed rectangular boulevard loop so traffic circulates continuously
    const n0 = graph.addNode(-160, 15, -160);
    const n1 = graph.addNode(160, 15, -160);
    const n2 = graph.addNode(160, 15, 160);
    const n3 = graph.addNode(-160, 15, 160);
    const pairs: Array<[typeof n0, typeof n0]> = [
      [n0, n1],
      [n1, n2],
      [n2, n3],
      [n3, n0],
    ];
    for (const [a, b] of pairs) {
      const bz = makeStraightBezier({ x: a.x, z: a.z }, { x: b.x, z: b.z });
      graph.addSegment(a.id, b.id, bz.c1, bz.c2, 'avenue-4', 'ground');
    }

    const r0 = graph.addNode(-300, 15, 360);
    const r1 = graph.addNode(300, 15, 360);
    const rb = makeStraightBezier({ x: -300, z: 360 }, { x: 300, z: 360 });
    graph.addSegment(r0.id, r1.id, rb.c1, rb.c2, 'rail-2', 'ground');

    const laneGraph = new LaneGraph();
    laneGraph.rebuildFromRoadGraph(graph, hf, 0);

    const sim = new TrafficSim();
    sim.reset('unit-traffic');
    sim.syncWithLaneGraph(laneGraph, 1200);

    let telemetry = sim.getTelemetry();
    for (let i = 0; i < 60; i++) {
      telemetry = sim.step(0.05, laneGraph, 1200);
    }

    expect(telemetry.activeVehicles).toBeGreaterThan(10);
    expect(telemetry.activeTrains).toBeGreaterThanOrEqual(1);
    expect(telemetry.trafficFlowPct).toBeGreaterThanOrEqual(0);
    expect(telemetry.trafficFlowPct).toBeLessThanOrEqual(100);

    for (const v of sim.vehicles) {
      expect(Number.isFinite(v.x)).toBe(true);
      expect(Number.isFinite(v.y)).toBe(true);
      expect(Number.isFinite(v.z)).toBe(true);
      expect(v.speed).toBeGreaterThanOrEqual(0);
    }
  });

  it('computes Land Value, Noise/Pollution fields and responsive RCI demand', () => {
    const hf = new Heightfield(new Float32Array(65 * 65).fill(18), 65);
    const waterData = new Float32Array(32 * 32 * 4);
    const graph = new RoadGraph();

    const a = graph.addNode(-200, 18, 0);
    const b = graph.addNode(200, 18, 0);
    const bz = makeStraightBezier({ x: -200, z: 0 }, { x: 200, z: 0 });
    graph.addSegment(a.id, b.id, bz.c1, bz.c2, 'avenue-4', 'ground');

    const zoneGrid = new ZoneGrid();
    zoneGrid.rebuildFromRoadGraph(graph, hf, waterData, 32, 0);

    // Paint heavy industrial along south flank -> boosts Residential demand & injects noise/pollution
    zoneGrid.fillBlockAt(0, 22, 'industrial');

    const res = computeCitySimFields(hf, waterData, 32, 0, graph, zoneGrid);
    expect(res.resolution).toBe(SIM_FIELD_RESOLUTION);
    expect(res.fieldBuffer.length).toBe(SIM_FIELD_RESOLUTION * SIM_FIELD_RESOLUTION * 4);
    expect(res.metrics.averageLandValue).toBeGreaterThan(10);
    expect(res.metrics.rci.residential).toBeGreaterThan(res.metrics.rci.industrial);

    // Center pixel near industrial flank must record non-zero noise & pollution
    const mid = (Math.floor(SIM_FIELD_RESOLUTION / 2) * SIM_FIELD_RESOLUTION + Math.floor(SIM_FIELD_RESOLUTION / 2)) * 4;
    expect(res.fieldBuffer[mid + 1]!).toBeGreaterThan(0); // noise
    expect(res.fieldBuffer[mid + 2]!).toBeGreaterThan(0); // ground pollution
  });
});
