import { describe, expect, it } from 'vitest';
import { MAX_ELEVATION_METERS, MIN_ELEVATION_METERS } from '../src/core/constants';
import { deserializeCsMap, serializeCsMap } from '../src/io/mapSerializer';
import { makeStraightBezier } from '../src/network/bezier';
import { RoadGraph } from '../src/network/roadGraph';

describe('.csmap gzipped bundle serialization', () => {
  it('round-trips manifest, 16-bit heights, resources, water state, and packed trees', async () => {
    const res = 65;
    const heights = new Float32Array(res * res);
    for (let i = 0; i < heights.length; i++) {
      heights[i] = -30 + ((i % res) / (res - 1)) * 280;
    }

    const resources = new Uint8Array(32 * 32 * 4);
    resources[0] = 200;
    resources[1] = 150;
    resources[2] = 90;
    resources[3] = 45;

    const waterData = new Float32Array(32 * 32 * 4);
    waterData[0] = 12.5;
    waterData[1] = 6.25;
    waterData[2] = 1.75;
    waterData[3] = -0.85;

    const packedTrees = new Float32Array([120.5, -340.25, 1.15, 2.3, 1, -45.0, 88.0, 0.9, 0.5, 2]);
    const roadGraph = new RoadGraph();
    const r0 = roadGraph.addNode(-100, 12, 0);
    const r1 = roadGraph.addNode(100, 24, 0, 12, 'bridge');
    const rb = makeStraightBezier({ x: -100, z: 0 }, { x: 100, z: 0 });
    roadGraph.addSegment(r0.id, r1.id, rb.c1, rb.c2, 'highway-3', 'bridge');

    const bytes = await serializeCsMap({
      manifest: {
        version: 4,
        name: 'Emerald Harbor',
        seed: 'emerald-01',
        preset: 'coastal-bay',
        biome: 'boreal',
        seaLevel: 4,
        erosionStrength: 0.8,
        resolution: res,
        resourceResolution: 32,
        waterResolution: 32,
        minElevation: MIN_ELEVATION_METERS,
        maxElevation: MAX_ELEVATION_METERS,
        waterSources: [{ x: 100, z: -900, radius: 150, targetLevel: 32, strength: 0.75 }],
        savedAt: '2026-12-05T16:00:00.000Z',
      },
      heights,
      resources,
      waterData,
      packedTrees,
      roadGraph: roadGraph.serialize(),
      zones: {
        entries: [
          [16, 24, 'office'],
          [-32, 48, 'res-low'],
        ],
      },
      ploppables: [
        { id: 1, typeId: 'observation-tower', x: 80, y: 20, z: -40, yaw: 0.785 },
        { id: 2, typeId: 'wind-turbine', x: -240, y: 95, z: -500, yaw: 0 },
      ],
    });

    const decoded = await deserializeCsMap(bytes);

    expect(decoded.manifest.name).toBe('Emerald Harbor');
    expect(decoded.manifest.biome).toBe('boreal');
    expect(decoded.manifest.seaLevel).toBe(4);
    expect(decoded.manifest.waterSources).toHaveLength(1);
    expect(decoded.manifest.waterSources[0]!.targetLevel).toBe(32);

    // 16-bit height quantization accuracy (< 1cm across 576m range)
    let maxHeightErr = 0;
    for (let i = 0; i < heights.length; i++) {
      const err = Math.abs(decoded.mapData.heights[i]! - heights[i]!);
      if (err > maxHeightErr) maxHeightErr = err;
    }
    expect(maxHeightErr).toBeLessThan(0.02);

    expect(decoded.mapData.resources[0]).toBe(200);
    expect(decoded.mapData.resources[3]).toBe(45);
    expect(decoded.mapData.waterData[0]).toBeCloseTo(12.5, 4);
    expect(decoded.mapData.waterData[3]).toBeCloseTo(-0.85, 4);
    expect(decoded.packedTrees.length).toBe(10);
    expect(decoded.packedTrees[0]).toBeCloseTo(120.5, 3);
    expect(decoded.packedTrees[9]).toBe(2);
    expect(decoded.roadGraph).not.toBeNull();
    expect(decoded.roadGraph!.nodes).toHaveLength(2);
    expect(decoded.roadGraph!.segments).toHaveLength(1);
    expect(decoded.roadGraph!.segments[0]!.roadTypeId).toBe('highway-3');
    expect(decoded.roadGraph!.segments[0]!.mode).toBe('bridge');
    expect(decoded.zones).not.toBeNull();
    expect(decoded.zones!.entries).toHaveLength(2);
    expect(decoded.zones!.entries[0]![2]).toBe('office');
    expect(decoded.ploppables).toHaveLength(2);
    expect(decoded.ploppables[0]!.typeId).toBe('observation-tower');
    expect(decoded.ploppables[1]!.typeId).toBe('wind-turbine');
  });
});
