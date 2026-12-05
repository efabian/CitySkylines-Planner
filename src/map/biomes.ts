import type { BiomeId } from './types';

export interface BiomePalette {
  id: BiomeId;
  label: string;
  grassHex: string;
  grassDryHex: string;
  fertileHex: string;
  forestHex: string;
  sandHex: string;
  rockHex: string;
  snowHex: string;
  snowLineMeters: number;
  waterShallowHex: string;
  waterDeepHex: string;
  foamTintHex: string;
}

export const BIOMES: Record<BiomeId, BiomePalette> = {
  temperate: {
    id: 'temperate',
    label: 'Temperate',
    grassHex: '#5e8246',
    grassDryHex: '#7d8e53',
    fertileHex: '#4a6e34',
    forestHex: '#375832',
    sandHex: '#c8b891',
    rockHex: '#6c7278',
    snowHex: '#eef3f8',
    snowLineMeters: 255,
    waterShallowHex: '#2e8fa0',
    waterDeepHex: '#103756',
    foamTintHex: '#e6f5f9',
  },
  boreal: {
    id: 'boreal',
    label: 'Boreal',
    grassHex: '#4f6d46',
    grassDryHex: '#667554',
    fertileHex: '#3e5e38',
    forestHex: '#294431',
    sandHex: '#9da19a',
    rockHex: '#575f69',
    snowHex: '#f1f6fc',
    snowLineMeters: 165,
    waterShallowHex: '#2c7288',
    waterDeepHex: '#0d263e',
    foamTintHex: '#e4f1f8',
  },
  tropical: {
    id: 'tropical',
    label: 'Tropical',
    grassHex: '#58943c',
    grassDryHex: '#7da142',
    fertileHex: '#3f7c2c',
    forestHex: '#2c642a',
    sandHex: '#e5d4a3',
    rockHex: '#78736a',
    snowHex: '#cfd4d8',
    snowLineMeters: 420,
    waterShallowHex: '#25b5b0',
    waterDeepHex: '#0c4e6e',
    foamTintHex: '#effcfb',
  },
  desert: {
    id: 'desert',
    label: 'Arid / Desert',
    grassHex: '#b39a6e',
    grassDryHex: '#c5a474',
    fertileHex: '#7b8c4e',
    forestHex: '#687946',
    sandHex: '#d8be8d',
    rockHex: '#8d6c55',
    snowHex: '#dfd3c3',
    snowLineMeters: 430,
    waterShallowHex: '#36939a',
    waterDeepHex: '#13445c',
    foamTintHex: '#f4efe6',
  },
};

export const BIOME_LIST: readonly BiomePalette[] = [
  BIOMES.temperate,
  BIOMES.boreal,
  BIOMES.tropical,
  BIOMES.desert,
];
