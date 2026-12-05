import type {
  GenerationProgress,
  WorldWorkerRequest,
  WorldWorkerResponse,
} from '../core/types';
import type { GridRect } from '../map/heightfield';
import type { GeneratedMapData, MapGenConfig, WaterSourceSpec } from '../map/types';

interface PendingRequest {
  resolve: (response: WorldWorkerResponse) => void;
  reject: (reason: Error) => void;
  onProgress?: (progress: GenerationProgress) => void;
}

/**
 * Typed Promise-based RPC wrapper around the headless World Web Worker,
 * supporting progress callbacks and zero-copy Transferable ArrayBuffers.
 */
export class WorldWorkerClient {
  private readonly worker: Worker;
  private readonly pending = new Map<number, PendingRequest>();
  private nextRequestId = 1;
  private disposed = false;

  constructor(onRuntimeError?: (message: string) => void) {
    this.worker = new Worker(new URL('./world.worker.ts', import.meta.url), {
      type: 'module',
    });

    this.worker.addEventListener('message', (event: MessageEvent<WorldWorkerResponse>) => {
      const msg = event.data;
      const entry = this.pending.get(msg.requestId);
      if (!entry) return;

      if (msg.type === 'progress') {
        entry.onProgress?.(msg.payload);
        return;
      }

      this.pending.delete(msg.requestId);
      if (msg.type === 'error') {
        entry.reject(new Error(msg.payload.message));
      } else {
        entry.resolve(msg);
      }
    });

    this.worker.addEventListener('error', (event: ErrorEvent) => {
      const errMsg = event.message || 'World worker encountered an uncaught error';
      onRuntimeError?.(errMsg);
      for (const [, entry] of this.pending) {
        entry.reject(new Error(errMsg));
      }
      this.pending.clear();
    });
  }

  public async init(seed: string, mapSizeMeters: number, tileCount: number): Promise<{
    seed: string;
    numericSeed: number;
    readyAt: number;
  }> {
    const response = await this.send({
      type: 'init',
      requestId: this.nextRequestId++,
      payload: { seed, mapSizeMeters, tileCount },
    });

    if (response.type !== 'initialized') {
      throw new Error(`Unexpected worker response type: ${response.type}`);
    }
    return response.payload;
  }

  public async ping(): Promise<{ latencyMs: number; tickCount: number }> {
    const sentAt = performance.now();
    const response = await this.send({
      type: 'ping',
      requestId: this.nextRequestId++,
      payload: { sentAt },
    });

    if (response.type !== 'pong') {
      throw new Error(`Unexpected worker response type: ${response.type}`);
    }

    const latencyMs = Math.max(0, performance.now() - response.payload.sentAt);
    return {
      latencyMs: Number(latencyMs.toFixed(2)),
      tickCount: response.payload.tickCount,
    };
  }

  public async generateMap(
    config: MapGenConfig,
    onProgress?: (progress: GenerationProgress) => void,
  ): Promise<GeneratedMapData> {
    const response = await this.send(
      {
        type: 'generateMap',
        requestId: this.nextRequestId++,
        payload: { config },
      },
      undefined,
      onProgress,
    );

    if (response.type !== 'mapGenerated') {
      throw new Error(`Unexpected worker response type: ${response.type}`);
    }
    return response.payload;
  }

  public async importHeightmap(
    heights: Float32Array,
    resolution: number,
    seaLevel: number,
    seed: string,
    onProgress?: (progress: GenerationProgress) => void,
  ): Promise<GeneratedMapData> {
    const response = await this.send(
      {
        type: 'importHeightmap',
        requestId: this.nextRequestId++,
        payload: { heights, resolution, seaLevel, seed },
      },
      [heights.buffer],
      onProgress,
    );

    if (response.type !== 'mapGenerated') {
      throw new Error(`Unexpected worker response type: ${response.type}`);
    }
    return response.payload;
  }

  public async updateSeaLevel(
    seaLevel: number,
    onProgress?: (progress: GenerationProgress) => void,
  ): Promise<GeneratedMapData> {
    const response = await this.send(
      {
        type: 'updateSeaLevel',
        requestId: this.nextRequestId++,
        payload: { seaLevel },
      },
      undefined,
      onProgress,
    );

    if (response.type !== 'mapGenerated') {
      throw new Error(`Unexpected worker response type: ${response.type}`);
    }
    return response.payload;
  }

  public async syncHydrology(options: {
    heightPatch?: { rect: GridRect; patch: Float32Array };
    fullHeights?: Float32Array;
    resolution?: number;
    waterSources?: WaterSourceSpec[];
    seaLevel?: number;
    steps: number;
  }): Promise<{ waterData: Float32Array; waterResolution: number; seaLevel: number }> {
    const transfer: Transferable[] = [];
    if (options.heightPatch) transfer.push(options.heightPatch.patch.buffer);
    if (options.fullHeights) transfer.push(options.fullHeights.buffer);

    const response = await this.send(
      {
        type: 'syncHydrology',
        requestId: this.nextRequestId++,
        payload: options,
      },
      transfer,
    );

    if (response.type !== 'waterUpdated') {
      throw new Error(`Unexpected worker response type: ${response.type}`);
    }
    return response.payload;
  }

  public async stepHydrology(
    steps = 12,
  ): Promise<{ waterData: Float32Array; waterResolution: number; seaLevel: number }> {
    const response = await this.send({
      type: 'stepHydrology',
      requestId: this.nextRequestId++,
      payload: { steps },
    });

    if (response.type !== 'waterUpdated') {
      throw new Error(`Unexpected worker response type: ${response.type}`);
    }
    return response.payload;
  }

  private send(
    request: WorldWorkerRequest,
    transfer?: Transferable[],
    onProgress?: (progress: GenerationProgress) => void,
  ): Promise<WorldWorkerResponse> {
    if (this.disposed) {
      return Promise.reject(new Error('WorldWorkerClient has been disposed'));
    }

    return new Promise<WorldWorkerResponse>((resolve, reject) => {
      this.pending.set(request.requestId, { resolve, reject, onProgress });
      if (transfer && transfer.length > 0) {
        this.worker.postMessage(request, transfer);
      } else {
        this.worker.postMessage(request);
      }
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [, entry] of this.pending) {
      entry.reject(new Error('WorldWorkerClient disposed before response'));
    }
    this.pending.clear();
    this.worker.terminate();
  }
}
