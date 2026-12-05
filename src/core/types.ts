import type { GeneratedMapData, MapGenConfig, WaterSourceSpec } from '../map/types';
import type { GridRect } from '../map/heightfield';

export type WorkerConnectionState = 'connecting' | 'ready' | 'error';

export interface RenderStats {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  rendererLabel: string;
}

export interface CameraTelemetry {
  targetX: number;
  targetZ: number;
  distance: number;
  altitude: number;
  yawDeg: number;
  pitchDeg: number;
  activeTileX: number;
  activeTileZ: number;
  insidePlayable: boolean;
}

export interface WorkerStatus {
  state: WorkerConnectionState;
  latencyMs: number;
  tickCount: number;
  seed: string;
  lastHeartbeatAt: number | null;
  errorMessage: string | null;
}

export type TimePresetId = 'dawn' | 'morning' | 'noon' | 'golden' | 'dusk' | 'night';

export interface TimePreset {
  id: TimePresetId;
  label: string;
  hours: number;
}

export const TIME_PRESETS: readonly TimePreset[] = [
  { id: 'dawn', label: 'Dawn', hours: 6.15 },
  { id: 'morning', label: 'Morning', hours: 9.5 },
  { id: 'noon', label: 'Noon', hours: 12.5 },
  { id: 'golden', label: 'Golden', hours: 16.6 },
  { id: 'dusk', label: 'Dusk', hours: 18.6 },
  { id: 'night', label: 'Night', hours: 22.5 },
];

export interface GenerationProgress {
  stage: 'terrain' | 'erosion' | 'hydrology' | 'resources' | 'done';
  label: string;
  percent: number;
}

export type WorldWorkerRequest =
  | {
      type: 'init';
      requestId: number;
      payload: {
        seed: string;
        mapSizeMeters: number;
        tileCount: number;
      };
    }
  | {
      type: 'ping';
      requestId: number;
      payload: {
        sentAt: number;
      };
    }
  | {
      type: 'generateMap';
      requestId: number;
      payload: {
        config: MapGenConfig;
      };
    }
  | {
      type: 'importHeightmap';
      requestId: number;
      payload: {
        heights: Float32Array;
        resolution: number;
        seaLevel: number;
        seed: string;
      };
    }
  | {
      type: 'updateSeaLevel';
      requestId: number;
      payload: {
        seaLevel: number;
      };
    }
  | {
      type: 'syncHydrology';
      requestId: number;
      payload: {
        heightPatch?: {
          rect: GridRect;
          patch: Float32Array;
        };
        fullHeights?: Float32Array;
        resolution?: number;
        waterSources?: WaterSourceSpec[];
        seaLevel?: number;
        steps: number;
      };
    }
  | {
      type: 'stepHydrology';
      requestId: number;
      payload: {
        steps: number;
      };
    };

export type WorldWorkerResponse =
  | {
      type: 'initialized';
      requestId: number;
      payload: {
        seed: string;
        numericSeed: number;
        mapSizeMeters: number;
        tileCount: number;
        readyAt: number;
      };
    }
  | {
      type: 'pong';
      requestId: number;
      payload: {
        sentAt: number;
        workerTime: number;
        tickCount: number;
      };
    }
  | {
      type: 'progress';
      requestId: number;
      payload: GenerationProgress;
    }
  | {
      type: 'mapGenerated';
      requestId: number;
      payload: GeneratedMapData;
    }
  | {
      type: 'waterUpdated';
      requestId: number;
      payload: {
        waterData: Float32Array;
        waterResolution: number;
        seaLevel: number;
      };
    }
  | {
      type: 'error';
      requestId: number;
      payload: {
        message: string;
      };
    };
