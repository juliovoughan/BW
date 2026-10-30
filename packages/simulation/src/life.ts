import type { WorldState } from '@blackwater/core';
import { initializeEconomy } from './economy';
import { initializeCreation, type CreationOptions } from './creation';
import { initializeObjects } from './objects';

/** Construction/migration boundary. Never called again for an already initialized save. */
export function initializeLife(world: WorldState, options?: CreationOptions, legacy = false): void {
  if (world.life) return;
  const previousPlayer = structuredClone(world.player);
  const previousAccount = structuredClone(world.accounts[world.player.accountId]!);
  world.life = {
    version: 1, profiles: {}, goods: {}, inventories: {}, markets: {}, objectDefinitions: {}, objects: {},
    activeActions: {}, jobs: {}, expenses: {}, lastNeedsAt: world.time,
    stats: { produced: 0, consumed: 0, trades: 0, wagesCents: 0, expensesCents: 0, defaultsCents: 0 },
  };
  initializeEconomy(world);
  initializeCreation(world, options);
  if (legacy) {
    world.player = previousPlayer;
    world.accounts[previousAccount.id] = previousAccount;
    const profile = world.life.profiles[world.player.id]!;
    profile.scenarioId = 'legacy'; profile.traits = [];
    world.log = world.log.filter(entry => entry.type !== 'character.created' || entry.at !== world.time);
    world.log.push({ id: `migration:${world.nextId++}`, at: world.time, type: 'save.migrated', message: 'Extensão de vida v1 inicializada: perfis, objetos, stocks finitos e vagas; dinheiro e jogador anteriores preservados.', entityIds: [world.player.id], important: true });
    world.narrative.flags['migration.life-v1'] = true;
  }
  initializeObjects(world);
}
