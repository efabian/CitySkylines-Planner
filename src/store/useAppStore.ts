import { create } from 'zustand';
import type { TreeSpeciesId } from '../buildings/foliageSystem';
import type { PloppableTypeId } from '../buildings/ploppables';
import type { CommandStackSnapshot } from '../core/commandStack';
import { CAMERA_CONFIG, DEFAULT_SEA_LEVEL_METERS, STARTING_TILE } from '../core/constants';
import type {
  CameraTelemetry,
  GenerationProgress,
  RenderStats,
  WorkerStatus,
} from '../core/types';
import type { BiomeId, InfoViewMode, MapPresetId, MapStats } from '../map/types';
import type { RoadTypeId } from '../network/roadTypes';
import type { CityMetrics } from '../render/sceneManager';
import type { CitySimMetrics } from '../sim/citySim';
import type { TrafficTelemetry } from '../sim/trafficSim';
import type {
  EditorToolId,
  HoverTelemetry,
  ResourceBrushId,
  RoadDraftTelemetry,
  RoadDrawMode,
  TerraformBrushId,
  ToolSettings,
  ZonePaintMode,
} from '../tools/types';
import type { ZoneTypeId } from '../zoning/zoneTypes';

export type TimeSpeed = 1 | 2 | 4;
export type SimSpeed = 0 | 1 | 2 | 3;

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
  showTraffic: boolean;
  bloomEnabled: boolean;
  audioEnabled: boolean;
  simSpeed: SimSpeed;
  isFollowingVehicle: boolean;

  // Phase 2, 3 & 4 Editor Tools, Roads, Zoning & Skyline
  toolSettings: ToolSettings;
  hoverTelemetry: HoverTelemetry;
  roadDraft: RoadDraftTelemetry;
  history: CommandStackSnapshot;
  waterSourceCount: number;
  treeCount: number;
  visibleTrees: number;
  roadNodeCount: number;
  roadSegmentCount: number;
  cityMetrics: CityMetrics;
  citySimMetrics: CitySimMetrics;
  trafficTelemetry: TrafficTelemetry;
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
  toggleTraffic: () => void;
  toggleBloom: () => void;
  toggleAudio: () => void;
  setSimSpeed: (speed: SimSpeed) => void;
  setFollowingVehicle: (following: boolean) => void;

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
  setRoadTypeId: (typeId: RoadTypeId) => void;
  setRoadDrawMode: (mode: RoadDrawMode) => void;
  setRoadElevationOffset: (offset: number) => void;
  stepRoadElevation: (delta: number) => void;
  toggleRoadSnapping: () => void;
  setZoneTypeId: (zoneType: ZoneTypeId) => void;
  setZonePaintMode: (mode: ZonePaintMode) => void;
  setPloppableTypeId: (typeId: PloppableTypeId) => void;
  rotatePloppable: () => void;
  setHoverTelemetry: (hover: HoverTelemetry) => void;
  setRoadDraft: (draft: RoadDraftTelemetry) => void;
  setHistory: (snapshot: CommandStackSnapshot) => void;
  setWaterSourceCount: (count: number) => void;
  setTreeCount: (count: number) => void;
  setRoadCounts: (nodes: number, segments: number) => void;
  setCityMetrics: (metrics: CityMetrics) => void;
  setCitySimMetrics: (metrics: CitySimMetrics) => void;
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
    roadNodeCount: number,
    roadSegmentCount: number,
    cityMetrics: CityMetrics,
    trafficTelemetry: TrafficTelemetry,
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
  roadTypeId: 'avenue-4',
  roadDrawMode: 'straight',
  roadElevationOffset: 0,
  roadSnapping: true,
  zoneTypeId: 'office',
  zonePaintMode: 'fill',
  ploppableTypeId: 'central-park',
  ploppableYawRad: 0,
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
  showTraffic: true,
  bloomEnabled: true,
  audioEnabled: false,
  simSpeed: 1,
  isFollowingVehicle: false,

  toolSettings: { ...INITIAL_TOOL_SETTINGS },
  hoverTelemetry: {
    active: false,
    x: 0,
    z: 0,
    elevation: 0,
    slopeDeg: 0,
    waterDepth: 0,
  },
  roadDraft: {
    active: false,
    valid: true,
    reason: null,
    lengthMeters: 0,
    cells: 0,
    mode: 'ground',
    elevationOffset: 0,
    snapKind: 'none',
    stepHint: '',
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
  roadNodeCount: 0,
  roadSegmentCount: 0,
  cityMetrics: {
    buildingCount: 0,
    estimatedPopulation: 0,
    zonedCells: 0,
    totalZoneCells: 0,
    ploppableCount: 0,
  },
  citySimMetrics: {
    rci: { residential: 78, commercial: 46, industrial: 62 },
    averageLandValue: 42,
    averageNoisePct: 8,
    jobsCapacity: 0,
    housingCapacity: 0,
  },
  trafficTelemetry: {
    activeVehicles: 0,
    activeTrains: 0,
    trafficFlowPct: 100,
    averageSpeedKmh: 0,
  },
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
  toggleTraffic: () => set((s) => ({ showTraffic: !s.showTraffic })),
  toggleBloom: () => set((s) => ({ bloomEnabled: !s.bloomEnabled })),
  toggleAudio: () => set((s) => ({ audioEnabled: !s.audioEnabled })),
  setSimSpeed: (simSpeed) => set({ simSpeed }),
  setFollowingVehicle: (isFollowingVehicle) => set({ isFollowingVehicle }),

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
  setRoadTypeId: (roadTypeId) =>
    set((s) => ({ toolSettings: { ...s.toolSettings, roadTypeId } })),
  setRoadDrawMode: (roadDrawMode) =>
    set((s) => ({ toolSettings: { ...s.toolSettings, roadDrawMode } })),
  setRoadElevationOffset: (offset) =>
    set((s) => ({
      toolSettings: {
        ...s.toolSettings,
        roadElevationOffset: Math.max(-12, Math.min(24, Math.round(offset / 3) * 3)),
      },
    })),
  stepRoadElevation: (delta) =>
    set((s) => ({
      toolSettings: {
        ...s.toolSettings,
        roadElevationOffset: Math.max(
          -12,
          Math.min(24, Math.round((s.toolSettings.roadElevationOffset + delta) / 3) * 3),
        ),
      },
    })),
  toggleRoadSnapping: () =>
    set((s) => ({
      toolSettings: { ...s.toolSettings, roadSnapping: !s.toolSettings.roadSnapping },
    })),
  setZoneTypeId: (zoneTypeId) =>
    set((s) => ({ toolSettings: { ...s.toolSettings, zoneTypeId } })),
  setZonePaintMode: (zonePaintMode) =>
    set((s) => ({ toolSettings: { ...s.toolSettings, zonePaintMode } })),
  setPloppableTypeId: (ploppableTypeId) =>
    set((s) => ({ toolSettings: { ...s.toolSettings, ploppableTypeId } })),
  rotatePloppable: () =>
    set((s) => ({
      toolSettings: {
        ...s.toolSettings,
        ploppableYawRad: (s.toolSettings.ploppableYawRad + Math.PI / 4) % (Math.PI * 2),
      },
    })),
  setHoverTelemetry: (hoverTelemetry) => set({ hoverTelemetry }),
  setRoadDraft: (roadDraft) => set({ roadDraft }),
  setHistory: (history) => set({ history }),
  setWaterSourceCount: (waterSourceCount) => set({ waterSourceCount }),
  setTreeCount: (treeCount) => set({ treeCount }),
  setRoadCounts: (roadNodeCount, roadSegmentCount) => set({ roadNodeCount, roadSegmentCount }),
  setCityMetrics: (cityMetrics) => set({ cityMetrics }),
  setCitySimMetrics: (citySimMetrics) => set({ citySimMetrics }),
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
  updateTelemetry: (
    renderStats,
    cameraTelemetry,
    visibleChunks,
    treeCount,
    visibleTrees,
    roadNodeCount,
    roadSegmentCount,
    cityMetrics,
    trafficTelemetry,
  ) =>
    set({
      renderStats,
      cameraTelemetry,
      visibleChunks,
      treeCount,
      visibleTrees,
      roadNodeCount,
      roadSegmentCount,
      cityMetrics,
      trafficTelemetry,
    }),
  setWorkerStatus: (patch) =>
    set((state) => ({
      workerStatus: { ...state.workerStatus, ...patch },
    })),
}));
