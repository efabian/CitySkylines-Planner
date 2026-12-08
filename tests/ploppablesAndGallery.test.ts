import { describe, expect, it } from 'vitest';
import { PLOPPABLE_SPECS, type PloppableInstance } from '../src/buildings/ploppables';
import { BIOMES } from '../src/map/biomes';
import { SHOWCASE_GALLERY } from '../src/map/galleryPresets';
import { Heightfield } from '../src/map/heightfield';
import { MAP_PRESETS } from '../src/map/types';
import { RoadGraph } from '../src/network/roadGraph';
import { computeCitySimFields, SIM_FIELD_RESOLUTION } from '../src/sim/citySim';
import { ZoneGrid } from '../src/zoning/zoneGrid';

describe('Phase 6 Ploppable Landmarks, Land Value Boosts & Showcase Gallery', () => {
  it('boosts surrounding Land Value when Central Park and Sky Needle are placed', () => {
    const hf = new Heightfield(new Float32Array(65 * 65).fill(20), 65);
    const waterData = new Float32Array(32 * 32 * 4);
    const graph = new RoadGraph();
    const zoneGrid = new ZoneGrid();

    const baseline = computeCitySimFields(hf, waterData, 32, 0, graph, zoneGrid, []);

    const ploppables: PloppableInstance[] = [
      { id: 1, typeId: 'central-park', x: 0, y: 20, z: 0, yaw: 0 },
      { id: 2, typeId: 'observation-tower', x: 180, y: 20, z: 0, yaw: 0 },
      { id: 3, typeId: 'wind-turbine', x: -300, y: 20, z: 0, yaw: 0 },
    ];

    const boosted = computeCitySimFields(hf, waterData, 32, 0, graph, zoneGrid, ploppables);

    const midCell =
      (Math.floor(SIM_FIELD_RESOLUTION / 2) * SIM_FIELD_RESOLUTION +
        Math.floor(SIM_FIELD_RESOLUTION / 2)) *
      4;

    expect(boosted.fieldBuffer[midCell]!).toBeGreaterThan(baseline.fieldBuffer[midCell]! + 40);
    expect(boosted.metrics.averageLandValue).toBeGreaterThanOrEqual(
      baseline.metrics.averageLandValue,
    );
  });

  it('validates all curated Showcase Gallery presets reference valid biomes, presets & landmarks', () => {
    const validPresetIds = new Set(MAP_PRESETS.map((p) => p.id));
    expect(SHOWCASE_GALLERY.length).toBeGreaterThanOrEqual(4);

    for (const item of SHOWCASE_GALLERY) {
      expect(validPresetIds.has(item.preset)).toBe(true);
      expect(BIOMES[item.biome]).toBeDefined();
      expect(item.timeOfDayHours).toBeGreaterThanOrEqual(0);
      expect(item.timeOfDayHours).toBeLessThanOrEqual(24);
      for (const landmarkId of item.signatureLandmarks) {
        expect(PLOPPABLE_SPECS[landmarkId]).toBeDefined();
      }
    }
  });
});
