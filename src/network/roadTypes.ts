export type RoadTypeId =
  | 'local-2'
  | 'avenue-4'
  | 'boulevard-6'
  | 'highway-3'
  | 'ramp-1'
  | 'rail-2';

export type RoadElevationMode = 'ground' | 'bridge' | 'tunnel';

export interface RoadTypeSpec {
  id: RoadTypeId;
  label: string;
  shortLabel: string;
  category: 'street' | 'arterial' | 'highway' | 'rail';
  totalWidth: number; // meters including curbs/sidewalks/shoulders
  asphaltWidth: number;
  sidewalkWidth: number;
  medianWidth: number;
  lanes: number;
  oneWay: boolean;
  zonable: boolean;
  hasCrosswalks: boolean;
  hasStreetlights: boolean;
  maxGradeRatio: number; // e.g., 0.14 = 14% slope
  speedLimitKmh: number;
  accentHex: string;
}

export const ROAD_TYPES: Record<RoadTypeId, RoadTypeSpec> = {
  'local-2': {
    id: 'local-2',
    label: '2-Lane Street',
    shortLabel: '2L Street',
    category: 'street',
    totalWidth: 16,
    asphaltWidth: 10.4,
    sidewalkWidth: 2.8,
    medianWidth: 0,
    lanes: 2,
    oneWay: false,
    zonable: true,
    hasCrosswalks: true,
    hasStreetlights: true,
    maxGradeRatio: 0.15,
    speedLimitKmh: 40,
    accentHex: '#94a3b8',
  },
  'avenue-4': {
    id: 'avenue-4',
    label: '4-Lane Avenue',
    shortLabel: '4L Avenue',
    category: 'arterial',
    totalWidth: 24,
    asphaltWidth: 18.4,
    sidewalkWidth: 2.8,
    medianWidth: 2.2,
    lanes: 4,
    oneWay: false,
    zonable: true,
    hasCrosswalks: true,
    hasStreetlights: true,
    maxGradeRatio: 0.13,
    speedLimitKmh: 60,
    accentHex: '#38bdf8',
  },
  'boulevard-6': {
    id: 'boulevard-6',
    label: '6-Lane Boulevard',
    shortLabel: '6L Blvd',
    category: 'arterial',
    totalWidth: 32,
    asphaltWidth: 26.4,
    sidewalkWidth: 2.8,
    medianWidth: 2.6,
    lanes: 6,
    oneWay: false,
    zonable: true,
    hasCrosswalks: true,
    hasStreetlights: true,
    maxGradeRatio: 0.12,
    speedLimitKmh: 70,
    accentHex: '#60a5fa',
  },
  'highway-3': {
    id: 'highway-3',
    label: '3-Lane Highway',
    shortLabel: 'Highway',
    category: 'highway',
    totalWidth: 18,
    asphaltWidth: 14.8,
    sidewalkWidth: 1.6,
    medianWidth: 0,
    lanes: 3,
    oneWay: true,
    zonable: false,
    hasCrosswalks: false,
    hasStreetlights: true,
    maxGradeRatio: 0.11,
    speedLimitKmh: 100,
    accentHex: '#f59e0b',
  },
  'ramp-1': {
    id: 'ramp-1',
    label: 'Highway Ramp',
    shortLabel: 'Off-Ramp',
    category: 'highway',
    totalWidth: 10,
    asphaltWidth: 7.6,
    sidewalkWidth: 1.2,
    medianWidth: 0,
    lanes: 1,
    oneWay: true,
    zonable: false,
    hasCrosswalks: false,
    hasStreetlights: false,
    maxGradeRatio: 0.13,
    speedLimitKmh: 70,
    accentHex: '#fbbf24',
  },
  'rail-2': {
    id: 'rail-2',
    label: '2-Track Rail',
    shortLabel: 'Rail',
    category: 'rail',
    totalWidth: 12,
    asphaltWidth: 9.6,
    sidewalkWidth: 1.2,
    medianWidth: 0,
    lanes: 2,
    oneWay: false,
    zonable: false,
    hasCrosswalks: false,
    hasStreetlights: false,
    maxGradeRatio: 0.08,
    speedLimitKmh: 120,
    accentHex: '#a78bfa',
  },
};

export const ROAD_TYPE_LIST: readonly RoadTypeSpec[] = [
  ROAD_TYPES['local-2'],
  ROAD_TYPES['avenue-4'],
  ROAD_TYPES['boulevard-6'],
  ROAD_TYPES['highway-3'],
  ROAD_TYPES['ramp-1'],
  ROAD_TYPES['rail-2'],
];
