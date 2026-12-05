import { describe, expect, it } from 'vitest';
import {
  CELL_SIZE_METERS,
  MAP_HALF_SIZE_METERS,
  MAP_SIZE_METERS,
  MAP_TILES_PER_SIDE,
  STARTING_TILE,
  TILE_CELLS_PER_SIDE,
  TILE_SIZE_METERS,
  isInsidePlayableMap,
  tileIndexToWorldCenter,
  tileIndexToWorldOrigin,
  worldToTileCoords,
} from '../src/core/constants';

describe('world scale constants & coordinate transforms', () => {
  it('maintains Cities: Skylines cell/tile/map dimensional invariants', () => {
    expect(CELL_SIZE_METERS).toBe(8);
    expect(TILE_SIZE_METERS).toBe(CELL_SIZE_METERS * TILE_CELLS_PER_SIDE);
    expect(TILE_SIZE_METERS).toBe(1024);
    expect(MAP_SIZE_METERS).toBe(TILE_SIZE_METERS * MAP_TILES_PER_SIDE);
    expect(MAP_SIZE_METERS).toBe(5120);
    expect(MAP_HALF_SIZE_METERS).toBe(2560);
  });

  it('centers the starting tile (2, 2) around world origin (0, 0)', () => {
    const center = tileIndexToWorldCenter(STARTING_TILE.tx, STARTING_TILE.tz);
    expect(center.x).toBe(0);
    expect(center.z).toBe(0);

    const origin = tileIndexToWorldOrigin(STARTING_TILE.tx, STARTING_TILE.tz);
    expect(origin.x).toBe(-512);
    expect(origin.z).toBe(-512);
  });

  it('round-trips tile centers back to their integer tile coordinates', () => {
    for (let tx = 0; tx < MAP_TILES_PER_SIDE; tx++) {
      for (let tz = 0; tz < MAP_TILES_PER_SIDE; tz++) {
        const center = tileIndexToWorldCenter(tx, tz);
        expect(worldToTileCoords(center.x, center.z)).toEqual({ tx, tz });
        expect(isInsidePlayableMap(center.x, center.z)).toBe(true);
      }
    }
  });

  it('detects coordinates outside the playable 5x5 boundary', () => {
    expect(isInsidePlayableMap(MAP_HALF_SIZE_METERS, 0)).toBe(true);
    expect(isInsidePlayableMap(MAP_HALF_SIZE_METERS + 1, 0)).toBe(false);
    expect(isInsidePlayableMap(0, -MAP_HALF_SIZE_METERS - 10)).toBe(false);
  });
});
