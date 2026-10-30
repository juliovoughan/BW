import type { Region } from '@blackwater/core';

/** Initialization only. Runtime changes to these persistent chunks use StateResolver. */
export function createRegions(): Record<string, Region> {
  const definitions: Array<{ id: string; name: string; biome: Region['biome']; x: number; y: number; vegetation: number; moisture: number }> = [
    { id: 'coast', name: 'Blackwater Waterfront', biome: 'coast', x: 500, y: 500, vegetation: 0.3, moisture: 0.55 },
    { id: 'town', name: 'Old Town', biome: 'town', x: 1600, y: 500, vegetation: 0.22, moisture: 0.38 },
    { id: 'forest', name: 'Pine Barrens', biome: 'forest', x: 3000, y: 500, vegetation: 0.88, moisture: 0.46 },
    { id: 'wetland', name: 'Cedar Marsh', biome: 'wetland', x: 4400, y: 500, vegetation: 0.72, moisture: 0.9 },
    { id: 'island', name: 'Bellweather Island', biome: 'island', x: 5700, y: 500, vegetation: 0.65, moisture: 0.62 },
  ];
  return Object.fromEntries(definitions.map(d => [d.id, {
    id: d.id, name: d.name, biome: d.biome,
    center: { x: d.x, y: d.y, regionId: d.id }, radius: 650,
    weather: {
      temperature: d.biome === 'forest' ? 21 : 22,
      humidity: d.moisture, wind: d.biome === 'coast' || d.biome === 'island' ? 4.5 : 2.5,
      precipitation: 0, cloud: 0.25, condition: 'clear', trend: 0, stormUntil: 0,
    },
    soilMoisture: d.moisture, vegetation: d.vegetation, flood: 0, fire: 0,
    wildlife: { herbivores: d.biome === 'forest' ? 72 : d.biome === 'town' ? 5 : 24, predators: d.biome === 'forest' ? 5 : 1, birds: d.biome === 'wetland' ? 160 : 65 },
    lastUpdateAt: 0, nextUpdateAt: 0, revision: 0,
  } satisfies Region]));
}
