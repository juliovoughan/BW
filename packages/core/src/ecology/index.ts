import type { WorldState } from '../model';
import { finite, invariant, range, tick } from '../validation';
import type { EcologyCommand, EcologyState } from './model';
export * from './model';

export function assertEcologyIntegrity(world: WorldState, checkProjection = true): void {
  const state = world.ecology; if (!state) return;
  invariant(state.version === 1, 'Unsupported ecology version');
  invariant(state.species && state.populations && state.tiers && state.stats, 'Ecology collections missing');
  finite(state.fullRadiusMeters, 'animal full radius'); invariant(state.fullRadiusMeters > 0, 'Animal distance must be positive');
  tick(state.lastUpdateAt, 'ecology clock'); tick(state.nextUpdateAt, 'ecology next clock');
  invariant(state.lastUpdateAt <= world.time && state.nextUpdateAt >= state.lastUpdateAt, 'Invalid ecology time');
  for (const [id, species] of Object.entries(state.species)) {
    invariant(id === species.id && typeof species.name === 'string' && ['herbivore', 'predator'].includes(species.diet), 'Invalid species identity');
    invariant(Array.isArray(species.habitats) && species.habitats.length > 0 && species.habitats.every(h => ['coast', 'town', 'forest', 'wetland', 'island'].includes(h)), 'Invalid species habitats');
    range(species.birthRatePerDay, 0, 1, 'animal birth rate'); range(species.deathRatePerDay, 0, 1, 'animal death rate');
    finite(species.carryingCapacity, 'animal capacity'); invariant(species.carryingCapacity > 0, 'Invalid animal capacity');
  }
  for (const regionId of Object.keys(world.regions)) {
    invariant(state.populations[regionId] && ['collective-full', 'collective-simple'].includes(state.tiers[regionId]!), 'Ecology region missing');
    for (const speciesId of Object.keys(state.species)) {
      const p = state.populations[regionId]![speciesId]; invariant(p, 'Regional species missing');
      invariant(Number.isSafeInteger(p.count) && p.count >= 0, 'Animal count must be a nonnegative integer');
      range(p.birthRemainder, 0, 1, 'animal birth remainder'); range(p.deathRemainder, 0, 1, 'animal death remainder');
      range(p.migrationRemainder, 0, 1, 'animal migration remainder');
    }
    for (const speciesId of Object.keys(state.populations[regionId]!)) invariant(Object.hasOwn(state.species, speciesId), 'Unknown regional species');
    if (checkProjection) {
      const sums = { herbivores: 0, predators: 0 };
      for (const [id, population] of Object.entries(state.populations[regionId]!)) sums[state.species[id]!.diet === 'herbivore' ? 'herbivores' : 'predators'] += population.count;
      invariant(world.regions[regionId]!.wildlife.herbivores === sums.herbivores && world.regions[regionId]!.wildlife.predators === sums.predators, 'Ecology projection duplicates or loses counted animals');
    }
  }
  for (const id of Object.keys(state.populations)) invariant(Object.hasOwn(world.regions, id), 'Unknown ecological region');
  for (const value of Object.values(state.stats)) invariant(Number.isSafeInteger(value) && value >= 0, 'Invalid ecology statistic');
}

/** Canonical ecology is authoritative; legacy wildlife fields become projections, never extra animals. */
export function projectWildlife(world: WorldState): void {
  const state = world.ecology; if (!state) return;
  for (const [id, populations] of Object.entries(state.populations)) {
    const region = world.regions[id]!;
    let herbivores = 0, predators = 0;
    for (const [speciesId, population] of Object.entries(populations)) {
      if (state.species[speciesId]!.diet === 'herbivore') herbivores += population.count;
      else predators += population.count;
    }
    region.wildlife = { herbivores, predators, birds: region.wildlife.birds };
  }
}

export class EcologyDraft {
  private next?: EcologyState;
  constructor(private readonly host: { world: WorldState }) {}
  apply(command: EcologyCommand): void {
    const { world } = this.host, current = this.next ?? world.ecology;
    invariant(current, 'Ecology is not initialized');
    invariant(command.at === world.time && command.at >= current.lastUpdateAt && command.nextAt > command.at, 'Invalid ecology update time');
    for (const value of [command.births, command.deaths, command.migrated]) invariant(Number.isSafeInteger(value) && value >= 0, 'Invalid animal accounting');
    const total = (populations: EcologyState['populations']) => Object.values(populations).reduce((sum, p) => sum + Object.values(p).reduce((n, s) => n + s.count, 0), 0);
    invariant(total(command.populations) === total(current.populations) + command.births - command.deaths, 'Animal population accounting mismatch');
    this.next = { ...current, populations: structuredClone(command.populations), tiers: { ...command.tiers }, lastUpdateAt: command.at, nextUpdateAt: command.nextAt,
      stats: { births: current.stats.births + command.births, deaths: current.stats.deaths + command.deaths, migrated: current.stats.migrated + command.migrated, updates: current.stats.updates + 1 } };
  }
  prepare(): void { if (this.next) assertEcologyIntegrity({ ...this.host.world, ecology: this.next }, false); }
  commit(): void { if (this.next) { this.host.world.ecology = this.next; projectWildlife(this.host.world); } }
}
export function ecologyResources(_command: EcologyCommand): string[] { return ['ecology:populations']; }
