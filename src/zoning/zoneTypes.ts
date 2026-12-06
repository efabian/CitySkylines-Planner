export type ZoneTypeId =
  | 'none'
  | 'res-low'
  | 'res-high'
  | 'com-low'
  | 'com-high'
  | 'industrial'
  | 'office';

export interface ZoneTypeSpec {
  id: ZoneTypeId;
  label: string;
  shortLabel: string;
  colorHex: string;
  rgb: readonly [number, number, number]; // linear-ish UI/shader color [0..1]
  minHeightMeters: number;
  maxHeightMeters: number;
  minLotWidth: number;
  maxLotWidth: number;
  minLotDepth: number;
  maxLotDepth: number;
}

export const ZONE_TYPES: Record<ZoneTypeId, ZoneTypeSpec> = {
  none: {
    id: 'none',
    label: 'Unzoned',
    shortLabel: 'Clear',
    colorHex: '#cbd5e1',
    rgb: [0.8, 0.84, 0.88],
    minHeightMeters: 0,
    maxHeightMeters: 0,
    minLotWidth: 1,
    maxLotWidth: 1,
    minLotDepth: 1,
    maxLotDepth: 1,
  },
  'res-low': {
    id: 'res-low',
    label: 'Low Residential',
    shortLabel: 'Res Low',
    colorHex: '#4ade80',
    rgb: [0.29, 0.87, 0.5],
    minHeightMeters: 6,
    maxHeightMeters: 12,
    minLotWidth: 1,
    maxLotWidth: 3,
    minLotDepth: 2,
    maxLotDepth: 3,
  },
  'res-high': {
    id: 'res-high',
    label: 'High Residential',
    shortLabel: 'Res High',
    colorHex: '#15803d',
    rgb: [0.09, 0.56, 0.27],
    minHeightMeters: 28,
    maxHeightMeters: 96,
    minLotWidth: 2,
    maxLotWidth: 4,
    minLotDepth: 2,
    maxLotDepth: 4,
  },
  'com-low': {
    id: 'com-low',
    label: 'Low Commercial',
    shortLabel: 'Com Low',
    colorHex: '#38bdf8',
    rgb: [0.22, 0.74, 0.97],
    minHeightMeters: 8,
    maxHeightMeters: 18,
    minLotWidth: 2,
    maxLotWidth: 3,
    minLotDepth: 2,
    maxLotDepth: 3,
  },
  'com-high': {
    id: 'com-high',
    label: 'High Commercial',
    shortLabel: 'Com High',
    colorHex: '#2563eb',
    rgb: [0.15, 0.39, 0.92],
    minHeightMeters: 42,
    maxHeightMeters: 165,
    minLotWidth: 2,
    maxLotWidth: 4,
    minLotDepth: 2,
    maxLotDepth: 4,
  },
  industrial: {
    id: 'industrial',
    label: 'Industrial',
    shortLabel: 'Industry',
    colorHex: '#f59e0b',
    rgb: [0.96, 0.62, 0.04],
    minHeightMeters: 10,
    maxHeightMeters: 24,
    minLotWidth: 2,
    maxLotWidth: 4,
    minLotDepth: 2,
    maxLotDepth: 4,
  },
  office: {
    id: 'office',
    label: 'Office Skyline',
    shortLabel: 'Office',
    colorHex: '#06b6d4',
    rgb: [0.02, 0.71, 0.83],
    minHeightMeters: 58,
    maxHeightMeters: 245,
    minLotWidth: 2,
    maxLotWidth: 4,
    minLotDepth: 2,
    maxLotDepth: 4,
  },
};

export const PAINTABLE_ZONE_LIST: readonly ZoneTypeSpec[] = [
  ZONE_TYPES['res-low'],
  ZONE_TYPES['res-high'],
  ZONE_TYPES['com-low'],
  ZONE_TYPES['com-high'],
  ZONE_TYPES.office,
  ZONE_TYPES.industrial,
];
