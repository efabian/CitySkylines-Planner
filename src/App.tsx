import { useCallback, useEffect, useRef } from 'react';
import {
  HEIGHTFIELD_RESOLUTION,
  MAP_SIZE_METERS,
  MAP_TOTAL_TILES,
} from './core/constants';
import { decodePngHeightmap, encodeHeightmapTo16BitPng } from './io/heightmapImporter';
import { deserializeCsMap, serializeCsMap } from './io/mapSerializer';
import { listMapSlots, loadMapFromSlot, saveMapToSlot } from './io/storage';
import type { ShowcaseGalleryPreset } from './map/galleryPresets';
import type { GridRect } from './map/heightfield';
import type { MapPresetId, WaterSourceSpec } from './map/types';
import { SceneManager } from './render/sceneManager';
import { INITIAL_TOOL_SETTINGS, useAppStore } from './store/useAppStore';
import { HudOverlay } from './ui/HudOverlay';
import { WorldWorkerClient } from './workers/workerClient';

const AUTOSAVE_SLOT_ID = 'quicksave-primary';

export function App() {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<SceneManager | null>(null);
  const workerRef = useRef<WorldWorkerClient | null>(null);
  const hydroSurgeTokenRef = useRef(0);

  const timeOfDayHours = useAppStore((s) => s.timeOfDayHours);
  const isTimePlaying = useAppStore((s) => s.isTimePlaying);
  const timeSpeed = useAppStore((s) => s.timeSpeed);
  const biome = useAppStore((s) => s.biome);
  const infoViewMode = useAppStore((s) => s.infoViewMode);
  const showContours = useAppStore((s) => s.showContours);
  const showTileGrid = useAppStore((s) => s.showTileGrid);
  const showTrees = useAppStore((s) => s.showTrees);
  const showTraffic = useAppStore((s) => s.showTraffic);
  const bloomEnabled = useAppStore((s) => s.bloomEnabled);
  const audioEnabled = useAppStore((s) => s.audioEnabled);
  const simSpeed = useAppStore((s) => s.simSpeed);
  const toolSettings = useAppStore((s) => s.toolSettings);
  const contextError = useAppStore((s) => s.contextError);

  const updateTelemetry = useAppStore((s) => s.updateTelemetry);
  const setTimeOfDayHours = useAppStore((s) => s.setTimeOfDayHours);
  const setContextError = useAppStore((s) => s.setContextError);
  const setWorkerStatus = useAppStore((s) => s.setWorkerStatus);
  const setGenerationState = useAppStore((s) => s.setGenerationState);
  const setMapStats = useAppStore((s) => s.setMapStats);
  const setMapNotice = useAppStore((s) => s.setMapNotice);
  const setWorldSeed = useAppStore((s) => s.setWorldSeed);
  const setMapPreset = useAppStore((s) => s.setMapPreset);
  const setBiome = useAppStore((s) => s.setBiome);
  const setSeaLevel = useAppStore((s) => s.setSeaLevel);
  const setErosionStrength = useAppStore((s) => s.setErosionStrength);
  const setHoverTelemetry = useAppStore((s) => s.setHoverTelemetry);
  const setRoadDraft = useAppStore((s) => s.setRoadDraft);
  const setHistory = useAppStore((s) => s.setHistory);
  const setWaterSourceCount = useAppStore((s) => s.setWaterSourceCount);
  const setTreeCount = useAppStore((s) => s.setTreeCount);
  const setRoadCounts = useAppStore((s) => s.setRoadCounts);
  const setCityMetrics = useAppStore((s) => s.setCityMetrics);
  const setCitySimMetrics = useAppStore((s) => s.setCitySimMetrics);
  const setFollowingVehicle = useAppStore((s) => s.setFollowingVehicle);
  const setSimSpeed = useAppStore((s) => s.setSimSpeed);
  const setLocalSaveInfo = useAppStore((s) => s.setLocalSaveInfo);
  const setActiveTool = useAppStore((s) => s.setActiveTool);
  const setBrushRadius = useAppStore((s) => s.setBrushRadius);
  const stepRoadElevation = useAppStore((s) => s.stepRoadElevation);
  const rotatePloppable = useAppStore((s) => s.rotatePloppable);
  const toggleDebugPanel = useAppStore((s) => s.toggleDebugPanel);
  const toggleMapPanel = useAppStore((s) => s.toggleMapPanel);
  const toggleHudHidden = useAppStore((s) => s.toggleHudHidden);

  /**
   * Streams short live hydrology bursts from the Worker after terraforming or water source edits
   * so newly dug canals and placed springs visibly fill and flow in real time.
   */
  const runLiveHydrologyBurst = useCallback(async (burstFrames = 14) => {
    const token = ++hydroSurgeTokenRef.current;
    for (let i = 0; i < burstFrames; i++) {
      await new Promise((resolve) => window.setTimeout(resolve, 110));
      if (token !== hydroSurgeTokenRef.current) return;
      const client = workerRef.current;
      const manager = sceneRef.current;
      if (!client || !manager) return;
      try {
        const res = await client.stepHydrology(12);
        if (token !== hydroSurgeTokenRef.current) return;
        manager.applyWaterData(res.waterData, res.waterResolution, res.seaLevel);
      } catch {
        return;
      }
    }
  }, []);

  const handleTerrainStrokeCommitted = useCallback(
    (rect: GridRect, patch: Float32Array) => {
      const client = workerRef.current;
      const manager = sceneRef.current;
      if (!client || !manager) return;

      hydroSurgeTokenRef.current += 1;
      void client
        .syncHydrology({
          heightPatch: { rect, patch },
          steps: 22,
        })
        .then((res) => {
          manager.applyWaterData(res.waterData, res.waterResolution, res.seaLevel);
          void runLiveHydrologyBurst(10);
        })
        .catch(() => undefined);
    },
    [runLiveHydrologyBurst],
  );

  const handleWaterSourcesChanged = useCallback(
    (sources: WaterSourceSpec[]) => {
      setWaterSourceCount(sources.length);
      const client = workerRef.current;
      const manager = sceneRef.current;
      if (!client || !manager) return;

      hydroSurgeTokenRef.current += 1;
      void client
        .syncHydrology({
          waterSources: sources,
          steps: 28,
        })
        .then((res) => {
          manager.applyWaterData(res.waterData, res.waterResolution, res.seaLevel);
          void runLiveHydrologyBurst(18);
        })
        .catch(() => undefined);
    },
    [runLiveHydrologyBurst, setWaterSourceCount],
  );

  const runMapGeneration = useCallback(
    async (override?: { preset?: MapPresetId; seed?: string }) => {
      const client = workerRef.current;
      if (!client) return;

      hydroSurgeTokenRef.current += 1;
      const state = useAppStore.getState();
      const config = {
        seed: override?.seed ?? state.worldSeed,
        preset: override?.preset ?? state.mapPreset,
        biome: state.biome,
        seaLevel: state.seaLevel,
        erosionStrength: state.erosionStrength,
      };

      setGenerationState(
        true,
        { stage: 'terrain', label: 'Starting procedural terrain synthesis...', percent: 12 },
        null,
      );

      try {
        const mapData = await client.generateMap(config, (progress) => {
          setGenerationState(true, progress);
        });
        sceneRef.current?.applyGeneratedMap(mapData, {
          preset: config.preset,
          biome: config.biome,
          seed: config.seed,
          generateHighwayConnections: true,
        });
        setWaterSourceCount(mapData.waterSources.length);
        setMapStats(mapData.stats);
        setGenerationState(false, null, null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Terrain generation failed';
        setGenerationState(false, null, msg);
      }
    },
    [setGenerationState, setMapStats, setWaterSourceCount],
  );

  const handleLaunchGalleryPreset = useCallback(
    async (galleryItem: ShowcaseGalleryPreset) => {
      const client = workerRef.current;
      const manager = sceneRef.current;
      if (!client || !manager) return;

      hydroSurgeTokenRef.current += 1;
      setWorldSeed(galleryItem.seed);
      setMapPreset(galleryItem.preset);
      setBiome(galleryItem.biome);
      setSeaLevel(galleryItem.seaLevel);
      setErosionStrength(galleryItem.erosionStrength);
      setTimeOfDayHours(galleryItem.timeOfDayHours);

      setGenerationState(
        true,
        { stage: 'terrain', label: `Building ${galleryItem.name}...`, percent: 15 },
        null,
      );

      try {
        const mapData = await client.generateMap(
          {
            seed: galleryItem.seed,
            preset: galleryItem.preset,
            biome: galleryItem.biome,
            seaLevel: galleryItem.seaLevel,
            erosionStrength: galleryItem.erosionStrength,
          },
          (progress) => setGenerationState(true, progress),
        );

        manager.applyGeneratedMap(mapData, {
          preset: galleryItem.preset,
          biome: galleryItem.biome,
          seed: galleryItem.seed,
          generateHighwayConnections: true,
        });
        manager.setBiome(galleryItem.biome);
        manager.setTimeOfDay(galleryItem.timeOfDayHours);

        setWaterSourceCount(mapData.waterSources.length);
        setMapStats(mapData.stats);

        if (galleryItem.growCity) {
          const built = manager.growShowcaseCity(galleryItem.signatureLandmarks);
          setGenerationState(
            false,
            null,
            `${galleryItem.name}: ${built.buildingCount} bldgs & ${galleryItem.signatureLandmarks.length} landmarks`,
          );
        } else {
          setGenerationState(false, null, `Loaded ${galleryItem.name}`);
        }
      } catch (err) {
        setGenerationState(
          false,
          null,
          err instanceof Error ? err.message : `Failed to build ${galleryItem.name}`,
        );
      }
    },
    [
      setBiome,
      setErosionStrength,
      setGenerationState,
      setMapPreset,
      setMapStats,
      setSeaLevel,
      setTimeOfDayHours,
      setWaterSourceCount,
      setWorldSeed,
    ],
  );

  const handleSeaLevelCommit = useCallback(
    async (nextSeaLevel: number) => {
      const client = workerRef.current;
      if (!client) return;

      hydroSurgeTokenRef.current += 1;
      setGenerationState(true, {
        stage: 'hydrology',
        label: 'Re-simulating water & coastal shelves...',
        percent: 55,
      });

      try {
        const mapData = await client.updateSeaLevel(nextSeaLevel, (progress) => {
          setGenerationState(true, progress);
        });
        const state = useAppStore.getState();
        sceneRef.current?.applyGeneratedMap(mapData, {
          preset: state.mapPreset,
          biome: state.biome,
          seed: state.worldSeed,
          preserveTrees: true,
          preserveRoads: true,
          preservePloppables: true,
        });
        setMapStats(mapData.stats);
        setGenerationState(false, null, null);
      } catch (err) {
        setGenerationState(
          false,
          null,
          err instanceof Error ? err.message : 'Sea level update failed',
        );
      }
    },
    [setGenerationState, setMapStats],
  );

  const handleImportHeightmap = useCallback(
    async (file: File) => {
      const client = workerRef.current;
      if (!client) return;

      hydroSurgeTokenRef.current += 1;
      setGenerationState(
        true,
        { stage: 'terrain', label: `Decoding ${file.name}...`, percent: 15 },
        null,
      );

      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const decoded = await decodePngHeightmap(bytes, {
          targetResolution: HEIGHTFIELD_RESOLUTION,
        });

        const state = useAppStore.getState();
        const mapData = await client.importHeightmap(
          decoded.heights,
          decoded.resolution,
          state.seaLevel,
          file.name,
          (progress) => setGenerationState(true, progress),
        );
        sceneRef.current?.applyGeneratedMap(mapData, {
          preset: state.mapPreset,
          biome: state.biome,
          seed: file.name,
          generateHighwayConnections: false,
        });
        setWaterSourceCount(mapData.waterSources.length);
        setMapStats(mapData.stats);
        setGenerationState(
          false,
          null,
          `Imported ${decoded.sourceWidth}×${decoded.sourceHeight} (${decoded.sourceBitDepth}-bit PNG)`,
        );
      } catch (err) {
        setGenerationState(
          false,
          null,
          err instanceof Error ? err.message : 'Failed to decode PNG heightmap',
        );
      }
    },
    [setGenerationState, setMapStats, setWaterSourceCount],
  );

  const handleExportHeightmap = useCallback(async () => {
    const manager = sceneRef.current;
    if (!manager) return;

    try {
      setMapNotice('Encoding 16-bit grayscale PNG...');
      const { heights, resolution } = manager.getHeightfieldSnapshot();
      const pngBytes = await encodeHeightmapTo16BitPng(heights, resolution);
      const copy = new Uint8Array(pngBytes.byteLength);
      copy.set(pngBytes);
      const blob = new Blob([copy], { type: 'image/png' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${useAppStore.getState().worldSeed}-heightmap-16bit.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMapNotice(`Exported ${resolution}×${resolution} 16-bit PNG`);
    } catch (err) {
      setMapNotice(err instanceof Error ? err.message : 'Heightmap export failed');
    }
  }, [setMapNotice]);

  const applyDeserializedCsMap = useCallback(
    async (bytes: Uint8Array, sourceLabel: string) => {
      const client = workerRef.current;
      const manager = sceneRef.current;
      if (!client || !manager) return;

      hydroSurgeTokenRef.current += 1;
      setGenerationState(
        true,
        { stage: 'terrain', label: `Loading ${sourceLabel}...`, percent: 40 },
        null,
      );

      try {
        const decoded = await deserializeCsMap(bytes);
        const m = decoded.manifest;

        setWorldSeed(m.seed);
        setMapPreset(m.preset);
        setBiome(m.biome);
        setSeaLevel(m.seaLevel);
        setErosionStrength(m.erosionStrength);

        manager.applyGeneratedMap(decoded.mapData, {
          preset: m.preset,
          biome: m.biome,
          seed: m.seed,
          packedTrees: decoded.packedTrees,
          roadGraphSnapshot: decoded.roadGraph,
          restoredZones: decoded.zones,
          restoredPloppables: decoded.ploppables,
        });
        manager.setBiome(m.biome);

        // Sync Worker's cached heightfield & hydrology sim with loaded map
        await client.syncHydrology({
          fullHeights: new Float32Array(decoded.mapData.heights),
          resolution: decoded.mapData.resolution,
          waterSources: m.waterSources,
          seaLevel: m.seaLevel,
          steps: 1,
        });

        setWaterSourceCount(m.waterSources.length);
        setMapStats(decoded.mapData.stats);
        setGenerationState(
          false,
          null,
          `Loaded ${sourceLabel} (${Math.round(decoded.packedTrees.length / 5).toLocaleString()} trees)`,
        );
      } catch (err) {
        setGenerationState(
          false,
          null,
          err instanceof Error ? err.message : 'Failed to load .csmap file',
        );
      }
    },
    [
      setBiome,
      setErosionStrength,
      setGenerationState,
      setMapPreset,
      setMapStats,
      setSeaLevel,
      setWaterSourceCount,
      setWorldSeed,
    ],
  );

  const handleSaveLocalMap = useCallback(async () => {
    const manager = sceneRef.current;
    if (!manager) return;

    try {
      setMapNotice('Compressing .csmap to browser storage...');
      const state = useAppStore.getState();
      const payload = manager.buildCsMapPayload({
        name: state.worldSeed,
        seed: state.worldSeed,
        preset: state.mapPreset,
        biome: state.biome,
        erosionStrength: state.erosionStrength,
      });
      const bytes = await serializeCsMap(payload);
      const saved = await saveMapToSlot(
        AUTOSAVE_SLOT_ID,
        {
          name: payload.manifest.name,
          seed: payload.manifest.seed,
          biome: payload.manifest.biome,
          savedAt: payload.manifest.savedAt,
        },
        bytes,
      );
      setLocalSaveInfo(true, saved.savedAt);
      setMapNotice(`Saved locally (${(saved.sizeBytes / 1024).toFixed(0)} KB gzipped)`);
    } catch (err) {
      setMapNotice(err instanceof Error ? err.message : 'Local save failed');
    }
  }, [setLocalSaveInfo, setMapNotice]);

  const handleLoadLocalMap = useCallback(async () => {
    try {
      const bytes = await loadMapFromSlot(AUTOSAVE_SLOT_ID);
      if (!bytes) {
        setMapNotice('No local Quick Save found yet.');
        return;
      }
      await applyDeserializedCsMap(bytes, 'Quick Save');
    } catch (err) {
      setMapNotice(err instanceof Error ? err.message : 'Failed to read Quick Save');
    }
  }, [applyDeserializedCsMap, setMapNotice]);

  const handleExportCsMap = useCallback(async () => {
    const manager = sceneRef.current;
    if (!manager) return;

    try {
      setMapNotice('Packing gzipped .csmap bundle...');
      const state = useAppStore.getState();
      const payload = manager.buildCsMapPayload({
        name: state.worldSeed,
        seed: state.worldSeed,
        preset: state.mapPreset,
        biome: state.biome,
        erosionStrength: state.erosionStrength,
      });
      const bytes = await serializeCsMap(payload);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: 'application/gzip' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${state.worldSeed}.csmap`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMapNotice(`Exported ${state.worldSeed}.csmap (${(bytes.byteLength / 1024).toFixed(0)} KB)`);
    } catch (err) {
      setMapNotice(err instanceof Error ? err.message : 'Failed to export .csmap');
    }
  }, [setMapNotice]);

  const handleImportCsMap = useCallback(
    async (file: File) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await applyDeserializedCsMap(bytes, file.name);
    },
    [applyDeserializedCsMap],
  );

  // Check IndexedDB for existing Quick Save on startup
  useEffect(() => {
    void listMapSlots()
      .then((slots) => {
        const slot = slots.find((s) => s.id === AUTOSAVE_SLOT_ID);
        if (slot) setLocalSaveInfo(true, slot.savedAt);
      })
      .catch(() => undefined);
  }, [setLocalSaveInfo]);

  // Mount Three.js WebGL2 SceneManager once
  useEffect(() => {
    const container = viewportRef.current;
    if (!container) return;

    let manager: SceneManager | null = null;
    try {
      manager = new SceneManager(container, INITIAL_TOOL_SETTINGS, {
        onTelemetry: (
          stats,
          camera,
          visibleChunks,
          treeCount,
          visibleTrees,
          roadNodeCount,
          roadSegmentCount,
          cityMetrics,
          trafficTelemetry,
        ) =>
          updateTelemetry(
            stats,
            camera,
            visibleChunks,
            treeCount,
            visibleTrees,
            roadNodeCount,
            roadSegmentCount,
            cityMetrics,
            trafficTelemetry,
          ),
        onTimeOfDayChange: (hours) => setTimeOfDayHours(hours),
        onContextError: (msg) => setContextError(msg || null),
        onHoverChange: (hover) => setHoverTelemetry(hover),
        onRoadDraftChange: (draft) => setRoadDraft(draft),
        onHistoryChange: (snap) => setHistory(snap),
        onTerrainStrokeCommitted: handleTerrainStrokeCommitted,
        onWaterSourcesChanged: handleWaterSourcesChanged,
        onTreeCountChanged: (count) => setTreeCount(count),
        onRoadGraphChanged: (nodes, segs) => setRoadCounts(nodes, segs),
        onCityMetricsChanged: (metrics) => setCityMetrics(metrics),
        onCitySimChanged: (simMetrics) => setCitySimMetrics(simMetrics),
        onFollowVehicleChanged: (following) => setFollowingVehicle(following),
      });
      sceneRef.current = manager;
    } catch (err) {
      setContextError(err instanceof Error ? err.message : 'Failed to initialize WebGL2');
    }

    return () => {
      manager?.dispose();
      sceneRef.current = null;
    };
  }, [
    handleTerrainStrokeCommitted,
    handleWaterSourcesChanged,
    setCityMetrics,
    setCitySimMetrics,
    setContextError,
    setFollowingVehicle,
    setHistory,
    setHoverTelemetry,
    setRoadCounts,
    setRoadDraft,
    setTimeOfDayHours,
    setTreeCount,
    updateTelemetry,
  ]);

  // Mount World Web Worker, trigger initial procedural map build, and run heartbeat
  useEffect(() => {
    let active = true;
    const client = new WorldWorkerClient((message) => {
      if (!active) return;
      setWorkerStatus({ state: 'error', errorMessage: message });
    });
    workerRef.current = client;

    const runHeartbeat = async () => {
      try {
        const res = await client.ping();
        if (!active) return;
        setWorkerStatus({
          state: 'ready',
          latencyMs: res.latencyMs,
          tickCount: res.tickCount,
          lastHeartbeatAt: Date.now(),
          errorMessage: null,
        });
      } catch (err) {
        if (!active) return;
        setWorkerStatus({
          state: 'error',
          errorMessage: err instanceof Error ? err.message : 'Worker ping failed',
        });
      }
    };

    const initialSeed = useAppStore.getState().worldSeed;
    void client
      .init(initialSeed, MAP_SIZE_METERS, MAP_TOTAL_TILES)
      .then(async () => {
        if (!active) return;
        setWorkerStatus({ state: 'ready', seed: initialSeed, errorMessage: null });
        await runHeartbeat();
        if (active) {
          await runMapGeneration();
        }
      })
      .catch((err) => {
        if (!active) return;
        setWorkerStatus({
          state: 'error',
          errorMessage: err instanceof Error ? err.message : 'Worker init failed',
        });
      });

    const intervalId = window.setInterval(() => {
      void runHeartbeat();
    }, 4000);

    return () => {
      active = false;
      hydroSurgeTokenRef.current += 1;
      window.clearInterval(intervalId);
      client.dispose();
      workerRef.current = null;
    };
  }, [runMapGeneration, setWorkerStatus]);

  // Sync UI state slices directly into SceneManager uniforms without re-mounting
  useEffect(() => {
    sceneRef.current?.setTimeOfDay(timeOfDayHours);
  }, [timeOfDayHours]);

  useEffect(() => {
    sceneRef.current?.setTimePlayback(isTimePlaying, timeSpeed);
  }, [isTimePlaying, timeSpeed]);

  useEffect(() => {
    sceneRef.current?.setBiome(biome);
  }, [biome]);

  useEffect(() => {
    sceneRef.current?.setInfoView(infoViewMode);
  }, [infoViewMode]);

  useEffect(() => {
    sceneRef.current?.setShowContours(showContours);
  }, [showContours]);

  useEffect(() => {
    sceneRef.current?.setShowTileGrid(showTileGrid);
  }, [showTileGrid]);

  useEffect(() => {
    sceneRef.current?.setFoliageVisible(showTrees);
  }, [showTrees]);

  useEffect(() => {
    sceneRef.current?.setTrafficVisible(showTraffic);
  }, [showTraffic]);

  useEffect(() => {
    sceneRef.current?.setSimSpeed(simSpeed);
  }, [simSpeed]);

  useEffect(() => {
    sceneRef.current?.setBloomEnabled(bloomEnabled);
  }, [bloomEnabled]);

  useEffect(() => {
    sceneRef.current?.setAudioEnabled(audioEnabled);
  }, [audioEnabled]);

  useEffect(() => {
    sceneRef.current?.setToolSettings(toolSettings);
  }, [toolSettings]);

  // Global keyboard shortcuts (1-5 tools, [ / ] brush size, Cmd/Ctrl+Z undo/redo, F3, M, Tab)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const tag = (document.activeElement as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.code === 'KeyZ') {
        event.preventDefault();
        if (event.shiftKey) sceneRef.current?.redo();
        else sceneRef.current?.undo();
        return;
      }
      if (mod && event.code === 'KeyY') {
        event.preventDefault();
        sceneRef.current?.redo();
        return;
      }

      if (event.code === 'F3') {
        event.preventDefault();
        toggleDebugPanel();
      } else if (event.code === 'KeyM') {
        event.preventDefault();
        toggleMapPanel();
      } else if (event.code === 'Tab') {
        event.preventDefault();
        toggleHudHidden();
      } else if (event.code === 'Digit1') {
        setActiveTool('inspect');
      } else if (event.code === 'Escape') {
        sceneRef.current?.stopFollowingVehicle();
        if (!sceneRef.current?.cancelRoadChain()) {
          setActiveTool('inspect');
        }
      } else if (event.code === 'Space') {
        event.preventDefault();
        const cur = useAppStore.getState().simSpeed;
        setSimSpeed(cur === 0 ? 1 : 0);
      } else if (event.code === 'KeyV') {
        event.preventDefault();
        sceneRef.current?.toggleFollowVehicle();
      } else if (event.code === 'Digit2') {
        setActiveTool('terraform');
      } else if (event.code === 'Digit3') {
        setActiveTool('water-source');
      } else if (event.code === 'Digit4') {
        setActiveTool('resource');
      } else if (event.code === 'Digit5') {
        setActiveTool('foliage');
      } else if (event.code === 'Digit6') {
        setActiveTool('roads');
      } else if (event.code === 'Digit7') {
        setActiveTool('bulldoze');
      } else if (event.code === 'Digit8') {
        setActiveTool('zone');
      } else if (event.code === 'Digit9') {
        setActiveTool('plop');
      } else if (event.code === 'KeyR' && useAppStore.getState().toolSettings.activeTool === 'plop') {
        event.preventDefault();
        rotatePloppable();
      } else if (event.code === 'PageUp') {
        event.preventDefault();
        stepRoadElevation(3);
      } else if (event.code === 'PageDown') {
        event.preventDefault();
        stepRoadElevation(-3);
      } else if (event.code === 'BracketLeft') {
        setBrushRadius(useAppStore.getState().toolSettings.brushRadius - 15);
      } else if (event.code === 'BracketRight') {
        setBrushRadius(useAppStore.getState().toolSettings.brushRadius + 15);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    rotatePloppable,
    setActiveTool,
    setBrushRadius,
    setSimSpeed,
    stepRoadElevation,
    toggleDebugPanel,
    toggleHudHidden,
    toggleMapPanel,
  ]);

  const handleResetCamera = useCallback(() => {
    sceneRef.current?.resetCamera();
  }, []);

  const handleUndo = useCallback(() => {
    sceneRef.current?.undo();
  }, []);

  const handleRedo = useCallback(() => {
    sceneRef.current?.redo();
  }, []);

  const handleGrowShowcaseCity = useCallback(() => {
    const manager = sceneRef.current;
    if (!manager) return;
    const res = manager.growShowcaseCity();
    setMapNotice(
      `Grew ${res.buildingCount} buildings (~${res.estimatedPopulation.toLocaleString()} pop) — try Dusk or Night!`,
    );
  }, [setMapNotice]);

  const handleClearCity = useCallback(() => {
    sceneRef.current?.clearZonesAndBuildings();
  }, []);

  const handleToggleFollowVehicle = useCallback(() => {
    sceneRef.current?.toggleFollowVehicle();
  }, []);

  return (
    <main className="app-shell">
      <div ref={viewportRef} className="viewport-canvas-host" />

      {contextError ? (
        <div className="error-backdrop" role="alert">
          <div className="glass-panel error-card">
            <h2>WebGL2 Viewport Unavailable</h2>
            <p>{contextError}</p>
          </div>
        </div>
      ) : (
        <HudOverlay
          onResetCamera={handleResetCamera}
          onGenerateMap={runMapGeneration}
          onLaunchGalleryPreset={handleLaunchGalleryPreset}
          onSeaLevelCommit={handleSeaLevelCommit}
          onImportHeightmap={handleImportHeightmap}
          onExportHeightmap={handleExportHeightmap}
          onSaveLocalMap={handleSaveLocalMap}
          onLoadLocalMap={handleLoadLocalMap}
          onExportCsMap={handleExportCsMap}
          onImportCsMap={handleImportCsMap}
          onGrowShowcaseCity={handleGrowShowcaseCity}
          onClearCity={handleClearCity}
          onToggleFollowVehicle={handleToggleFollowVehicle}
          onUndo={handleUndo}
          onRedo={handleRedo}
        />
      )}
    </main>
  );
}
