import type { Citizen, WorldState } from '@blackwater/core';
import type { NarrativeCondition } from './schema';

export interface NarrativeContext { world: Readonly<WorldState>; actor: Readonly<Citizen> }
export const narrativeVariables = ['actor', 'player', 'region', 'time', 'weather'] as const;

export function contextVariables({ world, actor }: NarrativeContext): Record<string, string> {
  const region = world.regions[actor.position.regionId];
  const minute = world.time % 1440;
  return {
    actor: actor.name, player: world.player.name, region: region?.name ?? actor.position.regionId,
    time: `${Math.floor(minute / 60).toString().padStart(2, '0')}:${(minute % 60).toString().padStart(2, '0')}`,
    weather: region?.weather.condition ?? 'clear',
  };
}

export function consentFlag(key: string, actorId: string, playerId: string): string {
  return `consent:${key}:${playerId}:${actorId}`;
}

export function matchesCondition(condition: NarrativeCondition, { world, actor }: NarrativeContext): boolean {
  switch (condition.type) {
    case 'flag': return (world.narrative.flags[condition.key] ?? false) === condition.value;
    case 'age': return actor.age >= condition.minimum && (condition.maximum === undefined || actor.age <= condition.maximum);
    case 'weather': {
      const region = world.regions[actor.position.regionId];
      return region !== undefined && condition.values.includes(region.weather.condition);
    }
    case 'need': return condition.operator === 'gte' ? actor.needs[condition.key] >= condition.value : actor.needs[condition.key] <= condition.value;
    case 'personality': return condition.operator === 'gte' ? actor.personality[condition.key] >= condition.value : actor.personality[condition.key] <= condition.value;
    case 'relationship': {
      const value = actor.relationships[world.player.id]?.[condition.key] ?? 0;
      return condition.operator === 'gte' ? value >= condition.value : value <= condition.value;
    }
    case 'inventory': return world.items[condition.itemId]?.ownerId === (condition.owner === 'actor' ? actor.id : world.player.id);
    case 'knowledge': return actor.knowledge.includes(condition.id);
    case 'time': {
      const hour = (world.time % 1440) / 60;
      return condition.startHour < condition.endHour
        ? hour >= condition.startHour && hour < condition.endHour
        : hour >= condition.startHour || hour < condition.endHour;
    }
    case 'biome': {
      const region = world.regions[actor.position.regionId];
      return region !== undefined && condition.values.includes(region.biome);
    }
    case 'consent': return world.narrative.flags[consentFlag(condition.key, actor.id, world.player.id)] === true;
  }
}

export function matchesConditions(conditions: readonly NarrativeCondition[], context: NarrativeContext): boolean {
  return context.actor.alive && context.actor.age >= 18 && context.world.player.age >= 18
    && conditions.every(condition => matchesCondition(condition, context));
}
