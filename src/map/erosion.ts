import { createRng } from '../core/prng';

export interface ErosionOptions {
  dropletCount: number;
  maxLifetime: number;
  inertia: number;
  sedimentCapacityFactor: number;
  minSedimentCapacity: number;
  erodeSpeed: number;
  depositSpeed: number;
  evaporateSpeed: number;
  gravity: number;
  brushRadius: number;
  thermalIterations: number;
  talusSlopeMeters: number;
}

const DEFAULT_EROSION_OPTIONS: ErosionOptions = {
  dropletCount: 65000,
  maxLifetime: 48,
  inertia: 0.08,
  sedimentCapacityFactor: 3.6,
  minSedimentCapacity: 0.015,
  erodeSpeed: 0.28,
  depositSpeed: 0.28,
  evaporateSpeed: 0.02,
  gravity: 4.0,
  brushRadius: 2,
  thermalIterations: 5,
  talusSlopeMeters: 4.8,
};

interface BrushKernel {
  offsetsX: Int32Array;
  offsetsZ: Int32Array;
  weights: Float32Array;
}

function createErosionBrush(radius: number): BrushKernel {
  const ox: number[] = [];
  const oz: number[] = [];
  const w: number[] = [];
  let sum = 0;

  for (let dz = -radius; dz <= radius; dz++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const dist = Math.hypot(dx, dz);
      if (dist <= radius) {
        const weight = Math.max(0, 1 - dist / (radius + 0.0001));
        ox.push(dx);
        oz.push(dz);
        w.push(weight);
        sum += weight;
      }
    }
  }

  const weights = new Float32Array(w.length);
  for (let i = 0; i < w.length; i++) {
    weights[i] = sum > 0 ? w[i]! / sum : 0;
  }

  return {
    offsetsX: new Int32Array(ox),
    offsetsZ: new Int32Array(oz),
    weights,
  };
}

/**
 * Droplet-based hydraulic erosion carving realistic river gullies, mountain ridges,
 * and alluvial fans into a Float32Array heightfield.
 */
export function applyHydraulicErosion(
  heights: Float32Array,
  resolution: number,
  seed: string | number,
  strength = 1.0,
  customOptions: Partial<ErosionOptions> = {},
): void {
  if (strength <= 0.01) return;

  const opts: ErosionOptions = { ...DEFAULT_EROSION_OPTIONS, ...customOptions };
  const droplets = Math.round(opts.dropletCount * Math.max(0, Math.min(2, strength)));
  const rng = createRng(`${seed}:hydraulic-erosion`);
  const brush = createErosionBrush(opts.brushRadius);
  const brushLen = brush.weights.length;

  const margin = opts.brushRadius + 2;
  const maxCoord = resolution - margin - 1;

  for (let iter = 0; iter < droplets; iter++) {
    let posX = margin + rng.nextFloat() * (maxCoord - margin);
    let posZ = margin + rng.nextFloat() * (maxCoord - margin);
    let dirX = 0;
    let dirZ = 0;
    let speed = 1.0;
    let water = 1.0;
    let sediment = 0.0;

    for (let step = 0; step < opts.maxLifetime; step++) {
      const nodeX = Math.floor(posX);
      const nodeZ = Math.floor(posZ);
      const cellOffsetX = posX - nodeX;
      const cellOffsetZ = posZ - nodeZ;

      const idx00 = nodeZ * resolution + nodeX;
      const h00 = heights[idx00]!;
      const h10 = heights[idx00 + 1]!;
      const h01 = heights[idx00 + resolution]!;
      const h11 = heights[idx00 + resolution + 1]!;

      // Analytic bilinear gradient
      const gradX = (h10 - h00) * (1 - cellOffsetZ) + (h11 - h01) * cellOffsetZ;
      const gradZ = (h01 - h00) * (1 - cellOffsetX) + (h11 - h10) * cellOffsetX;
      const heightOld =
        h00 * (1 - cellOffsetX) * (1 - cellOffsetZ) +
        h10 * cellOffsetX * (1 - cellOffsetZ) +
        h01 * (1 - cellOffsetX) * cellOffsetZ +
        h11 * cellOffsetX * cellOffsetZ;

      dirX = dirX * opts.inertia - gradX * (1 - opts.inertia);
      dirZ = dirZ * opts.inertia - gradZ * (1 - opts.inertia);

      const dirLen = Math.hypot(dirX, dirZ);
      if (dirLen < 1e-6) {
        const angle = rng.nextFloat() * Math.PI * 2;
        dirX = Math.cos(angle);
        dirZ = Math.sin(angle);
      } else {
        dirX /= dirLen;
        dirZ /= dirLen;
      }

      posX += dirX;
      posZ += dirZ;

      if (posX < margin || posX >= maxCoord || posZ < margin || posZ >= maxCoord) {
        break;
      }

      const newNodeX = Math.floor(posX);
      const newNodeZ = Math.floor(posZ);
      const newOffX = posX - newNodeX;
      const newOffZ = posZ - newNodeZ;
      const nIdx = newNodeZ * resolution + newNodeX;

      const nh00 = heights[nIdx]!;
      const nh10 = heights[nIdx + 1]!;
      const nh01 = heights[nIdx + resolution]!;
      const nh11 = heights[nIdx + resolution + 1]!;

      const heightNew =
        nh00 * (1 - newOffX) * (1 - newOffZ) +
        nh10 * newOffX * (1 - newOffZ) +
        nh01 * (1 - newOffX) * newOffZ +
        nh11 * newOffX * newOffZ;

      const deltaHeight = heightNew - heightOld;
      const sedimentCapacity = Math.max(
        -deltaHeight * speed * water * opts.sedimentCapacityFactor,
        opts.minSedimentCapacity,
      );

      if (sediment > sedimentCapacity || deltaHeight > 0) {
        const amountToDeposit =
          deltaHeight > 0
            ? Math.min(deltaHeight, sediment)
            : (sediment - sedimentCapacity) * opts.depositSpeed;

        sediment -= amountToDeposit;

        heights[idx00]! += amountToDeposit * (1 - cellOffsetX) * (1 - cellOffsetZ);
        heights[idx00 + 1]! += amountToDeposit * cellOffsetX * (1 - cellOffsetZ);
        heights[idx00 + resolution]! += amountToDeposit * (1 - cellOffsetX) * cellOffsetZ;
        heights[idx00 + resolution + 1]! += amountToDeposit * cellOffsetX * cellOffsetZ;
      } else {
        const amountToErode = Math.min(
          (sedimentCapacity - sediment) * opts.erodeSpeed,
          -deltaHeight * 0.99,
        );

        for (let b = 0; b < brushLen; b++) {
          const bx = nodeX + brush.offsetsX[b]!;
          const bz = nodeZ + brush.offsetsZ[b]!;
          const bIdx = bz * resolution + bx;
          const weighedErode = amountToErode * brush.weights[b]!;
          heights[bIdx]! -= weighedErode;
        }
        sediment += amountToErode;
      }

      speed = Math.sqrt(Math.max(0.01, speed * speed + Math.max(-deltaHeight, 0) * opts.gravity));
      water *= 1 - opts.evaporateSpeed;
    }
  }

  applyThermalErosion(
    heights,
    resolution,
    Math.max(1, Math.round(opts.thermalIterations * strength)),
    opts.talusSlopeMeters,
  );
}

/**
 * Thermal talus relaxation pass removing jagged single-cell spikes while keeping dramatic cliffs.
 */
export function applyThermalErosion(
  heights: Float32Array,
  resolution: number,
  iterations = 4,
  talusThreshold = 4.8,
): void {
  const delta = new Float32Array(resolution * resolution);

  for (let iter = 0; iter < iterations; iter++) {
    delta.fill(0);

    for (let z = 1; z < resolution - 1; z++) {
      const row = z * resolution;
      for (let x = 1; x < resolution - 1; x++) {
        const idx = row + x;
        const h = heights[idx]!;

        const n0 = idx - 1;
        const n1 = idx + 1;
        const n2 = idx - resolution;
        const n3 = idx + resolution;

        const d0 = h - heights[n0]!;
        const d1 = h - heights[n1]!;
        const d2 = h - heights[n2]!;
        const d3 = h - heights[n3]!;

        let maxDiff = 0;
        let totalExcess = 0;

        if (d0 > talusThreshold) {
          totalExcess += d0 - talusThreshold;
          if (d0 > maxDiff) maxDiff = d0;
        }
        if (d1 > talusThreshold) {
          totalExcess += d1 - talusThreshold;
          if (d1 > maxDiff) maxDiff = d1;
        }
        if (d2 > talusThreshold) {
          totalExcess += d2 - talusThreshold;
          if (d2 > maxDiff) maxDiff = d2;
        }
        if (d3 > talusThreshold) {
          totalExcess += d3 - talusThreshold;
          if (d3 > maxDiff) maxDiff = d3;
        }

        if (totalExcess > 0) {
          const moveTotal = 0.35 * (maxDiff - talusThreshold);
          const scale = moveTotal / totalExcess;
          delta[idx]! -= moveTotal;
          if (d0 > talusThreshold) delta[n0]! += (d0 - talusThreshold) * scale;
          if (d1 > talusThreshold) delta[n1]! += (d1 - talusThreshold) * scale;
          if (d2 > talusThreshold) delta[n2]! += (d2 - talusThreshold) * scale;
          if (d3 > talusThreshold) delta[n3]! += (d3 - talusThreshold) * scale;
        }
      }
    }

    for (let i = 0; i < heights.length; i++) {
      heights[i]! += delta[i]!;
    }
  }
}
