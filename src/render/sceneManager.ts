import * as THREE from 'three';
import { FoliageSystem, type TreeRecord } from '../buildings/foliageSystem';
import { CommandStack, type CommandStackSnapshot } from '../core/commandStack';
import {
  CAMERA_CONFIG,
  MAX_ELEVATION_METERS,
  MIN_ELEVATION_METERS,
} from '../core/constants';
import type { CameraTelemetry, RenderStats } from '../core/types';
import type { CsMapPayload } from '../io/mapSerializer';
import type { GridRect } from '../map/heightfield';
import type {
  BiomeId,
  GeneratedMapData,
  InfoViewMode,
  MapPresetId,
  WaterSourceSpec,
} from '../map/types';
import { generateOutsideConnections } from '../network/outsideConnections';
import { RoadGraph, type SerializedRoadGraph } from '../network/roadGraph';
import { ROAD_TYPES } from '../network/roadTypes';
import { clearTreesAlongRoad } from '../network/terrainGrading';
import { EditorController } from '../tools/editorController';
import { RoadToolController } from '../tools/roadToolController';
import type { HoverTelemetry, RoadDraftTelemetry, ToolSettings } from '../tools/types';
import { ZoneToolController } from '../tools/zoneToolController';
import { computeCitySimFields, type CitySimMetrics } from '../sim/citySim';
import { LaneGraph } from '../sim/laneGraph';
import { TrafficSim, type TrafficTelemetry } from '../sim/trafficSim';
import { packZoneLots } from '../zoning/lotPacker';
import { generateShowcaseCity } from '../zoning/showcaseCityGenerator';
import { ZoneGrid, type SerializedZoneAssignments } from '../zoning/zoneGrid';
import { Atmosphere } from './atmosphere';
import { CameraRig } from './cameraRig';
import { CityRenderer } from './cityRenderer';
import { CSMController } from './csmController';
import { PostProcessingPipeline } from './postProcessing';
import { RoadRenderer } from './roadRenderer';
import { TerrainRenderer } from './terrainRenderer';
import { TrafficRenderer } from './trafficRenderer';
import { WaterRenderer } from './waterRenderer';

export interface CityMetrics {
  buildingCount: number;
  estimatedPopulation: number;
  zonedCells: number;
  totalZoneCells: number;
}

export interface SceneManagerCallbacks {
  onTelemetry?: (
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
  onTimeOfDayChange?: (hours: number) => void;
  onContextError?: (message: string) => void;
  onHoverChange?: (hover: HoverTelemetry) => void;
  onRoadDraftChange?: (draft: RoadDraftTelemetry) => void;
  onHistoryChange?: (snapshot: CommandStackSnapshot) => void;
  onTerrainStrokeCommitted?: (rect: GridRect, patch: Float32Array) => void;
  onWaterSourcesChanged?: (sources: WaterSourceSpec[]) => void;
  onTreeCountChanged?: (count: number) => void;
  onRoadGraphChanged?: (nodeCount: number, segmentCount: number) => void;
  onCityMetricsChanged?: (metrics: CityMetrics) => void;
  onCitySimChanged?: (metrics: CitySimMetrics) => void;
  onFollowVehicleChanged?: (following: boolean) => void;
}

/**
 * Owns the Three.js WebGL2 renderer, HDR selective bloom post-processing, CSM shadows,
 * CDLOD terrain, dynamic water, procedural multi-LOD foliage, spline road network,
 * roadside zoning grid, procedural skyline renderer, editor tools, and Undo/Redo stack.
 */
export class SceneManager {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly cameraRig: CameraRig;
  public readonly atmosphere: Atmosphere;
  public readonly csm: CSMController;
  public readonly terrain: TerrainRenderer;
  public readonly water: WaterRenderer;
  public readonly foliage: FoliageSystem;
  public readonly roadGraph: RoadGraph;
  public readonly roadRenderer: RoadRenderer;
  public readonly zoneGrid: ZoneGrid;
  public readonly cityRenderer: CityRenderer;
  public readonly laneGraph: LaneGraph;
  public readonly trafficSim: TrafficSim;
  public readonly trafficRenderer: TrafficRenderer;
  public readonly postProcessing: PostProcessingPipeline;
  public readonly commandStack: CommandStack;
  public readonly editor: EditorController;
  public readonly roadTool: RoadToolController;
  public readonly zoneTool: ZoneToolController;

  private readonly container: HTMLElement;
  private readonly callbacks: SceneManagerCallbacks;
  private readonly resizeObserver: ResizeObserver;
  private readonly rendererLabel: string;
  private readonly unsubHistory: () => void;

  private rafId: number | null = null;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private telemetryAccumMs = 0;
  private frameCounter = 0;
  private smoothedFrameMs = 16.67;

  private timeOfDayHours = 16.4;
  private isTimePlaying = false;
  private timeSpeed = 1;
  private simSpeed = 1;
  private followVehicleId: number | null = null;
  private currentSeaLevel = 0;
  private currentSeed = 'skylines-bay-01';
  private currentInfoView: InfoViewMode = 'none';
  private activeToolId: ToolSettings['activeTool'] = 'inspect';
  private disposed = false;

  constructor(
    container: HTMLElement,
    initialTools: ToolSettings,
    callbacks: SceneManagerCallbacks = {},
  ) {
    this.container = container;
    this.callbacks = callbacks;
    this.activeToolId = initialTools.activeTool;

    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      const msg =
        'WebGL2 is required to run City Planner, but this browser context does not support it.';
      callbacks.onContextError?.(msg);
      throw new Error(msg);
    }

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      context: gl,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const gpuName = debugInfo
      ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
    this.rendererLabel = `WebGL2 · ${gpuName}`;

    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    this.camera = new THREE.PerspectiveCamera(
      CAMERA_CONFIG.fovDeg,
      width / height,
      CAMERA_CONFIG.nearMin,
      CAMERA_CONFIG.far,
    );
    this.renderer.setSize(width, height, false);

    this.cameraRig = new CameraRig(this.camera);
    this.cameraRig.attach(this.renderer.domElement);

    this.atmosphere = new Atmosphere(this.scene);
    this.csm = new CSMController(this.scene, this.camera);
    this.terrain = new TerrainRenderer(this.scene, this.csm);
    this.water = new WaterRenderer(this.scene);
    this.foliage = new FoliageSystem(this.scene, this.csm);
    this.roadGraph = new RoadGraph();
    this.roadRenderer = new RoadRenderer(this.scene, this.renderer, this.csm);
    this.zoneGrid = new ZoneGrid();
    this.cityRenderer = new CityRenderer(this.scene, this.renderer, this.csm);
    this.laneGraph = new LaneGraph();
    this.trafficSim = new TrafficSim();
    this.trafficRenderer = new TrafficRenderer(this.scene, this.csm);
    this.postProcessing = new PostProcessingPipeline(
      this.renderer,
      this.scene,
      this.camera,
      width,
      height,
    );

    this.cameraRig.setOnUserPan(() => {
      if (this.followVehicleId !== null) {
        this.stopFollowingVehicle();
      }
    });

    this.commandStack = new CommandStack(50);
    this.unsubHistory = this.commandStack.subscribe((snap) => {
      callbacks.onHistoryChange?.(snap);
    });

    this.editor = new EditorController(
      this.scene,
      this.renderer,
      this.camera,
      this.terrain,
      this.foliage,
      this.commandStack,
      initialTools,
      {
        onHoverChange: callbacks.onHoverChange,
        onTerrainStrokeCommitted: (rect, patch) => {
          this.roadRenderer.rebuildFromGraph(
            this.roadGraph,
            this.terrain.getHeightfield(),
            this.currentSeaLevel,
          );
          this.rebuildZonesAndCity(false, false);
          callbacks.onTerrainStrokeCommitted?.(rect, patch);
        },
        onWaterSourcesChanged: callbacks.onWaterSourcesChanged,
        onTreeCountChanged: callbacks.onTreeCountChanged,
      },
    );
    this.editor.attach(this.renderer.domElement);

    this.roadTool = new RoadToolController(
      this.renderer,
      this.camera,
      this.terrain,
      this.foliage,
      this.roadGraph,
      this.roadRenderer,
      this.commandStack,
      initialTools,
      {
        onRoadDraftChange: callbacks.onRoadDraftChange,
        onRoadGraphChanged: (nodes, segs) => {
          this.rebuildZonesAndCity(false, false);
          callbacks.onRoadGraphChanged?.(nodes, segs);
        },
        onTerrainGraded: callbacks.onTerrainStrokeCommitted,
        onTreeCountChanged: callbacks.onTreeCountChanged,
      },
    );
    this.roadTool.attach(this.renderer.domElement);

    this.zoneTool = new ZoneToolController(
      this.scene,
      this.camera,
      this.terrain,
      this.zoneGrid,
      this.commandStack,
      initialTools,
      {
        onZonesMutated: (animateRise) => {
          this.rebuildCityFromCurrentZones(animateRise, true);
        },
      },
    );
    this.zoneTool.attach(this.renderer.domElement);

    this.syncAtmosphere(this.timeOfDayHours);

    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.startLoop();
  }

  public applyGeneratedMap(
    data: GeneratedMapData,
    options: {
      preset: MapPresetId;
      biome: BiomeId;
      seed: string;
      packedTrees?: Float32Array;
      preserveTrees?: boolean;
      roadGraphSnapshot?: SerializedRoadGraph | null;
      preserveRoads?: boolean;
      generateHighwayConnections?: boolean;
      restoredZones?: SerializedZoneAssignments | null;
    },
  ): void {
    this.currentSeaLevel = data.seaLevel;
    this.currentSeed = options.seed;
    this.terrain.applyGeneratedMap(data);
    this.water.applyGeneratedMap(data);
    this.editor.setSeaLevel(data.seaLevel);
    this.editor.setWaterSources(data.waterSources);
    this.roadTool.setSeaLevel(data.seaLevel);
    this.roadTool.cancelDraft();
    this.zoneTool.setSeaLevel(data.seaLevel);

    const hf = this.terrain.getHeightfield();
    this.cameraRig.setHeightSampler((x, z) => Math.max(hf.sampleHeight(x, z), data.seaLevel));

    if (options.packedTrees) {
      this.foliage.setBiome(options.biome);
      this.foliage.importPackedTrees(options.packedTrees, hf, data.seaLevel);
      this.commandStack.clear();
    } else if (options.preserveTrees) {
      this.foliage.syncAllElevations(hf, data.seaLevel);
    } else {
      this.foliage.scatterForMap(
        hf,
        data.resources,
        data.resourceResolution,
        data.seaLevel,
        options.biome,
        options.seed,
      );
      this.commandStack.clear();
    }

    if (options.roadGraphSnapshot) {
      this.roadGraph.deserialize(options.roadGraphSnapshot);
    } else if (!options.preserveRoads) {
      if (options.generateHighwayConnections !== false) {
        generateOutsideConnections(
          this.roadGraph,
          hf,
          data.waterData,
          data.waterResolution,
          data.seaLevel,
          options.preset,
        );
        for (const seg of this.roadGraph.getAllSegments()) {
          clearTreesAlongRoad(
            this.foliage,
            this.roadGraph.getSegmentBezier(seg),
            ROAD_TYPES[seg.roadTypeId].totalWidth,
          );
        }
      } else {
        this.roadGraph.clear();
      }
      this.zoneGrid.clear();
    }

    this.roadRenderer.rebuildFromGraph(this.roadGraph, hf, data.seaLevel);
    this.rebuildZonesAndCity(false, false, options.restoredZones ?? null);
    this.trafficSim.reset(options.seed);
    this.rebuildTrafficAndSimFields();

    this.callbacks.onTreeCountChanged?.(this.foliage.getTreeCount());
    this.callbacks.onRoadGraphChanged?.(
      this.roadGraph.getNodeCount(),
      this.roadGraph.getSegmentCount(),
    );
  }

  /**
   * One-click Showcase Downtown Generator (wrapped in atomic Undo/Redo):
   * Lays out a scenic waterfront/valley road grid, projects zoning districts, clears overlapping
   * trees, raises a varied procedural skyline, and glides the camera to frame the downtown view!
   */
  public growShowcaseCity(): { buildingCount: number; estimatedPopulation: number } {
    this.roadTool.cancelDraft();
    const hf = this.terrain.getHeightfield();
    const water = this.terrain.getWaterData();

    const beforeRoads = this.roadGraph.serialize();
    const beforeZones = this.zoneGrid.serializeAssignments();

    const result = generateShowcaseCity(
      this.roadGraph,
      this.zoneGrid,
      hf,
      water.data,
      water.resolution,
      this.currentSeaLevel,
    );

    const afterRoads = this.roadGraph.serialize();
    const afterZones = this.zoneGrid.serializeAssignments();

    // Clear trees under newly built roads & buildings
    const clearedTrees: TreeRecord[] = [];
    for (const seg of this.roadGraph.getAllSegments()) {
      clearedTrees.push(
        ...clearTreesAlongRoad(
          this.foliage,
          this.roadGraph.getSegmentBezier(seg),
          ROAD_TYPES[seg.roadTypeId].totalWidth,
        ),
      );
    }

    const lots = packZoneLots(
      this.zoneGrid,
      hf,
      water.data,
      water.resolution,
      this.currentSeed,
    );
    for (const lot of lots) {
      const clearRad = Math.hypot(lot.widthMeters, lot.depthMeters) * 0.52;
      clearedTrees.push(...this.foliage.eraseTreesInCircle(lot.x, lot.z, clearRad));
    }

    this.roadRenderer.rebuildFromGraph(this.roadGraph, hf, this.currentSeaLevel);
    const built = this.cityRenderer.rebuildCity(lots, this.currentSeed, true);
    this.cityRenderer.rebuildZoneOverlay(
      this.zoneGrid,
      hf,
      this.currentSeaLevel,
      this.shouldShowZoneOverlay(),
    );
    this.rebuildTrafficAndSimFields();

    this.callbacks.onTreeCountChanged?.(this.foliage.getTreeCount());
    this.callbacks.onRoadGraphChanged?.(
      this.roadGraph.getNodeCount(),
      this.roadGraph.getSegmentCount(),
    );
    this.emitCityMetrics();

    // Smoothly frame the freshly grown skyline
    this.cameraRig.focusOn(result.centerX, result.centerZ, 820);

    const clearedIds = new Set(clearedTrees.map((t) => t.id));
    const applyCitySnap = (
      roadsSnap: SerializedRoadGraph,
      zonesSnap: SerializedZoneAssignments,
      restoreTrees: boolean,
      animate: boolean,
    ) => {
      const curHf = this.terrain.getHeightfield();
      const curWater = this.terrain.getWaterData();
      if (clearedTrees.length > 0) {
        if (restoreTrees) this.foliage.addTrees(clearedTrees);
        else this.foliage.removeTreesByIds(clearedIds);
        this.callbacks.onTreeCountChanged?.(this.foliage.getTreeCount());
      }
      this.roadGraph.deserialize(roadsSnap);
      this.roadRenderer.rebuildFromGraph(this.roadGraph, curHf, this.currentSeaLevel);
      this.zoneGrid.rebuildFromRoadGraph(
        this.roadGraph,
        curHf,
        curWater.data,
        curWater.resolution,
        this.currentSeaLevel,
        zonesSnap,
      );
      this.rebuildCityFromCurrentZones(animate, false);
      this.callbacks.onRoadGraphChanged?.(
        this.roadGraph.getNodeCount(),
        this.roadGraph.getSegmentCount(),
      );
    };

    this.commandStack.record({
      label: `Grow Showcase City (${built.buildingCount} bldgs)`,
      execute: () => applyCitySnap(afterRoads, afterZones, false, true),
      undo: () => applyCitySnap(beforeRoads, beforeZones, true, false),
    });

    return built;
  }

  public clearZonesAndBuildings(): void {
    const prevZones = this.zoneGrid.serializeAssignments();
    if (prevZones.entries.length === 0) return;

    const emptyZones: SerializedZoneAssignments = { entries: [] };
    const applyZones = (snap: SerializedZoneAssignments) => {
      const hf = this.terrain.getHeightfield();
      const water = this.terrain.getWaterData();
      this.zoneGrid.rebuildFromRoadGraph(
        this.roadGraph,
        hf,
        water.data,
        water.resolution,
        this.currentSeaLevel,
        snap,
      );
      this.rebuildCityFromCurrentZones(false, false);
    };

    this.commandStack.execute({
      label: 'Clear All Zones & Buildings',
      execute: () => applyZones(emptyZones),
      undo: () => applyZones(prevZones),
    });
  }

  public applyWaterData(waterData: Float32Array, waterResolution: number, seaLevel: number): void {
    this.currentSeaLevel = seaLevel;
    this.terrain.applyWaterData(waterData, waterResolution, seaLevel);
    this.water.applyWaterData(waterData, waterResolution, seaLevel);
    this.editor.setSeaLevel(seaLevel);
    this.roadTool.setSeaLevel(seaLevel);
    this.zoneTool.setSeaLevel(seaLevel);
  }

  public getHeightfieldSnapshot(): { heights: Float32Array; resolution: number } {
    const hf = this.terrain.getHeightfield();
    return { heights: hf.heights, resolution: hf.resolution };
  }

  public buildCsMapPayload(meta: {
    name: string;
    seed: string;
    preset: MapPresetId;
    biome: BiomeId;
    erosionStrength: number;
  }): CsMapPayload {
    const hf = this.terrain.getHeightfield();
    const res = this.terrain.getResourceData();
    const water = this.terrain.getWaterData();
    const packedTrees = this.foliage.exportPackedTrees();

    return {
      manifest: {
        version: 3,
        name: meta.name,
        seed: meta.seed,
        preset: meta.preset,
        biome: meta.biome,
        seaLevel: this.currentSeaLevel,
        erosionStrength: meta.erosionStrength,
        resolution: hf.resolution,
        resourceResolution: res.resolution,
        waterResolution: water.resolution,
        minElevation: MIN_ELEVATION_METERS,
        maxElevation: MAX_ELEVATION_METERS,
        waterSources: this.editor.getWaterSources(),
        savedAt: new Date().toISOString(),
      },
      heights: hf.heights,
      resources: res.data,
      waterData: water.data,
      packedTrees,
      roadGraph: this.roadGraph.serialize(),
      zones: this.zoneGrid.serializeAssignments(),
    };
  }

  public setToolSettings(settings: ToolSettings): void {
    this.activeToolId = settings.activeTool;
    this.editor.setSettings(settings);
    this.roadTool.setSettings(settings);
    this.zoneTool.setSettings(settings);
    this.cityRenderer.setZoneOverlayVisible(this.shouldShowZoneOverlay());
  }

  public setBloomEnabled(enabled: boolean): void {
    this.postProcessing.setEnabled(enabled);
  }

  public setTrafficVisible(visible: boolean): void {
    this.trafficRenderer.setVisible(visible);
  }

  public setSimSpeed(speed: number): void {
    this.simSpeed = Math.max(0, Math.min(3, speed));
  }

  public toggleFollowVehicle(): boolean {
    if (this.followVehicleId !== null) {
      this.stopFollowingVehicle();
      return false;
    }
    const target = this.trafficSim.pickRandomRoadVehicle();
    if (!target) {
      this.callbacks.onFollowVehicleChanged?.(false);
      return false;
    }
    this.followVehicleId = target.id;
    this.callbacks.onFollowVehicleChanged?.(true);
    return true;
  }

  public stopFollowingVehicle(): void {
    if (this.followVehicleId === null) return;
    this.followVehicleId = null;
    this.callbacks.onFollowVehicleChanged?.(false);
  }

  public cancelRoadChain(): boolean {
    if (this.roadTool.hasActiveChain()) {
      this.roadTool.cancelDraft();
      return true;
    }
    return false;
  }

  public setFoliageVisible(visible: boolean): void {
    this.foliage.setVisible(visible);
  }

  public undo(): void {
    this.roadTool.cancelDraft();
    this.commandStack.undo();
  }

  public redo(): void {
    this.roadTool.cancelDraft();
    this.commandStack.redo();
  }

  public setBiome(biome: BiomeId): void {
    this.terrain.setBiome(biome);
    this.water.setBiome(biome);
    this.foliage.setBiome(biome);
  }

  public setInfoView(mode: InfoViewMode): void {
    this.currentInfoView = mode;
    this.terrain.setInfoView(mode);
    this.water.setInfoView(mode);
    this.cityRenderer.setInfoView(mode);
    this.cityRenderer.setZoneOverlayVisible(this.shouldShowZoneOverlay());
    this.trafficRenderer.setTrafficInfoView(
      mode === 'traffic',
      this.roadGraph,
      this.trafficSim,
      this.terrain.getHeightfield(),
      this.currentSeaLevel,
    );
  }

  public setShowContours(show: boolean): void {
    this.terrain.setShowContours(show);
  }

  public setShowTileGrid(show: boolean): void {
    this.terrain.setShowTileGrid(show);
  }

  public setTimeOfDay(hours: number): void {
    this.syncAtmosphere(hours);
  }

  public setTimePlayback(playing: boolean, speed: number): void {
    this.isTimePlaying = playing;
    this.timeSpeed = speed;
  }

  public resetCamera(): void {
    this.cameraRig.reset();
  }

  private shouldShowZoneOverlay(): boolean {
    return this.activeToolId === 'zone' || this.currentInfoView === 'zoning';
  }

  private rebuildZonesAndCity(
    animateRise: boolean,
    clearTrees: boolean,
    restoredZones?: SerializedZoneAssignments | null,
  ): void {
    const hf = this.terrain.getHeightfield();
    const water = this.terrain.getWaterData();
    this.zoneGrid.rebuildFromRoadGraph(
      this.roadGraph,
      hf,
      water.data,
      water.resolution,
      this.currentSeaLevel,
      restoredZones,
    );
    this.rebuildCityFromCurrentZones(animateRise, clearTrees);
  }

  private rebuildCityFromCurrentZones(animateRise: boolean, clearTrees: boolean): void {
    const hf = this.terrain.getHeightfield();
    const water = this.terrain.getWaterData();
    const lots = packZoneLots(
      this.zoneGrid,
      hf,
      water.data,
      water.resolution,
      this.currentSeed,
    );

    if (clearTrees && lots.length > 0) {
      let removed = 0;
      for (const lot of lots) {
        const clearRad = Math.hypot(lot.widthMeters, lot.depthMeters) * 0.5;
        removed += this.foliage.eraseTreesInCircle(lot.x, lot.z, clearRad).length;
      }
      if (removed > 0) {
        this.callbacks.onTreeCountChanged?.(this.foliage.getTreeCount());
      }
    }

    this.cityRenderer.rebuildCity(lots, this.currentSeed, animateRise);
    this.cityRenderer.rebuildZoneOverlay(
      this.zoneGrid,
      hf,
      this.currentSeaLevel,
      this.shouldShowZoneOverlay(),
    );
    this.rebuildTrafficAndSimFields();
    this.emitCityMetrics();
  }

  private rebuildTrafficAndSimFields(): void {
    const hf = this.terrain.getHeightfield();
    const water = this.terrain.getWaterData();

    this.laneGraph.rebuildFromRoadGraph(this.roadGraph, hf, this.currentSeaLevel);
    this.trafficSim.syncWithLaneGraph(this.laneGraph, this.cityRenderer.getEstimatedPopulation());
    if (this.currentInfoView === 'traffic') {
      this.trafficRenderer.setTrafficInfoView(
        true,
        this.roadGraph,
        this.trafficSim,
        hf,
        this.currentSeaLevel,
      );
    }

    const simResult = computeCitySimFields(
      hf,
      water.data,
      water.resolution,
      this.currentSeaLevel,
      this.roadGraph,
      this.zoneGrid,
    );
    this.terrain.applySimFieldData(simResult.fieldBuffer, simResult.resolution);
    this.callbacks.onCitySimChanged?.(simResult.metrics);
  }

  private getCityMetrics(): CityMetrics {
    return {
      buildingCount: this.cityRenderer.getBuildingCount(),
      estimatedPopulation: this.cityRenderer.getEstimatedPopulation(),
      zonedCells: this.zoneGrid.getZonedCellCount(),
      totalZoneCells: this.zoneGrid.getCellCount(),
    };
  }

  private emitCityMetrics(): void {
    this.callbacks.onCityMetricsChanged?.(this.getCityMetrics());
  }

  private syncAtmosphere(hours: number): void {
    this.timeOfDayHours = ((hours % 24) + 24) % 24;
    const state = this.atmosphere.setTimeOfDay(this.timeOfDayHours);
    this.csm.syncAtmosphere(state);
    this.water.syncAtmosphere(state, this.atmosphere.fog.density);
    this.roadRenderer.setNightFactor(state.nightFactor);
    this.cityRenderer.setNightFactor(state.nightFactor);
    this.trafficRenderer.setNightFactor(state.nightFactor);
    this.postProcessing.setNightFactor(state.nightFactor);
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    const pr = Math.min(window.devicePixelRatio || 1, 2);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(width, height, false);
    this.postProcessing.setSize(width, height, pr);
  }

  private startLoop(): void {
    this.lastFrameMs = performance.now();
    const tick = (nowMs: number): void => {
      if (this.disposed) return;
      this.rafId = window.requestAnimationFrame(tick);

      const rawDeltaMs = Math.max(nowMs - this.lastFrameMs, 0.1);
      this.lastFrameMs = nowMs;
      const deltaSec = Math.min(rawDeltaMs / 1000, 0.1);
      this.elapsedSec += deltaSec;

      this.smoothedFrameMs = THREE.MathUtils.lerp(this.smoothedFrameMs, rawDeltaMs, 0.12);

      if (this.isTimePlaying) {
        this.syncAtmosphere(this.timeOfDayHours + deltaSec * 0.25 * this.timeSpeed);
      }

      if (this.simSpeed > 0) {
        this.trafficSim.step(
          deltaSec * this.simSpeed,
          this.laneGraph,
          this.cityRenderer.getEstimatedPopulation(),
        );
      }

      if (this.followVehicleId !== null) {
        let v = this.trafficSim.getVehicleById(this.followVehicleId);
        if (!v) {
          v = this.trafficSim.pickRandomRoadVehicle() ?? undefined;
          this.followVehicleId = v ? v.id : null;
          if (!v) this.callbacks.onFollowVehicleChanged?.(false);
        }
        if (v) {
          this.cameraRig.followPose(v.x, v.y, v.z, v.yaw);
        }
      }

      this.cameraRig.update(deltaSec);
      this.editor.update(deltaSec);
      this.csm.update(this.camera);
      this.terrain.update(this.camera);
      this.foliage.update(this.camera, this.elapsedSec);
      this.cityRenderer.update(deltaSec);
      this.trafficRenderer.syncFromSim(
        this.trafficSim,
        this.laneGraph,
        this.roadGraph,
        this.terrain.getHeightfield(),
        this.currentSeaLevel,
        deltaSec,
      );
      this.water.update(this.elapsedSec);

      this.postProcessing.render(this.renderer, this.scene, this.camera);

      this.frameCounter += 1;
      this.telemetryAccumMs += rawDeltaMs;
      if (this.telemetryAccumMs >= 150) {
        const fps = (this.frameCounter / this.telemetryAccumMs) * 1000;
        const stats: RenderStats = {
          fps: Math.round(fps),
          frameTimeMs: Number(this.smoothedFrameMs.toFixed(1)),
          drawCalls: this.renderer.info.render.calls,
          triangles: this.renderer.info.render.triangles,
          geometries: this.renderer.info.memory.geometries,
          textures: this.renderer.info.memory.textures,
          rendererLabel: this.rendererLabel,
        };
        this.callbacks.onTelemetry?.(
          stats,
          this.cameraRig.getTelemetry(),
          this.terrain.getVisibleChunkCount(),
          this.foliage.getTreeCount(),
          this.foliage.getVisibleTreeCount(),
          this.roadGraph.getNodeCount(),
          this.roadGraph.getSegmentCount(),
          this.getCityMetrics(),
          this.trafficSim.getTelemetry(),
        );
        if (this.isTimePlaying) {
          this.callbacks.onTimeOfDayChange?.(this.timeOfDayHours);
        }
        this.frameCounter = 0;
        this.telemetryAccumMs = 0;
      }
    };

    this.rafId = window.requestAnimationFrame(tick);
  }

  private readonly onContextLost = (event: Event): void => {
    event.preventDefault();
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.callbacks.onContextError?.('WebGL2 context lost. Waiting for GPU recovery...');
  };

  private readonly onContextRestored = (): void => {
    this.callbacks.onContextError?.('');
    this.startLoop();
  };

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.unsubHistory();
    this.resizeObserver.disconnect();
    this.zoneTool.dispose(this.scene);
    this.roadTool.dispose();
    this.editor.dispose(this.scene);
    this.cameraRig.detach();
    this.postProcessing.dispose();
    this.trafficRenderer.dispose(this.scene);
    this.cityRenderer.dispose(this.scene);
    this.roadRenderer.dispose(this.scene);
    this.foliage.dispose(this.scene);
    this.water.dispose(this.scene);
    this.terrain.dispose(this.scene);
    this.csm.dispose();
    this.atmosphere.dispose(this.scene);

    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
