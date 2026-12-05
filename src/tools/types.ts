import type { TreeSpeciesId } from '../buildings/foliageSystem';

export type EditorToolId = 'inspect' | 'terraform' | 'water-source' | 'resource' | 'foliage';
export type TerraformBrushId = 'raise' | 'lower' | 'level' | 'smooth' | 'slope';
export type ResourceBrushId = 'fertile' | 'forest' | 'ore' | 'oil';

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
}

export interface HoverTelemetry {
  active: boolean;
  x: number;
  z: number;
  elevation: number;
  slopeDeg: number;
  waterDepth: number;
}
