/**
 * Authoritative world-scale constants for the Cities: Skylines-inspired map.
 * Coordinate system: Right-handed, Y-up (+X East, +Y Up, +Z South), 1 unit = 1 meter.
 */

export const CELL_SIZE_METERS = 8;
export const TILE_CELLS_PER_SIDE = 128;
export const TILE_SIZE_METERS = CELL_SIZE_METERS * TILE_CELLS_PER_SIDE; // 1024m

export const MAP_TILES_PER_SIDE = 5;
export const MAP_TOTAL_TILES = MAP_TILES_PER_SIDE * MAP_TILES_PER_SIDE; // 25 tiles
export const MAP_SIZE_METERS = TILE_SIZE_METERS * MAP_TILES_PER_SIDE; // 5120m
export const MAP_HALF_SIZE_METERS = MAP_SIZE_METERS / 2; // 2560m

export const HORIZON_SIZE_METERS = MAP_SIZE_METERS * 2; // 10240m
export const HORIZON_HALF_SIZE_METERS = HORIZON_SIZE_METERS / 2; // 5120m

export const MIN_ELEVATION_METERS = -64;
export const MAX_ELEVATION_METERS = 512;
export const DEFAULT_SEA_LEVEL_METERS = 0;

export const TERRAIN_CHUNKS_PER_SIDE = 16;
export const TERRAIN_CHUNK_SIZE_METERS = MAP_SIZE_METERS / TERRAIN_CHUNKS_PER_SIDE; // 320m
export const HEIGHTFIELD_RESOLUTION = 1025; // 5m vertex spacing across 5120m

export const STARTING_TILE = {
  tx: Math.floor(MAP_TILES_PER_SIDE / 2), // 2
  tz: Math.floor(MAP_TILES_PER_SIDE / 2), // 2
} as const;

export const CAMERA_CONFIG = {
  fovDeg: 50,
  nearMin: 1.0,
  nearMax: 16.0,
  far: 18000,
  minDistance: 18,
  maxDistance: 3800,
  defaultDistance: 1350,
  minPitchDeg: 12,
  maxPitchDeg: 85,
  defaultPitchDeg: 38,
  defaultYawDeg: 35,
  minGroundClearance: 4,
  dampingLambda: 11,
  zoomSensitivity: 0.0014,
  orbitSensitivity: 0.0045,
  keyPanSpeedFactor: 0.85,
  keyOrbitSpeedRad: 1.4,
  panMarginMeters: 400,
} as const;

export interface TileCoords {
  tx: number;
  tz: number;
}

export interface WorldPoint2D {
  x: number;
  z: number;
}

/**
 * Converts a tile index (0..MAP_TILES_PER_SIDE-1) to its northwest corner in world meters.
 */
export function tileIndexToWorldOrigin(tx: number, tz: number): WorldPoint2D {
  return {
    x: -MAP_HALF_SIZE_METERS + tx * TILE_SIZE_METERS,
    z: -MAP_HALF_SIZE_METERS + tz * TILE_SIZE_METERS,
  };
}

/**
 * Converts a tile index to its center point in world meters.
 */
export function tileIndexToWorldCenter(tx: number, tz: number): WorldPoint2D {
  const origin = tileIndexToWorldOrigin(tx, tz);
  return {
    x: origin.x + TILE_SIZE_METERS * 0.5,
    z: origin.z + TILE_SIZE_METERS * 0.5,
  };
}

/**
 * Converts world (x, z) meters to integer tile indices.
 * May return values outside [0, MAP_TILES_PER_SIDE - 1] if outside the playable area.
 */
export function worldToTileCoords(x: number, z: number): TileCoords {
  return {
    tx: Math.floor((x + MAP_HALF_SIZE_METERS) / TILE_SIZE_METERS),
    tz: Math.floor((z + MAP_HALF_SIZE_METERS) / TILE_SIZE_METERS),
  };
}

/**
 * Returns true if world (x, z) lies inside the playable 5x5 tile boundary.
 */
export function isInsidePlayableMap(x: number, z: number): boolean {
  return (
    x >= -MAP_HALF_SIZE_METERS &&
    x <= MAP_HALF_SIZE_METERS &&
    z >= -MAP_HALF_SIZE_METERS &&
    z <= MAP_HALF_SIZE_METERS
  );
}
