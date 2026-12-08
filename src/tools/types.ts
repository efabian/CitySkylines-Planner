import type { TreeSpeciesId } from '../buildings/foliageSystem';
import type { PloppableTypeId } from '../buildings/ploppables';
import type { RoadElevationMode, RoadTypeId } from '../network/roadTypes';
import type { SnapKind } from '../network/snapping';
import type { ZoneTypeId } from '../zoning/zoneTypes';

export type EditorToolId =
  | 'inspect'
  | 'terraform'
  | 'water-source'
  | 'resource'
  | 'foliage'
  | 'roads'
  | 'bulldoze'
  | 'zone'
  | 'plop';

export type TerraformBrushId = 'raise' | 'lower' | 'level' | 'smooth' | 'slope';
export type ResourceBrushId = 'fertile' | 'forest' | 'ore' | 'oil';
export type RoadDrawMode = 'straight' | 'curve' | 'freeform' | 'upgrade';
export type ZonePaintMode = 'brush' | 'fill';

export interface ToolSettings {
  activeTool: EditorToolId;
  terraformBrush: TerraformBrushId;
  resourceBrush: ResourceBrushId;
  resourceErase: boolean;
  foliageErase: boolean;
  foliageSpecies: TreeSpeciesId | 'auto';
  brushRadius: number; // meters [25..380]
  brushStrength: number; // [0.1..1.0]
  waterSourceRadius: number; // meters [60..280]
  waterSourceHeadMeters: number; // target elevation above ground [+4..+35]
  roadTypeId: RoadTypeId;
  roadDrawMode: RoadDrawMode;
  roadElevationOffset: number; // meters [-12..+24] in 3m increments
  roadSnapping: boolean;
  zoneTypeId: ZoneTypeId;
  zonePaintMode: ZonePaintMode;
  ploppableTypeId: PloppableTypeId;
  ploppableYawRad: number;
}

export interface HoverTelemetry {
  active: boolean;
  x: number;
  z: number;
  elevation: number;
  slopeDeg: number;
  waterDepth: number;
}

export interface RoadDraftTelemetry {
  active: boolean;
  valid: boolean;
  reason: string | null;
  lengthMeters: number;
  cells: number;
  mode: RoadElevationMode;
  elevationOffset: number;
  snapKind: SnapKind;
  stepHint: string;
}
