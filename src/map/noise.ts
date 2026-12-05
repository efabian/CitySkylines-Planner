import { createRng } from '../core/prng';

export interface Noise2D {
  sample(x: number, y: number): number;
  fbm(x: number, y: number, octaves?: number, lacunarity?: number, gain?: number): number;
  ridgedFbm(x: number, y: number, octaves?: number, lacunarity?: number, gain?: number): number;
  warpedFbm(x: number, y: number, warpAmp?: number, octaves?: number): number;
}

const INV_SQRT2 = 0.7071067811865475;

function gradDot(hash: number, dx: number, dy: number): number {
  switch (hash & 7) {
    case 0:
      return dx;
    case 1:
      return -dx;
    case 2:
      return dy;
    case 3:
      return -dy;
    case 4:
      return (dx + dy) * INV_SQRT2;
    case 5:
      return (-dx + dy) * INV_SQRT2;
    case 6:
      return (dx - dy) * INV_SQRT2;
    default:
      return (-dx - dy) * INV_SQRT2;
  }
}

/**
 * High-speed deterministic 2D Perlin gradient noise with FBM, Ridged Multifractal,
 * and Domain Warping tuned for sub-second 1025x1025 heightfield generation.
 */
export function createNoise2D(seed: string | number): Noise2D {
  const rng = createRng(seed);
  const perm = new Uint8Array(512);
  const base = new Uint8Array(256);
  for (let i = 0; i < 256; i++) base[i] = i;

  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng.nextFloat() * (i + 1));
    const tmp = base[i]!;
    base[i] = base[j]!;
    base[j] = tmp;
  }
  for (let i = 0; i < 512; i++) {
    perm[i] = base[i & 255]!;
  }

  const sample = (x: number, y: number): number => {
    const xi = x >= 0 ? x | 0 : (x | 0) - (x === (x | 0) ? 0 : 1);
    const yi = y >= 0 ? y | 0 : (y | 0) - (y === (y | 0) ? 0 : 1);
    const xf = x - xi;
    const yf = y - yi;

    const X = xi & 255;
    const Y = yi & 255;

    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);

    const pX = perm[X]!;
    const pX1 = perm[X + 1]!;
    const aa = perm[pX + Y]!;
    const ab = perm[pX + Y + 1]!;
    const ba = perm[pX1 + Y]!;
    const bb = perm[pX1 + Y + 1]!;

    const gAA = gradDot(aa, xf, yf);
    const gBA = gradDot(ba, xf - 1, yf);
    const gAB = gradDot(ab, xf, yf - 1);
    const gBB = gradDot(bb, xf - 1, yf - 1);

    const x1 = gAA + (gBA - gAA) * u;
    const x2 = gAB + (gBB - gAB) * u;
    return x1 + (x2 - x1) * v;
  };

  const fbm = (
    x: number,
    y: number,
    octaves = 4,
    lacunarity = 2.02,
    gain = 0.5,
  ): number => {
    let sum = 0;
    let amp = 0.5;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += sample(x * freq, y * freq) * amp;
      norm += amp;
      freq *= lacunarity;
      amp *= gain;
    }
    return norm > 0 ? sum / norm : 0;
  };

  const ridgedFbm = (
    x: number,
    y: number,
    octaves = 4,
    lacunarity = 2.1,
    gain = 0.5,
  ): number => {
    let sum = 0;
    let amp = 0.5;
    let freq = 1;
    let weight = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      let n = 1 - Math.abs(sample(x * freq, y * freq));
      n = n * n * weight;
      weight = n * 1.8;
      if (weight > 1) weight = 1;
      else if (weight < 0) weight = 0;
      sum += n * amp;
      norm += amp;
      freq *= lacunarity;
      amp *= gain;
    }
    return norm > 0 ? sum / norm : 0;
  };

  const warpedFbm = (x: number, y: number, warpAmp = 0.45, octaves = 4): number => {
    const qx = sample(x + 5.2, y + 1.3) + 0.5 * sample(x * 2.03 + 5.2, y * 2.03 + 1.3);
    const qy = sample(x - 2.8, y + 8.7) + 0.5 * sample(x * 2.03 - 2.8, y * 2.03 + 8.7);
    return fbm(x + warpAmp * qx * 0.67, y + warpAmp * qy * 0.67, octaves);
  };

  return { sample, fbm, ridgedFbm, warpedFbm };
}
