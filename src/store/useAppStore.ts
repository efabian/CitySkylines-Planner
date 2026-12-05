import { create } from 'zustand';
import type { TreeSpeciesId } from '../buildings/foliageSystem';
import type { CommandStackSnapshot } from '../core/commandStack';
import { CAMERA_CONFIG, DEFAULT_SEA_LEVEL_METERS, STARTING_TILE } from '../core/constants';
import type {
  CameraTelemetry,
  GenerationProgress,
  RenderStats,
  WorkerStatus,
} from '../core/types';
import type { BiomeId, InfoViewMode, MapPresetId, MapStats } from '../map/types';
import type {
  EditorToolId,
  HoverTelemetry,
  ResourceBrushId,
  TerraformBrushId,
  ToolSettings,
} from '../tools/types';

export type TimeSpeed = 1 | 2 | 4;

interface AppState {
  // Map generation & visual controls
  worldSeed: string;
  mapPreset: MapPresetId;
  biome: BiomeId;
  seaLevel: number;
  erosionStrength: number;
  infoViewMode: InfoViewMode;
  showContours: boolean;
  showTileGrid: boolean;
  showTrees: boolean;

  // Phase 2 Editor Tools & Undo/Redo
  toolSettings: ToolSettings;
  hoverTelemetry: HoverTelemetry;
  history: CommandStackSnapshot;
  waterSourceCount: number;
  treeCount: number;
  visibleTrees: number;
  hasLocalSave: boolean;
  lastSavedAt: string | null;

  // Generation status & map metadata
  isGenerating: boolean;
  generationProgress: GenerationProgress | null;
  mapStats: MapStats | null;
  mapNotice: string | null;

  // Atmosphere & HUD toggles
  timeOfDayHours: number;
  isTimePlaying: boolean;
  timeSpeed: TimeSpeed;
  showDebugPanel: boolean;
  showMapPanel: boolean;
  hudHidden: boolean;
  contextError: string | null;

  // Telemetry
  visibleChunks: number;
  renderStats: RenderStats;
  cameraTelemetry: CameraTelemetry;
  workerStatus: WorkerStatus;

  // Actions
  setWorldSeed: (seed: string) => void;
  setMapPreset: (preset: MapPresetId) => void;
  setBiome: (biome: BiomeId) => void;
  setSeaLevel: (seaLevel: number) => void;
  setErosionStrength: (strength: number) => void;
  setInfoViewMode: (mode: InfoViewMode) => void;
  toggleContours: () => void;
  toggleTileGrid: () => void;
  toggleTrees: () => void;

  setActiveTool: (tool: EditorToolId) => void;
  setTerraformBrush: (brush: TerraformBrushId) => void;
  setResourceBrush: (brush: ResourceBrushId) => void;
  setResourceErase: (erase: boolean) => void;
  setFoliageErase: (erase: boolean) => void;
  setFoliageSpecies: (species: TreeSpeciesId | 'auto') => void;
  setBrushRadius: (radius: number) => void;
  setBrushStrength: (strength: number) => void;
  setWaterSourceRadius: (radius: number) => void;
  setWaterSourceHeadMeters: (head: number) => void;
  setHoverTelemetry: (hover: HoverTelemetry) => void;
  setHistory: (snapshot: CommandStackSnapshot) => void;
  setWaterSourceCount: (count: number) => void;
  setTreeCount: (count: number) => void;
  setLocalSaveInfo: (hasSave: boolean, savedAt: string | null) => void;

  setGenerationState: (
    isGenerating: boolean,
    progress?: GenerationProgress | null,
    notice?: string | null,
  ) => void;
  setMapStats: (stats: MapStats) => void;
  setMapNotice: (notice: string | null) => void;

  setTimeOfDayHours: (hours: number) => void;
  toggleTimePlaying: () => void;
  setTimeSpeed: (speed: TimeSpeed) => void;
  toggleDebugPanel: () => void;
  toggleMapPanel: () => void;
  toggleHudHidden: () => void;
  setContextError: (error: string | null) => void;
  updateTelemetry: (
    stats: RenderStats,
    camera: CameraTelemetry,
    visibleChunks: number,
    treeCount: number,
    visibleTrees: number,
  ) => void;
  setWorkerStatus: (patch: Partial<WorkerStatus>) => void;
}

export const INITIAL_TOOL_SETTINGS: ToolSettings = {
  activeTool: 'inspect',
  terraformBrush: 'raise',
  resourceBrush: 'fertile',
  resourceErase: false,
  foliageErase: false,
  foliageSpecies: 'auto',
  brushRadius: 110,
  brushStrength: 0.55,
  waterSourceRadius: 140,
  waterSourceHeadMeters: 16,
};

export const useAppStore = create<AppState>()((set) => ({
  worldSeed: 'skylines-bay-01',
  mapPreset: 'coastal-bay',
  biome: 'temperate',
  seaLevel: DEFAULT_SEA_LEVEL_METERS,
  erosionStrength: 1.0,
  infoViewMode: 'none',
  showContours: false,
  showTileGrid: true,
  showTrees: true,

  toolSettings: { ...INITIAL_TOOL_SETTINGS },
  hoverTelemetry: {
    active: false,
    x: 0,
    z: 0,
    elevation: 0,
    slopeDeg: 0,
    waterDepth: 0,
  },
  history: {
    canUndo: false,
    canRedo: false,
    undoLabel: null,
    redoLabel: null,
    undoCount: 0,
    redoCount: 0,
  },
  waterSourceCount: 0,
  treeCount: 0,
  visibleTrees: 0,
  hasLocalSave: false,
  lastSavedAt: null,

  isGenerating: true,
  generationProgress: {
    stage: 'terrain',
    label: 'Initializing terrain worker...',
    percent: 10,
  },
  mapStats: null,
  mapNotice: null,

  timeOfDayHours: 16.4,
  isTimePlaying: false,
  timeSpeed: 1,
  showDebugPanel: true,
  showMapPanel: true,
  hudHidden: false,
  contextError: null,

  visibleChunks: 0,
  renderStats: {
    fps: 0,
    frameTimeMs: 0,
    drawCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    rendererLabel: 'Initializing WebGL2...',
  },

  cameraTelemetry: {
    targetX: 0,
    targetZ: 0,
    distance: CAMERA_CONFIG.defaultDistance,
    altitude: Math.round(
      CAMERA_CONFIG.defaultDistance * Math.sin((CAMERA_CONFIG.defaultPitchDeg * Math.PI) / 180),
    ),
    yawDeg: CAMERA_CONFIG.defaultYawDeg,
    pitchDeg: CAMERA_CONFIG.defaultPitchDeg,
    activeTileX: STARTING_TILE.tx,
    activeTileZ: STARTING_TILE.tz,
    insidePlayable: true,
  },

  workerStatus: {
    state: 'connecting',
    latencyMs: 0,
    tickCount: 0,
    seed: 'skylines-bay-01',
    lastHeartbeatAt: null,
    errorMessage: null,
  },

  setWorldSeed: (worldSeed) => set({ worldSeed }),
  setMapPreset: (mapPreset) => set({ mapPreset }),
  setBiome: (biome) => set({ biome }),
  setSeaLevel: (seaLevel) => set({ seaLevel }),
  setErosionStrength: (erosionStrength) => set({ erosionStrength }),
  setInfoViewMode: (infoViewMode) => set({ infoViewMode }),
  toggleContours: () => set((s) => ({ showContours: !s.showContours })),
  toggleTileGrid: () => set((s) => ({ showTileGrid: !s.showTileGrid })),
  toggleTrees: () => set((s) => ({ showTrees: !s.showTrees })),

  setActiveTool: (activeTool) =>
    set((s) => ({
      toolSettings: { ...s.toolSettings, activeTool },
      // Automatically show Resources overlay when picking Resource brush for clarity
      infoViewMode:
        activeTool === 'resource' && s.infoViewMode === 'none' ? 'resources' : s.infoViewMode,
      // Automatically reveal subtle contours while terraforming
      showContours: activeTool === 'terraform' ? true : s.showContours,
    })),
  setTerraformBrush: (terraformBrush) =>
    set((s) => ({ toolSettings: { ...s.toolSettings, terraformBrush } })),
  setResourceBrush: (resourceBrush) =>
    set((s) => ({ toolSettings: { ...s.toolSettings, resourceBrush } })),
  setResourceErase: (resourceErase) =>
    set((s) => ({ toolSettings: { ...s.toolSettings, resourceErase } })),
  setFoliageErase: (foliageErase) =>
    set((s) => ({ toolSettings: { ...s.toolSettings, foliageErase } })),
  setFoliageSpecies: (foliageSpecies) =>
    set((s) => ({ toolSettings: { ...s.toolSettings, foliageSpecies } })),
  setBrushRadius: (brushRadius) =>
    set((s) => ({
      toolSettings: {
        ...s.toolSettings,
        brushRadius: Math.max(25, Math.min(380, Math.round(brushRadius))),
      },
    })),
  setBrushStrength: (brushStrength) =>
    set((s) => ({
      toolSettings: {
        ...s.toolSettings,
        brushStrength: Math.max(0.1, Math.min(1, brushStrength)),
      },
    })),
  setWaterSourceRadius: (waterSourceRadius) =>
    set((s) => ({
      toolSettings: {
        ...s.toolSettings,
        waterSourceRadius: Math.max(60, Math.min(280, Math.round(waterSourceRadius))),
      },
    })),
  setWaterSourceHeadMeters: (waterSourceHeadMeters) =>
    set((s) => ({
      toolSettings: {
        ...s.toolSettings,
        waterSourceHeadMeters: Math.max(4, Math.min(40, Math.round(waterSourceHeadMeters))),
      },
    })),
  setHoverTelemetry: (hoverTelemetry) => set({ hoverTelemetry }),
  setHistory: (history) => set({ history }),
  setWaterSourceCount: (waterSourceCount) => set({ waterSourceCount }),
  setTreeCount: (treeCount) => set({ treeCount }),
  setLocalSaveInfo: (hasLocalSave, lastSavedAt) => set({ hasLocalSave, lastSavedAt }),

  setGenerationState: (isGenerating, progress = null, notice) =>
    set((s) => ({
      isGenerating,
      generationProgress: progress,
      mapNotice: notice !== undefined ? notice : s.mapNotice,
    })),
  setMapStats: (mapStats) => set({ mapStats }),
  setMapNotice: (mapNotice) => set({ mapNotice }),

  setTimeOfDayHours: (hours) => set({ timeOfDayHours: ((hours % 24) + 24) % 24 }),
  toggleTimePlaying: () => set((state) => ({ isTimePlaying: !state.isTimePlaying })),
  setTimeSpeed: (speed) => set({ timeSpeed: speed }),
  toggleDebugPanel: () => set((state) => ({ showDebugPanel: !state.showDebugPanel })),
  toggleMapPanel: () => set((state) => ({ showMapPanel: !state.showMapPanel })),
  toggleHudHidden: () => set((state) => ({ hudHidden: !state.hudHidden })),
  setContextError: (error) => set({ contextError: error }),
  updateTelemetry: (renderStats, cameraTelemetry, visibleChunks, treeCount, visibleTrees) =>
    set({ renderStats, cameraTelemetry, visibleChunks, treeCount, visibleTrees }),
  setWorkerStatus: (patch) =>
    set((state) => ({
      workerStatus: { ...state.workerStatus, ...patch },
    })),
}));
