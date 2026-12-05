import { hashSeed } from '../core/prng';
import type {
  GenerationProgress,
  WorldWorkerRequest,
  WorldWorkerResponse,
} from '../core/types';
import { applySubRectFloat32, buildNormalSplatBuffer } from '../map/heightfield';
import { HydrologySim, WATER_SIM_RESOLUTION } from '../map/hydrology';
import {
  RESOURCE_RESOLUTION,
  buildResourceMap,
  computeMapStats,
  generateTerrainBase,
} from '../map/mapGenerator';
import type { WaterSourceSpec } from '../map/types';

interface WorkerScopeLike {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<WorldWorkerRequest>) => void,
  ): void;
  postMessage(message: WorldWorkerResponse, transfer?: Transferable[]): void;
}

const workerScope = globalThis as unknown as WorkerScopeLike;

let activeSeed = 'skylines-bay-01';
let numericSeed = hashSeed(activeSeed);
let tickCount = 0;

// Cached live world state inside the Worker for instant incremental hydrology & sea-level updates
let cachedHeights: Float32Array | null = null;
let cachedResolution = 0;
let cachedWaterSources: WaterSourceSpec[] = [];
let cachedHydro: HydrologySim | null = null;

function post(message: WorldWorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    workerScope.postMessage(message, transfer);
  } else {
    workerScope.postMessage(message);
  }
}

function reportProgress(requestId: number, payload: GenerationProgress): void {
  post({ type: 'progress', requestId, payload });
}

function finalizeAndTransferMap(
  requestId: number,
  heights: Float32Array,
  resolution: number,
  seaLevel: number,
  seed: string,
  waterSources: WaterSourceSpec[],
  startTimeMs: number,
): void {
  cachedHeights = new Float32Array(heights);
  cachedResolution = resolution;
  cachedWaterSources = waterSources.map((s) => ({ ...s }));

  reportProgress(requestId, {
    stage: 'hydrology',
    label: 'Simulating rivers & coastal hydrology...',
    percent: 72,
  });

  const hydro = new HydrologySim(
    heights,
    resolution,
    seaLevel,
    waterSources,
    WATER_SIM_RESOLUTION,
  );
  hydro.bakeSteadyState(240);
  cachedHydro = hydro;
  const waterData = hydro.packWaterData();

  reportProgress(requestId, {
    stage: 'resources',
    label: 'Computing normals & natural resources...',
    percent: 90,
  });

  const normalSplat = buildNormalSplatBuffer(heights, resolution);
  const resources = buildResourceMap(heights, resolution, seaLevel, seed);
  const generationMs = performance.now() - startTimeMs;
  const stats = computeMapStats(
    heights,
    resolution,
    seaLevel,
    waterData,
    WATER_SIM_RESOLUTION,
    generationMs,
  );

  post(
    {
      type: 'mapGenerated',
      requestId,
      payload: {
        resolution,
        waterResolution: WATER_SIM_RESOLUTION,
        resourceResolution: RESOURCE_RESOLUTION,
        seaLevel,
        heights,
        normalSplat,
        resources,
        waterData,
        waterSources,
        stats,
      },
    },
    [heights.buffer, normalSplat.buffer, resources.buffer, waterData.buffer],
  );
}

workerScope.addEventListener('message', (event: MessageEvent<WorldWorkerRequest>) => {
  const msg = event.data;

  try {
    switch (msg.type) {
      case 'init': {
        activeSeed = msg.payload.seed;
        numericSeed = hashSeed(activeSeed);
        tickCount = 0;
        post({
          type: 'initialized',
          requestId: msg.requestId,
          payload: {
            seed: activeSeed,
            numericSeed,
            mapSizeMeters: msg.payload.mapSizeMeters,
            tileCount: msg.payload.tileCount,
            readyAt: Date.now(),
          },
        });
        break;
      }
      case 'ping': {
        tickCount += 1;
        post({
          type: 'pong',
          requestId: msg.requestId,
          payload: {
            sentAt: msg.payload.sentAt,
            workerTime: performance.now(),
            tickCount,
          },
        });
        break;
      }
      case 'generateMap': {
        const startMs = performance.now();
        const { config } = msg.payload;
        activeSeed = config.seed;
        numericSeed = hashSeed(activeSeed);

        reportProgress(msg.requestId, {
          stage: 'terrain',
          label:
            config.erosionStrength > 0.01
              ? 'Synthesizing terrain & hydraulic erosion...'
              : 'Synthesizing terrain heightfield...',
          percent: 25,
        });

        const base = generateTerrainBase(config);
        finalizeAndTransferMap(
          msg.requestId,
          base.heights,
          base.resolution,
          config.seaLevel,
          config.seed,
          base.waterSources,
          startMs,
        );
        break;
      }
      case 'importHeightmap': {
        const startMs = performance.now();
        const { heights, resolution, seaLevel, seed } = msg.payload;
        activeSeed = seed;
        numericSeed = hashSeed(seed);

        reportProgress(msg.requestId, {
          stage: 'terrain',
          label: 'Processing imported 16-bit heightmap...',
          percent: 30,
        });

        finalizeAndTransferMap(
          msg.requestId,
          heights,
          resolution,
          seaLevel,
          seed,
          [],
          startMs,
        );
        break;
      }
      case 'updateSeaLevel': {
        if (!cachedHeights || cachedResolution === 0) {
          throw new Error('No map loaded in worker for sea level update');
        }
        const startMs = performance.now();
        const heightsCopy = new Float32Array(cachedHeights);
        finalizeAndTransferMap(
          msg.requestId,
          heightsCopy,
          cachedResolution,
          msg.payload.seaLevel,
          activeSeed,
          cachedWaterSources,
          startMs,
        );
        break;
      }
      case 'syncHydrology': {
        const p = msg.payload;
        if (p.fullHeights && p.resolution) {
          cachedHeights = new Float32Array(p.fullHeights);
          cachedResolution = p.resolution;
          cachedWaterSources = p.waterSources ? p.waterSources.map((s) => ({ ...s })) : [];
          cachedHydro = new HydrologySim(
            cachedHeights,
            cachedResolution,
            p.seaLevel ?? 0,
            cachedWaterSources,
            WATER_SIM_RESOLUTION,
          );
        } else {
          if (!cachedHeights || !cachedHydro) {
            throw new Error('Hydrology engine not initialized');
          }
          if (p.heightPatch) {
            applySubRectFloat32(
              cachedHeights,
              cachedResolution,
              p.heightPatch.rect,
              p.heightPatch.patch,
            );
            cachedHydro.syncTerrain(cachedHeights, cachedResolution);
          }
          if (p.waterSources) {
            cachedWaterSources = p.waterSources.map((s) => ({ ...s }));
            cachedHydro.sources = cachedWaterSources.map((s) => ({ ...s }));
          }
          if (p.seaLevel !== undefined) {
            cachedHydro.seaLevel = p.seaLevel;
          }
        }

        const steps = Math.max(0, Math.min(300, p.steps));
        for (let i = 0; i < steps; i++) {
          cachedHydro.step(0.24);
        }

        const waterData = cachedHydro.packWaterData();
        post(
          {
            type: 'waterUpdated',
            requestId: msg.requestId,
            payload: {
              waterData,
              waterResolution: cachedHydro.resolution,
              seaLevel: cachedHydro.seaLevel,
            },
          },
          [waterData.buffer],
        );
        break;
      }
      case 'stepHydrology': {
        if (!cachedHydro) {
          throw new Error('Hydrology engine not initialized');
        }
        const steps = Math.max(1, Math.min(120, msg.payload.steps));
        for (let i = 0; i < steps; i++) {
          cachedHydro.step(0.24);
        }
        const waterData = cachedHydro.packWaterData();
        post(
          {
            type: 'waterUpdated',
            requestId: msg.requestId,
            payload: {
              waterData,
              waterResolution: cachedHydro.resolution,
              seaLevel: cachedHydro.seaLevel,
            },
          },
          [waterData.buffer],
        );
        break;
      }
    }
  } catch (err) {
    post({
      type: 'error',
      requestId: msg.requestId,
      payload: {
        message: err instanceof Error ? err.message : 'Unknown worker error',
      },
    });
  }
});
