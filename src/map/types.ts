export type MapPresetId = 'coastal-bay' | 'alpine-valley' | 'archipelago' | 'twin-rivers';
export type BiomeId = 'temperate' | 'boreal' | 'tropical' | 'desert';
export type InfoViewMode =
  | 'none'
  | 'contours'
  | 'elevation'
  | 'resources'
  | 'water-flow'
  | 'slope'
  | 'zoning'
  | 'traffic'
  | 'land-value'
  | 'noise';

export interface MapPresetInfo {
  id: MapPresetId;
  label: string;
  description: string;
}

export const MAP_PRESETS: readonly MapPresetInfo[] = [
  {
    id: 'coastal-bay',
    label: 'Coastal Bay',
    description: 'Sheltered harbor bay, fertile floodplain, meandering river & northern mountain range',
  },
  {
    id: 'alpine-valley',
    label: 'Alpine Valley',
    description: 'Snow-capped peaks framing a dramatic glacial river corridor',
  },
  {
    id: 'archipelago',
    label: 'Archipelago',
    description: 'Scenic terraced islands divided by navigable coastal channels',
  },
  {
    id: 'twin-rivers',
    label: 'Twin Rivers',
    description: 'Two highland rivers converging into a wide central valley and bay',
  },
];

export interface WaterSourceSpec {
  /** World X coordinate in meters */
  x: number;
  /** World Z coordinate in meters */
  z: number;
  /** Emitter radius in meters */
  radius: number;
  /** Target absolute water elevation in meters */
  targetLevel: number;
  /** Flow equilibration rate [0..1] */
  strength: number;
}

export interface MapGenConfig {
  seed: string;
  preset: MapPresetId;
  biome: BiomeId;
  seaLevel: number;
  /** 0 = off, 1 = full hydraulic & thermal erosion */
  erosionStrength: number;
}

export interface MapStats {
  minElevation: number;
  maxElevation: number;
  waterCoveragePct: number;
  buildablePct: number;
  generationMs: number;
}

export interface GeneratedMapData {
  resolution: number;
  waterResolution: number;
  resourceResolution: number;
  seaLevel: number;
  heights: Float32Array;
  normalSplat: Uint8Array;
  resources: Uint8Array;
  /** Packed RGBA Float32Array: [surfaceY, depth, velX, velZ] */
  waterData: Float32Array;
  waterSources: WaterSourceSpec[];
  stats: MapStats;
}
