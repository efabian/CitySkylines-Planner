export type PloppableTypeId =
  | 'wind-turbine'
  | 'central-park'
  | 'stadium'
  | 'observation-tower'
  | 'water-tower'
  | 'solar-farm';

export interface PloppableSpec {
  id: PloppableTypeId;
  label: string;
  shortLabel: string;
  category: 'power' | 'park' | 'landmark' | 'utility';
  footprintRadius: number; // collision & tree-clear radius in meters
  maxSlopeDeg: number;
  /** Positive Land Value radius in meters (0 if none) */
  landValueRadius: number;
  landValueBoost: number; // [0..1]
  /** Localized noise radius & intensity */
  noiseRadius: number;
  noiseIntensity: number;
  description: string;
}

export interface PloppableInstance {
  id: number;
  typeId: PloppableTypeId;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export const PLOPPABLE_SPECS: Record<PloppableTypeId, PloppableSpec> = {
  'wind-turbine': {
    id: 'wind-turbine',
    label: 'Wind Turbine',
    shortLabel: 'Wind',
    category: 'power',
    footprintRadius: 12,
    maxSlopeDeg: 28,
    landValueRadius: 0,
    landValueBoost: 0,
    noiseRadius: 140,
    noiseIntensity: 0.16,
    description: 'Animated clean-energy turbine (spins faster on mountain ridges)',
  },
  'central-park': {
    id: 'central-park',
    label: 'Central Plaza Park',
    shortLabel: 'Park',
    category: 'park',
    footprintRadius: 28,
    maxSlopeDeg: 18,
    landValueRadius: 380,
    landValueBoost: 0.42,
    noiseRadius: 0,
    noiseIntensity: 0,
    description: 'Lush plaza with reflection pool & cypress trees — major Land Value boost',
  },
  stadium: {
    id: 'stadium',
    label: 'Waterfront Stadium',
    shortLabel: 'Stadium',
    category: 'landmark',
    footprintRadius: 46,
    maxSlopeDeg: 15,
    landValueRadius: 440,
    landValueBoost: 0.34,
    noiseRadius: 260,
    noiseIntensity: 0.24,
    description: 'Open-air arena with glowing HDR night floodlights',
  },
  'observation-tower': {
    id: 'observation-tower',
    label: 'Sky Needle Tower',
    shortLabel: 'Sky Needle',
    category: 'landmark',
    footprintRadius: 24,
    maxSlopeDeg: 20,
    landValueRadius: 560,
    landValueBoost: 0.48,
    noiseRadius: 110,
    noiseIntensity: 0.08,
    description: '295m signature skyline landmark with glowing observation ring',
  },
  'water-tower': {
    id: 'water-tower',
    label: 'Water Tower',
    shortLabel: 'Water Twr',
    category: 'utility',
    footprintRadius: 14,
    maxSlopeDeg: 24,
    landValueRadius: 160,
    landValueBoost: 0.08,
    noiseRadius: 0,
    noiseIntensity: 0,
    description: 'Municipal elevated water reservoir tower',
  },
  'solar-farm': {
    id: 'solar-farm',
    label: 'Solar Array',
    shortLabel: 'Solar',
    category: 'power',
    footprintRadius: 30,
    maxSlopeDeg: 16,
    landValueRadius: 140,
    landValueBoost: 0.06,
    noiseRadius: 0,
    noiseIntensity: 0,
    description: 'Angled mirror-glass photovoltaic power array',
  },
};

export const PLOPPABLE_LIST: readonly PloppableSpec[] = [
  PLOPPABLE_SPECS['central-park'],
  PLOPPABLE_SPECS['observation-tower'],
  PLOPPABLE_SPECS.stadium,
  PLOPPABLE_SPECS['wind-turbine'],
  PLOPPABLE_SPECS['solar-farm'],
  PLOPPABLE_SPECS['water-tower'],
];
