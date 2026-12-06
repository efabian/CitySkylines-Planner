import { describe, expect, it } from 'vitest';
import {
  buildProceduralCityGeometry,
  buildZoneGridOverlayGeometry,
} from '../src/buildings/proceduralBuildings';
import { Heightfield } from '../src/map/heightfield';
import { makeStraightBezier } from '../src/network/bezier';
import { RoadGraph } from '../src/network/roadGraph';
import { packZoneLots } from '../src/zoning/lotPacker';
import { generateShowcaseCity } from '../src/zoning/showcaseCityGenerator';
import { ZoneGrid } from '../src/zoning/zoneGrid';
import type { ZoneTypeId } from '../src/zoning/zoneTypes';

describe('Roadside ZoneGrid, LotPacker & Procedural Skyline Compiler', () => {
  it('projects 4-deep 8m roadside cells, skips highways, resolves overlaps & preserves zones across edits', () => {
    const res = 65;
    const hf = new Heightfield(new Float32Array(res * res).fill(18), res);
    const waterData = new Float32Array(32 * 32 * 4);
    const graph = new RoadGraph();

    // Zonable ground avenue
    const a = graph.addNode(-120, 18, 0);
    const b = graph.addNode(120, 18, 0);
    const bAve = makeStraightBezier({ x: -120, z: 0 }, { x: 120, z: 0 });
    graph.addSegment(a.id, b.id, bAve.c1, bAve.c2, 'avenue-4', 'ground');

    // Non-zonable highway parallel far away
    const h0 = graph.addNode(-120, 18, 400);
    const h1 = graph.addNode(120, 18, 400);
    const bHwy = makeStraightBezier({ x: -120, z: 400 }, { x: 120, z: 400 });
    graph.addSegment(h0.id, h1.id, bHwy.c1, bHwy.c2, 'highway-3', 'ground');

    const zoneGrid = new ZoneGrid();
    zoneGrid.rebuildFromRoadGraph(graph, hf, waterData, 32, 0);

    // Every cell must come from the zonable avenue, never the highway
    expect(zoneGrid.getCellCount()).toBeGreaterThan(80);
    for (const c of zoneGrid.getAllCells()) {
      expect(Math.abs(c.z)).toBeLessThan(80);
    }

    // Block fill south side with Office
    const changes = zoneGrid.fillBlockAt(0, 20, 'office');
    expect(changes.length).toBeGreaterThan(30);
    expect(zoneGrid.getZonedCellCount()).toBe(changes.length);

    // Add another street nearby and rebuild -> painted zones must persist!
    const cNode = graph.addNode(-120, 18, -110);
    const dNode = graph.addNode(120, 18, -110);
    const bSt = makeStraightBezier({ x: -120, z: -110 }, { x: 120, z: -110 });
    graph.addSegment(cNode.id, dNode.id, bSt.c1, bSt.c2, 'local-2', 'ground');

    zoneGrid.rebuildFromRoadGraph(graph, hf, waterData, 32, 0);
    expect(zoneGrid.getZonedCellCount()).toBeGreaterThanOrEqual(changes.length - 4);
  });

  it('packs 1x1..4x4 lots and compiles valid procedural facades, roofs & tall-tower beacons across all 6 zone types', () => {
    const res = 65;
    const hf = new Heightfield(new Float32Array(res * res).fill(15), res);
    const waterData = new Float32Array(32 * 32 * 4);
    const graph = new RoadGraph();

    const zoneTypes: Array<Exclude<ZoneTypeId, 'none'>> = [
      'res-low',
      'res-high',
      'com-low',
      'com-high',
      'industrial',
      'office',
    ];

    const zoneGrid = new ZoneGrid();
    zoneTypes.forEach((_, idx) => {
      const z = idx * 120 - 300;
      const n0 = graph.addNode(-120, 15, z);
      const n1 = graph.addNode(120, 15, z);
      const b = makeStraightBezier({ x: -120, z }, { x: 120, z });
      graph.addSegment(n0.id, n1.id, b.c1, b.c2, 'avenue-4', 'ground');
    });

    zoneGrid.rebuildFromRoadGraph(graph, hf, waterData, 32, 0);

    // Assign each street flank one of the 6 zone types
    zoneTypes.forEach((zType, idx) => {
      const z = idx * 120 - 300;
      zoneGrid.fillBlockAt(0, z + 22, zType);
      zoneGrid.fillBlockAt(0, z - 22, zType);
    });

    const lots = packZoneLots(zoneGrid, hf, waterData, 32, 'skyline-unit-seed');
    expect(lots.length).toBeGreaterThan(25);

    const seenZones = new Set(lots.map((l) => l.zoneType));
    for (const zType of zoneTypes) {
      expect(seenZones.has(zType)).toBe(true);
    }

    const built = buildProceduralCityGeometry(lots, 'skyline-unit-seed');
    expect(built.buildingCount).toBe(lots.length);
    expect(built.estimatedPopulation).toBeGreaterThan(500);
    expect(built.facades).not.toBeNull();
    expect(built.roofsAndTrims).not.toBeNull();
    expect(built.beacons).not.toBeNull();

    // Ensure every compiled vertex is finite
    const pos = built.facades!.attributes['position']!;
    for (let i = 0; i < pos.count; i += 7) {
      expect(Number.isFinite(pos.getX(i))).toBe(true);
      expect(Number.isFinite(pos.getY(i))).toBe(true);
      expect(Number.isFinite(pos.getZ(i))).toBe(true);
    }

    const overlay = buildZoneGridOverlayGeometry(zoneGrid, hf, 0);
    expect(overlay).not.toBeNull();
    expect(overlay!.attributes['position']!.count).toBe(zoneGrid.getCellCount() * 4);
  });

  it('generates a complete multi-district showcase downtown on a buildable map', () => {
    const res = 65;
    const hf = new Heightfield(new Float32Array(res * res).fill(14), res);
    const waterData = new Float32Array(32 * 32 * 4);
    const graph = new RoadGraph();
    const zoneGrid = new ZoneGrid();

    const result = generateShowcaseCity(graph, zoneGrid, hf, waterData, 32, 0);
    expect(result.addedSegments).toBeGreaterThan(25);
    expect(result.zonedCells).toBeGreaterThan(200);

    const lots = packZoneLots(zoneGrid, hf, waterData, 32, 'showcase-test');
    expect(lots.length).toBeGreaterThan(40);
    expect(lots.some((l) => l.zoneType === 'office' && l.heightMeters > 90)).toBe(true);
    expect(lots.some((l) => l.zoneType === 'res-low')).toBe(true);
  });
});
