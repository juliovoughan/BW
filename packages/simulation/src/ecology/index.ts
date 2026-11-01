import { z } from 'zod';
import { assertEcologyIntegrity, type AnimalTier, type EcologyCommand, type EcologyState, type SpeciesDefinition, type WorldState } from '@blackwater/core';
import type { EngineContext } from '../context';
import raw from './species.json';

const speciesSchema = z.strictObject({ id: z.string().regex(/^[a-z][a-z-]*$/), name: z.string().min(1), diet: z.enum(['herbivore', 'predator']), habitats: z.array(z.enum(['coast', 'town', 'forest', 'wetland', 'island'])).min(1), birthRatePerDay: z.number().min(0).max(1), deathRatePerDay: z.number().min(0).max(1), carryingCapacity: z.number().positive() });
export const speciesDefinitions: SpeciesDefinition[] = z.array(speciesSchema).min(2).parse(raw);
if (new Set(speciesDefinitions.map(s => s.id)).size !== speciesDefinitions.length) throw new Error('Duplicate species ID.');

export function initializeEcology(world: WorldState): void {
  if (world.ecology) { assertEcologyIntegrity(world); return; }
  const populations: EcologyState['populations'] = {}, tiers: EcologyState['tiers'] = {};
  for (const region of Object.values(world.regions)) {
    populations[region.id] = {
      deer: { count: Math.round(region.wildlife.herbivores), birthRemainder: 0, deathRemainder: 0, migrationRemainder: 0 },
      fox: { count: Math.round(region.wildlife.predators), birthRemainder: 0, deathRemainder: 0, migrationRemainder: 0 },
    };
    tiers[region.id] = Math.hypot(region.center.x - world.player.position.x, region.center.y - world.player.position.y) <= 1200 ? 'collective-full' : 'collective-simple';
    region.wildlife = { ...region.wildlife, herbivores: populations[region.id]!.deer!.count, predators: populations[region.id]!.fox!.count };
  }
  world.ecology = { version: 1, species: Object.fromEntries(speciesDefinitions.map(s => [s.id, structuredClone(s)])), populations, tiers, fullRadiusMeters: 1200, lastUpdateAt: world.time, nextUpdateAt: world.time + 180, stats: { births: 0, deaths: 0, migrated: 0, updates: 0 } };
  assertEcologyIntegrity(world);
}

/** Two shared ecological modes; no individual animal is also counted in this aggregate. */
export class EcologicalEngine {
  private installed = false;
  private unsubscribe?: () => void;
  constructor(private readonly ctx: EngineContext) {}
  install(): void {
    if (this.installed || !this.ctx.world.ecology) return; this.installed = true;
    const { world, scheduler, bus } = this.ctx;
    scheduler.register('ecology.update', () => this.update());
    if (!scheduler.hasTask('ecology:world')) scheduler.schedule({ id: 'ecology:world', kind: 'ecology.update', dueAt: Math.max(world.time, world.ecology!.nextUpdateAt), priority: 15, maxInterval: 720 });
    this.unsubscribe = bus.on('weather.changed', () => scheduler.wake('ecology.update', world.time));
  }
  dispose(): void { this.unsubscribe?.(); this.unsubscribe = undefined; this.installed = false; }
  inspect(regionId?: string) {
    const state = this.ctx.world.ecology;
    if (!state) return undefined;
    return structuredClone(regionId ? { regionId, populations: state.populations[regionId], tier: state.tiers[regionId], nextUpdateAt: state.nextUpdateAt } : state);
  }
  private update(): { nextAt: number } {
    const { world, resolver } = this.ctx, state = world.ecology!;
    const deltaDays = Math.max(0, world.time - state.lastUpdateAt) / 1440;
    const populations = structuredClone(state.populations), tiers: Record<string, AnimalTier> = {};
    const food = new Map<string, number>();
    let births = 0, deaths = 0, migrated = 0;
    const season = Math.sin(2 * Math.PI * (world.time / 1440 + 244) / 365.2425);
    for (const regionId of Object.keys(world.regions).sort()) {
      const region = world.regions[regionId]!;
      food.set(regionId, Math.max(0.02, Math.min(1, region.vegetation * (0.5 + region.soilMoisture * 0.5) * (1 - region.fire))));
      tiers[regionId] = Math.hypot(region.center.x - world.player.position.x, region.center.y - world.player.position.y) <= state.fullRadiusMeters ? 'collective-full' : 'collective-simple';
      for (const [id, species] of Object.entries(state.species)) {
        const p = populations[regionId]![id]!, original = state.populations[regionId]![id]!;
        const habitat = species.habitats.includes(region.biome) ? 1 : 0.25;
        const detailed = tiers[regionId] === 'collective-full';
        const foraging = detailed && (region.weather.condition === 'storm' || region.weather.condition === 'snow') ? 0.75 : 1;
        const resource = species.diet === 'herbivore' ? food.get(regionId)! * foraging : Math.min(1, state.populations[regionId]!.deer!.count / 50);
        const capacity = Math.max(1, species.carryingCapacity * habitat * Math.max(0.15, resource));
        const birthEstimate = original.birthRemainder + original.count * species.birthRatePerDay * deltaDays * Math.max(0.1, 0.6 + season * 0.4) * Math.max(0, 1 - original.count / capacity);
        const hazard = region.fire * 0.15 + region.flood * 0.03 + (region.weather.temperature < -5 ? 0.006 : 0);
        const huntingPressure = detailed && species.diet === 'herbivore' ? state.populations[regionId]!.fox!.count * 0.02 / Math.max(1, original.count) : 0;
        const mortality = species.deathRatePerDay + hazard + huntingPressure + Math.max(0, 0.2 - resource) * 0.1 + Math.max(0, original.count / capacity - 1) * 0.015;
        const deathEstimate = original.deathRemainder + original.count * mortality * deltaDays;
        const born = Math.floor(birthEstimate), died = Math.min(original.count + born, Math.floor(deathEstimate));
        p.count = original.count + born - died; p.birthRemainder = birthEstimate - born; p.deathRemainder = deathEstimate - Math.floor(deathEstimate);
        births += born; deaths += died;
      }
    }
    // Migration transfers counted animals, rather than independently spawning destination groups.
    const transfers: { from: string; to: string; speciesId: string; count: number }[] = [];
    for (const regionId of Object.keys(world.regions).sort()) for (const [id, species] of Object.entries(state.species)) {
      const region = world.regions[regionId]!, p = populations[regionId]![id]!;
      const resource = food.get(regionId)!;
      if (resource >= 0.25 && region.fire < 0.2 && region.flood < 0.5) continue;
      const destinations = Object.values(world.regions).filter(r => r.id !== regionId && species.habitats.includes(r.biome) && (food.get(r.id) ?? 0) > resource + 0.1)
        .sort((a, b) => (food.get(b.id)! - food.get(a.id)!) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const destination = destinations[0]; if (!destination) continue;
      const estimate = p.migrationRemainder + p.count * Math.min(0.2, deltaDays * 0.08);
      const moving = Math.min(p.count, Math.floor(estimate)); p.migrationRemainder = estimate - Math.floor(estimate);
      if (moving > 0) transfers.push({ from: regionId, to: destination.id, speciesId: id, count: moving });
    }
    for (const transfer of transfers) { populations[transfer.from]![transfer.speciesId]!.count -= transfer.count; populations[transfer.to]![transfer.speciesId]!.count += transfer.count; migrated += transfer.count; }
    const severe = Object.values(world.regions).some(r => r.fire > 0.2 || r.flood > 0.5);
    const nextAt = world.time + (severe ? 60 : Object.values(tiers).includes('collective-full') ? 180 : 720);
    const command: EcologyCommand = { type: 'ecology.update', populations, tiers, at: world.time, nextAt, births, deaths, migrated };
    const result = resolver.resolve([{ id: `ecology:${world.time}:${world.revision}`, source: 'ecology', priority: 15, commands: [command] }]);
    if (result.rejected.length) throw new Error(`Ecology rejected: ${result.rejected[0]!.reason}`);
    return { nextAt };
  }
}
