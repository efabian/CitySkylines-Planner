import {
  HEIGHTFIELD_RESOLUTION,
  MAP_HALF_SIZE_METERS,
  MAP_SIZE_METERS,
  TERRAIN_CHUNKS_PER_SIDE,
} from '../core/constants';

export interface ChunkElevationBounds {
  minY: number;
  maxY: number;
}

export interface GridRect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export function extractSubRectFloat32(
  src: Float32Array,
  resolution: number,
  rect: GridRect,
): Float32Array {
  const w = rect.x1 - rect.x0 + 1;
  const h = rect.z1 - rect.z0 + 1;
  const out = new Float32Array(w * h);
  for (let z = 0; z < h; z++) {
    const srcOff = (rect.z0 + z) * resolution + rect.x0;
    out.set(src.subarray(srcOff, srcOff + w), z * w);
  }
  return out;
}

export function applySubRectFloat32(
  dst: Float32Array,
  resolution: number,
  rect: GridRect,
  patch: Float32Array,
): void {
  const w = rect.x1 - rect.x0 + 1;
  const h = rect.z1 - rect.z0 + 1;
  for (let z = 0; z < h; z++) {
    const dstOff = (rect.z0 + z) * resolution + rect.x0;
    dst.set(patch.subarray(z * w, (z + 1) * w), dstOff);
  }
}

export function extractSubRectUint8(
  src: Uint8Array,
  resolution: number,
  rect: GridRect,
  channels = 4,
): Uint8Array {
  const w = rect.x1 - rect.x0 + 1;
  const h = rect.z1 - rect.z0 + 1;
  const rowBytes = w * channels;
  const out = new Uint8Array(rowBytes * h);
  for (let z = 0; z < h; z++) {
    const srcOff = ((rect.z0 + z) * resolution + rect.x0) * channels;
    out.set(src.subarray(srcOff, srcOff + rowBytes), z * rowBytes);
  }
  return out;
}

export function applySubRectUint8(
  dst: Uint8Array,
  resolution: number,
  rect: GridRect,
  patch: Uint8Array,
  channels = 4,
): void {
  const w = rect.x1 - rect.x0 + 1;
  const h = rect.z1 - rect.z0 + 1;
  const rowBytes = w * channels;
  for (let z = 0; z < h; z++) {
    const dstOff = ((rect.z0 + z) * resolution + rect.x0) * channels;
    dst.set(patch.subarray(z * rowBytes, (z + 1) * rowBytes), dstOff);
  }
}

/**
 * Authoritative CPU heightfield backing camera ground collision, raycasting,
 * normal/slope derivation, chunk frustum AABBs, and GPU texture sync.
 */
export class Heightfield {
  public readonly resolution: number;
  public readonly heights: Float32Array;
  public readonly cellSpacing: number;

  constructor(heights?: Float32Array, resolution = HEIGHTFIELD_RESOLUTION) {
    this.resolution = resolution;
    this.cellSpacing = MAP_SIZE_METERS / (resolution - 1);
    if (heights) {
      if (heights.length !== resolution * resolution) {
        throw new Error(
          `Heightfield buffer mismatch: expected ${resolution * resolution}, got ${heights.length}`,
        );
      }
      this.heights = heights;
    } else {
      this.heights = new Float32Array(resolution * resolution);
    }
  }

  public getAtGrid(gx: number, gz: number): number {
    const x = Math.max(0, Math.min(this.resolution - 1, gx));
    const z = Math.max(0, Math.min(this.resolution - 1, gz));
    return this.heights[z * this.resolution + x]!;
  }

  public setAtGrid(gx: number, gz: number, value: number): void {
    if (gx < 0 || gx >= this.resolution || gz < 0 || gz >= this.resolution) return;
    this.heights[gz * this.resolution + gx] = value;
  }

  /**
   * Fast bilinear height query in world meters. Clamps smoothly outside map bounds.
   */
  public sampleHeight(worldX: number, worldZ: number): number {
    const u = (worldX + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;
    const v = (worldZ + MAP_HALF_SIZE_METERS) / MAP_SIZE_METERS;

    const maxIdx = this.resolution - 1;
    const fx = Math.max(0, Math.min(maxIdx, u * maxIdx));
    const fz = Math.max(0, Math.min(maxIdx, v * maxIdx));

    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const x1 = Math.min(x0 + 1, maxIdx);
    const z1 = Math.min(z0 + 1, maxIdx);

    const tx = fx - x0;
    const tz = fz - z0;

    const row0 = z0 * this.resolution;
    const row1 = z1 * this.resolution;

    const h00 = this.heights[row0 + x0]!;
    const h10 = this.heights[row0 + x1]!;
    const h01 = this.heights[row1 + x0]!;
    const h11 = this.heights[row1 + x1]!;

    const hx0 = h00 + (h10 - h00) * tx;
    const hx1 = h01 + (h11 - h01) * tx;
    return hx0 + (hx1 - hx0) * tz;
  }

  /**
   * Central-difference unit surface normal at world (x, z).
   */
  public sampleNormal(worldX: number, worldZ: number): { x: number; y: number; z: number } {
    const eps = this.cellSpacing;
    const hL = this.sampleHeight(worldX - eps, worldZ);
    const hR = this.sampleHeight(worldX + eps, worldZ);
    const hU = this.sampleHeight(worldX, worldZ - eps);
    const hD = this.sampleHeight(worldX, worldZ + eps);

    const nx = hL - hR;
    const ny = 2 * eps;
    const nz = hU - hD;
    const invLen = 1 / Math.hypot(nx, ny, nz);
    return { x: nx * invLen, y: ny * invLen, z: nz * invLen };
  }

  public sampleSlopeDeg(worldX: number, worldZ: number): number {
    const n = this.sampleNormal(worldX, worldZ);
    return (Math.acos(Math.min(Math.max(n.y, -1), 1)) * 180) / Math.PI;
  }

  /**
   * Computes min/max elevation per CDLOD terrain chunk for accurate CPU frustum culling.
   */
  public computeChunkBounds(chunksPerSide = TERRAIN_CHUNKS_PER_SIDE): ChunkElevationBounds[] {
    const bounds: ChunkElevationBounds[] = [];
    const cellsPerChunk = (this.resolution - 1) / chunksPerSide;

    for (let cz = 0; cz < chunksPerSide; cz++) {
      const zStart = Math.floor(cz * cellsPerChunk);
      const zEnd = Math.min(this.resolution - 1, Math.ceil((cz + 1) * cellsPerChunk));

      for (let cx = 0; cx < chunksPerSide; cx++) {
        const xStart = Math.floor(cx * cellsPerChunk);
        const xEnd = Math.min(this.resolution - 1, Math.ceil((cx + 1) * cellsPerChunk));

        let minY = Infinity;
        let maxY = -Infinity;
        for (let z = zStart; z <= zEnd; z++) {
          const row = z * this.resolution;
          for (let x = xStart; x <= xEnd; x++) {
            const h = this.heights[row + x]!;
            if (h < minY) minY = h;
            if (h > maxY) maxY = h;
          }
        }
        bounds.push({ minY, maxY });
      }
    }
    return bounds;
  }
}

/**
 * Packs per-vertex normal (nx, nz), curvature/ambient occlusion, and normalized slope
 * into an RGBA8 texture (hardware LinearFilter on all WebGL2 GPUs).
 *   R: normal.x * 0.5 + 0.5
 *   G: normal.z * 0.5 + 0.5
 *   B: cavity / ambient occlusion [0..255]
 *   A: slope intensity (1 - normal.y) [0..255]
 */
export function buildNormalSplatBuffer(heights: Float32Array, resolution: number): Uint8Array {
  const out = new Uint8Array(resolution * resolution * 4);
  updateNormalSplatSubRegion(heights, resolution, out, {
    x0: 0,
    z0: 0,
    x1: resolution - 1,
    z1: resolution - 1,
  });
  return out;
}

/**
 * Updates packed RGBA8 normals, cavity AO, and slope strictly inside a dirty grid rectangle
 * (expanded by 1 texel for central-difference neighbors) for real-time 60fps sculpting.
 */
export function updateNormalSplatSubRegion(
  heights: Float32Array,
  resolution: number,
  out: Uint8Array,
  rect: GridRect,
): GridRect {
  const spacing = MAP_SIZE_METERS / (resolution - 1);
  const twoSpacing = spacing * 2;

  const minX = Math.max(0, rect.x0 - 1);
  const maxX = Math.min(resolution - 1, rect.x1 + 1);
  const minZ = Math.max(0, rect.z0 - 1);
  const maxZ = Math.min(resolution - 1, rect.z1 + 1);

  for (let z = minZ; z <= maxZ; z++) {
    const zPrev = z > 0 ? z - 1 : 0;
    const zNext = z < resolution - 1 ? z + 1 : resolution - 1;
    const row = z * resolution;
    const rowPrev = zPrev * resolution;
    const rowNext = zNext * resolution;

    for (let x = minX; x <= maxX; x++) {
      const xPrev = x > 0 ? x - 1 : 0;
      const xNext = x < resolution - 1 ? x + 1 : resolution - 1;

      const hC = heights[row + x]!;
      const hL = heights[row + xPrev]!;
      const hR = heights[row + xNext]!;
      const hU = heights[rowPrev + x]!;
      const hD = heights[rowNext + x]!;

      const nx = hL - hR;
      const ny = twoSpacing;
      const nz = hU - hD;
      const invLen = 1 / Math.hypot(nx, ny, nz);

      const unx = nx * invLen;
      const uny = ny * invLen;
      const unz = nz * invLen;

      const avgNeighbor = 0.25 * (hL + hR + hU + hD);
      const concavity = Math.max(-1, Math.min(1, (hC - avgNeighbor) / (spacing * 0.45)));
      const ao = Math.max(0.35, Math.min(1.0, 0.84 + concavity * 0.22));
      const slope = Math.max(0, Math.min(1, 1 - uny));

      const idx = (row + x) * 4;
      out[idx] = Math.round((unx * 0.5 + 0.5) * 255);
      out[idx + 1] = Math.round((unz * 0.5 + 0.5) * 255);
      out[idx + 2] = Math.round(ao * 255);
      out[idx + 3] = Math.round(slope * 255);
    }
  }

  return { x0: minX, z0: minZ, x1: maxX, z1: maxZ };
}
