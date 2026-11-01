import type { Tick } from '../model';

export type AnimalTier = 'collective-full' | 'collective-simple';
export interface SpeciesDefinition {
  id: string; name: string; diet: 'herbivore' | 'predator'; habitats: string[];
  birthRatePerDay: number; deathRatePerDay: number; carryingCapacity: number;
}
export interface RegionalSpeciesPopulation { count: number; birthRemainder: number; deathRemainder: number; migrationRemainder: number }
export interface EcologyState {
  version: 1; species: Record<string, SpeciesDefinition>;
  populations: Record<string, Record<string, RegionalSpeciesPopulation>>;
  tiers: Record<string, AnimalTier>; fullRadiusMeters: number;
  lastUpdateAt: Tick; nextUpdateAt: Tick;
  stats: { births: number; deaths: number; migrated: number; updates: number };
}
export type EcologyCommand = { type: 'ecology.update'; populations: EcologyState['populations']; tiers: EcologyState['tiers']; at: Tick; nextAt: Tick; births: number; deaths: number; migrated: number };
