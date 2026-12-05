import { MAP_HALF_SIZE_METERS, MAP_SIZE_METERS } from '../core/constants';
import type { WaterSourceSpec } from './types';

export const WATER_SIM_RESOLUTION = 256;

/**
 * Shallow-water virtual-pipe hydrology simulator (256x256 grid, ~20m cells).
 * Models ocean basins, mountain spring water sources, flowing rivers with current vectors,
 * and open coastal outflow boundaries while guaranteeing non-negative water volume.
 */
export class HydrologySim {
  public readonly resolution: number;
  public readonly cellSize: number;
  public readonly terrainH: Float32Array;
  public readonly depth: Float32Array;
  public readonly fluxL: Float32Array;
  public readonly fluxR: Float32Array;
  public readonly fluxT: Float32Array;
  public readonly fluxB: Float32Array;
  public readonly velX: Float32Array;
  public readonly velZ: Float32Array;

  public seaLevel: number;
  public sources: WaterSourceSpec[];

  constructor(
    highResHeights: Float32Array,
    heightRes: number,
    seaLevel: number,
    sources: WaterSourceSpec[],
    resolution = WATER_SIM_RESOLUTION,
  ) {
    this.resolution = resolution;
    this.cellSize = MAP_SIZE_METERS / resolution;
    this.seaLevel = seaLevel;
    this.sources = sources.map((s) => ({ ...s }));

    const count = resolution * resolution;
    this.terrainH = new Float32Array(count);
    this.depth = new Float32Array(count);
    this.fluxL = new Float32Array(count);
    this.fluxR = new Float32Array(count);
    this.fluxT = new Float32Array(count);
    this.fluxB = new Float32Array(count);
    this.velX = new Float32Array(count);
    this.velZ = new Float32Array(count);

    this.syncTerrain(highResHeights, heightRes);
    this.resetWater();
  }

  /**
   * Downsamples the 1025x1025 heightfield onto the 256x256 hydrology grid using
   * a riverbed-preserving blend (weighted toward local min so narrow channels stay open).
   */
  public syncTerrain(highResHeights: Float32Array, heightRes: number): void {
    const res = this.resolution;
    const scale = (heightRes - 1) / (res - 1);

    for (let z = 0; z < res; z++) {
      const hzCenter = z * scale;
      const z0 = Math.max(0, Math.floor(hzCenter - 1));
      const z1 = Math.min(heightRes - 1, Math.ceil(hzCenter + 1));

      for (let x = 0; x < res; x++) {
        const hxCenter = x * scale;
        const x0 = Math.max(0, Math.floor(hxCenter - 1));
        const x1 = Math.min(heightRes - 1, Math.ceil(hxCenter + 1));

        let minH = Infinity;
        let sumH = 0;
        let samples = 0;
        for (let hz = z0; hz <= z1; hz++) {
          const row = hz * heightRes;
          for (let hx = x0; hx <= x1; hx++) {
            const h = highResHeights[row + hx]!;
            if (h < minH) minH = h;
            sumH += h;
            samples += 1;
          }
        }

        const avgH = sumH / Math.max(1, samples);
        this.terrainH[z * res + x] = avgH * 0.65 + minH * 0.35;
      }
    }
  }

  public resetWater(): void {
    const count = this.resolution * this.resolution;
    this.fluxL.fill(0);
    this.fluxR.fill(0);
    this.fluxT.fill(0);
    this.fluxB.fill(0);
    this.velX.fill(0);
    this.velZ.fill(0);

    for (let i = 0; i < count; i++) {
      const belowSea = this.seaLevel - this.terrainH[i]!;
      this.depth[i] = belowSea > 0 ? belowSea : 0;
    }
  }

  /**
   * Advances the shallow-water virtual-pipe simulation by one stable timestep.
   */
  public step(dt = 0.22): void {
    const res = this.resolution;
    const cellArea = this.cellSize * this.cellSize;
    const pipeAccel = (dt * 9.81 * this.cellSize) / 1.0; // cross-section = cellSize * 1m unit
    const damping = 0.965;

    // 1. Apply mountain/river water sources (target-level equilibration prevents runaway flooding)
    for (const src of this.sources) {
      const gxCenter = ((src.x + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS) * (res - 1);
      const gzCenter = ((src.z + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS) * (res - 1);
      const cellRad = Math.max(1, Math.ceil(src.radius / this.cellSize));

      const x0 = Math.max(1, Math.floor(gxCenter - cellRad));
      const x1 = Math.min(res - 2, Math.ceil(gxCenter + cellRad));
      const z0 = Math.max(1, Math.floor(gzCenter - cellRad));
      const z1 = Math.min(res - 2, Math.ceil(gzCenter + cellRad));

      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const dist = Math.hypot(x - gxCenter, z - gzCenter);
          if (dist > cellRad) continue;
          const falloff = 1 - dist / (cellRad + 0.001);
          const idx = z * res + x;
          const targetDepth = Math.max(0, src.targetLevel - this.terrainH[idx]!);
          const current = this.depth[idx]!;
          this.depth[idx] = current + (targetDepth - current) * src.strength * falloff * 0.45;
        }
      }
    }

    // 2. Open ocean boundary relaxation around outer edge
    for (let i = 0; i < res; i++) {
      const edges = [i, (res - 1) * res + i, i * res, i * res + (res - 1)];
      for (const idx of edges) {
        const target = Math.max(0, this.seaLevel - this.terrainH[idx]!);
        const curr = this.depth[idx]!;
        this.depth[idx] = curr + (target - curr) * 0.4;
      }
    }

    // 3. Compute virtual pipe outflows from hydrostatic surface height differences
    for (let z = 0; z < res; z++) {
      const row = z * res;
      for (let x = 0; x < res; x++) {
        const idx = row + x;
        const d = this.depth[idx]!;
        if (d <= 0.0005) {
          this.fluxL[idx] = 0;
          this.fluxR[idx] = 0;
          this.fluxT[idx] = 0;
          this.fluxB[idx] = 0;
          continue;
        }

        const surfaceH = this.terrainH[idx]! + d;

        let fL =
          x > 0
            ? Math.max(0, this.fluxL[idx]! * damping + pipeAccel * (surfaceH - (this.terrainH[idx - 1]! + this.depth[idx - 1]!)))
            : 0;
        let fR =
          x < res - 1
            ? Math.max(0, this.fluxR[idx]! * damping + pipeAccel * (surfaceH - (this.terrainH[idx + 1]! + this.depth[idx + 1]!)))
            : 0;
        let fT =
          z > 0
            ? Math.max(0, this.fluxT[idx]! * damping + pipeAccel * (surfaceH - (this.terrainH[idx - res]! + this.depth[idx - res]!)))
            : 0;
        let fB =
          z < res - 1
            ? Math.max(0, this.fluxB[idx]! * damping + pipeAccel * (surfaceH - (this.terrainH[idx + res]! + this.depth[idx + res]!)))
            : 0;

        // Volume conservation scaling factor K <= 1
        const totalOut = fL + fR + fT + fB;
        if (totalOut > 1e-6) {
          const maxAllowed = (d * cellArea) / dt;
          if (totalOut > maxAllowed) {
            const k = maxAllowed / totalOut;
            fL *= k;
            fR *= k;
            fT *= k;
            fB *= k;
          }
        }

        this.fluxL[idx] = fL;
        this.fluxR[idx] = fR;
        this.fluxT[idx] = fT;
        this.fluxB[idx] = fB;
      }
    }

    // 4. Update water depths & horizontal velocity vectors from net fluxes
    const invCellArea = 1 / cellArea;
    for (let z = 0; z < res; z++) {
      const row = z * res;
      for (let x = 0; x < res; x++) {
        const idx = row + x;
        const inFromL = x > 0 ? this.fluxR[idx - 1]! : 0;
        const inFromR = x < res - 1 ? this.fluxL[idx + 1]! : 0;
        const inFromT = z > 0 ? this.fluxB[idx - res]! : 0;
        const inFromB = z < res - 1 ? this.fluxT[idx + res]! : 0;

        const outL = this.fluxL[idx]!;
        const outR = this.fluxR[idx]!;
        const outT = this.fluxT[idx]!;
        const outB = this.fluxB[idx]!;

        const prevDepth = this.depth[idx]!;
        const netFlux = inFromL + inFromR + inFromT + inFromB - (outL + outR + outT + outB);
        const nextDepth = Math.max(0, prevDepth + netFlux * dt * invCellArea);
        this.depth[idx] = nextDepth < 0.001 ? 0 : nextDepth;

        const avgDepth = 0.5 * (prevDepth + nextDepth);
        if (avgDepth > 0.04) {
          const netFluxX = 0.5 * (inFromL - outL + outR - inFromR);
          const netFluxZ = 0.5 * (inFromT - outT + outB - inFromB);
          const denom = this.cellSize * Math.max(avgDepth, 0.35);
          this.velX[idx] = Math.max(-16, Math.min(16, netFluxX / denom));
          this.velZ[idx] = Math.max(-16, Math.min(16, netFluxZ / denom));
        } else {
          this.velX[idx] = 0;
          this.velZ[idx] = 0;
        }
      }
    }
  }

  /**
   * Fast-forwards hydrology ticks so rivers flow down carved beds into bays on frame 1.
   */
  public bakeSteadyState(steps = 240): void {
    for (let i = 0; i < steps; i++) {
      this.step(0.24);
    }
  }

  /**
   * Packs [surfaceY, depth, velX, velZ] into an RGBA Float32Array ready for GPU DataTexture.
   * Slight smoothing on surfaceY across shoreline transitions avoids terraced steps along rivers.
   */
  public packWaterData(): Float32Array {
    const res = this.resolution;
    const out = new Float32Array(res * res * 4);

    for (let z = 0; z < res; z++) {
      const row = z * res;
      for (let x = 0; x < res; x++) {
        const idx = row + x;
        const d = this.depth[idx]!;
        let surfaceY = this.terrainH[idx]! + d;

        // If dry cell adjacent to wet cell, borrow neighbor water surface elevation so bilinear
        // interpolation across the shoreline smoothly intersects the rising terrain bank!
        if (d <= 0.005) {
          let wetSum = 0;
          let wetCount = 0;
          const neighbors = [
            x > 0 ? idx - 1 : -1,
            x < res - 1 ? idx + 1 : -1,
            z > 0 ? idx - res : -1,
            z < res - 1 ? idx + res : -1,
          ];
          for (const n of neighbors) {
            if (n >= 0 && this.depth[n]! > 0.05) {
              wetSum += this.terrainH[n]! + this.depth[n]!;
              wetCount += 1;
            }
          }
          if (wetCount > 0) {
            surfaceY = wetSum / wetCount;
          } else {
            surfaceY = this.seaLevel - 2.0;
          }
        }

        const o = idx * 4;
        out[o] = surfaceY;
        out[o + 1] = d;
        out[o + 2] = this.velX[idx]!;
        out[o + 3] = this.velZ[idx]!;
      }
    }

    return out;
  }
}
