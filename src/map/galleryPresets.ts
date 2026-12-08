import type { PloppableTypeId } from '../buildings/ploppables';
import type { BiomeId, MapPresetId } from './types';

export interface ShowcaseGalleryPreset {
  id: string;
  name: string;
  subtitle: string;
  seed: string;
  preset: MapPresetId;
  biome: BiomeId;
  seaLevel: number;
  erosionStrength: number;
  timeOfDayHours: number;
  growCity: boolean;
  /** Signature landmarks to place around the freshly grown downtown */
  signatureLandmarks: readonly PloppableTypeId[];
}

export const SHOWCASE_GALLERY: readonly ShowcaseGalleryPreset[] = [
  {
    id: 'emerald-bay',
    name: 'Emerald Bay',
    subtitle: 'Golden Hour · Waterfront Skyline',
    seed: 'skylines-bay-01',
    preset: 'coastal-bay',
    biome: 'temperate',
    seaLevel: 0,
    erosionStrength: 1.0,
    timeOfDayHours: 16.75,
    growCity: true,
    signatureLandmarks: ['observation-tower', 'central-park', 'stadium'],
  },
  {
    id: 'midnight-fjord',
    name: 'Midnight Fjord',
    subtitle: 'Night Bloom · Alpine Valley',
    seed: 'nordic-sound-88',
    preset: 'alpine-valley',
    biome: 'boreal',
    seaLevel: 2,
    erosionStrength: 1.1,
    timeOfDayHours: 22.3,
    growCity: true,
    signatureLandmarks: ['observation-tower', 'wind-turbine', 'wind-turbine', 'central-park'],
  },
  {
    id: 'sunset-atoll',
    name: 'Sunset Atoll',
    subtitle: 'Dusk · Tropical Archipelago',
    seed: 'pacific-atoll-23',
    preset: 'archipelago',
    biome: 'tropical',
    seaLevel: 0,
    erosionStrength: 0.8,
    timeOfDayHours: 18.25,
    growCity: true,
    signatureLandmarks: ['stadium', 'central-park', 'wind-turbine'],
  },
  {
    id: 'oasis-rivers',
    name: 'Oasis Rivers',
    subtitle: 'Morning · Desert Twin Rivers',
    seed: 'highland-fork-64',
    preset: 'twin-rivers',
    biome: 'desert',
    seaLevel: 0,
    erosionStrength: 1.0,
    timeOfDayHours: 9.35,
    growCity: true,
    signatureLandmarks: ['solar-farm', 'observation-tower', 'water-tower'],
  },
];
