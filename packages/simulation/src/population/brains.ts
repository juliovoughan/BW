import { actionLevel, isUrbanResident, type BrainTier, type Citizen, type Goal, type Position, type Region, type WorldState, type SocietyState } from '@blackwater/core';

export interface BrainDistances { individual: number; batch: number; hysteresis: number }
export const BRAIN_DISTANCE: Readonly<BrainDistances> = Object.freeze({ individual: 600, batch: 2000, hysteresis: 80 });
export function validateBrainDistances(value: BrainDistances): void {
  if (![value.individual, value.batch, value.hysteresis].every(Number.isFinite) || value.individual <= 0 || value.batch <= value.individual || value.hysteresis < 0 || value.hysteresis >= (value.batch - value.individual) / 2) throw new RangeError('Invalid human brain distance thresholds.');
}

/** Hysteresis changes assignment only, never the citizen's identity, goals, memories or active action. */
export function chooseBrain(citizen: Citizen, player: Position, now: number, distances: Readonly<BrainDistances> = BRAIN_DISTANCE): BrainTier {
  if (citizen.origin === 'manual' || citizen.promotedUntil > now) return 'individual';
  const distance = Math.hypot(citizen.position.x - player.x, citizen.position.y - player.y);
  if (citizen.brain === 'individual' && distance <= distances.individual + distances.hysteresis) return 'individual';
  if (citizen.brain === 'simple' && distance >= distances.batch - distances.hysteresis) return 'simple';
  if (citizen.brain === 'batch') {
    if (distance < distances.individual - distances.hysteresis) return 'individual';
    if (distance > distances.batch + distances.hysteresis) return 'simple';
    return 'batch';
  }
  return distance <= distances.individual ? 'individual' : distance <= distances.batch ? 'batch' : 'simple';
}

export interface SharedContext { blockedMeal?: boolean; region: Region; minuteOfDay: number; hour: number; isWorkTime: boolean; isNight: boolean; storm: boolean; socialCandidates: readonly Citizen[]; reliableCandidates?: Readonly<Record<string, boolean>>; serviceLevel?: number; communicationLevel?: number; selfReliable?: boolean; socialActors?: SocietyState['actors']; socialCitizens?: WorldState['citizens']; isResident?: (id: string) => boolean; foodProductionOpportunity?: boolean; preparedFriendId?: string | null; shelteredAtHome?: boolean; hasOwnedMeal?: boolean; prioritizeActionLevels?: boolean }
export interface Intention { kind: Goal['kind'] | 'idle'; targetId?: string; priority: number; reason: string }

export function regionalContext(world: WorldState, region: Region, candidates: readonly Citizen[]): SharedContext {
  const minuteOfDay = (world.time % 1440 + 1440) % 1440;
  return { region, minuteOfDay, hour: minuteOfDay / 60, isWorkTime: minuteOfDay >= 480 && minuteOfDay < 960, isNight: minuteOfDay >= 1320 || minuteOfDay < 390,
    storm: region.weather.condition === 'storm' || region.flood >= 0.6 || region.fire >= 0.25,
    ...(world.society ? { socialActors: world.society.actors, socialCitizens: world.citizens } : {}),
    ...(world.demography ? { isResident: (id: string) => isUrbanResident(world, id) } : {}),
    socialCandidates: candidates.filter(c => c.alive && isUrbanResident(world, c.id) && c.activity.kind !== 'walking' && c.activity.kind !== 'sleeping').slice(0, 12),
    ...(world.life?.development ? { reliableCandidates: Object.fromEntries(candidates.map(c => [c.id, world.life!.development!.reputations[region.id]?.[c.id]?.reliable?.active ?? false])) } : {}),
  };
}

export function findNearestFriend(citizen: Citizen, ctx: SharedContext): Citizen | undefined {
  let best: Citizen | undefined;
  let score = -Infinity;
  const knownContacts = ctx.socialActors?.[citizen.id]?.contacts;
  const candidates = knownContacts && ctx.socialCitizens ? [
    ...ctx.socialCandidates,
    ...Object.keys(knownContacts).sort().map(id => ctx.socialCitizens![id]).filter((other): other is Citizen => !!other?.alive && other.position.regionId === citizen.position.regionId && (!ctx.isResident || ctx.isResident(other.id)) && other.activity.kind !== 'walking' && other.activity.kind !== 'sleeping'),
  ] : ctx.socialCandidates;
  for (const candidate of candidates) {
    if (candidate.id === citizen.id) continue;
    const distance = Math.hypot(candidate.position.x - citizen.position.x, candidate.position.y - citizen.position.y);
    if (distance > 140) continue;
    const relationship = ctx.socialActors?.[citizen.id]?.contacts[candidate.id] ?? citizen.relationships[candidate.id];
    const contact = ctx.socialActors?.[citizen.id]?.contacts[candidate.id];
    if (contact && contact.rivalry > 60) continue;
    const candidateScore = (relationship?.affinity ?? 0) + (relationship?.trust ?? 0) * 0.3 - distance * 0.2 + (ctx.reliableCandidates?.[candidate.id] ? 5 : 0) + (contact ? contact.friendship * 0.1 + contact.respect * 0.05 - contact.rivalry * 0.3 : 0);
    if (candidateScore > score) { best = candidate; score = candidateScore; }
  }
  return best;
}

function nearestFriend(citizen: Citizen, context: SharedContext): Citizen | undefined {
  if (context.preparedFriendId !== undefined) {
    const id = context.preparedFriendId;
    return id ? context.socialCitizens?.[id] ?? context.socialCandidates.find(candidate => candidate.id === id) : undefined;
  }
  return findNearestFriend(citizen, context);
}

/** Shared full individual brain: scores personal needs, traits, goals, memory, risk and known relationships. */
export class IndividualBrain {
  decide(citizen: Citizen, ctx: SharedContext): Intention {
    const protectedStorm = ctx.storm && ctx.shelteredAtHome === true;
    const friend = nearestFriend(citizen, ctx);
    const recentAlarm = citizen.memories.some(m => m.kind === 'danger' && citizen.lastUpdateAt - m.at < 180);
    const goals = (kind: Goal['kind']) => Math.max(0, ...citizen.goals.filter(g => g.kind === kind).map(g => g.priority));
    const canRest = !ctx.prioritizeActionLevels || ctx.isNight || citizen.needs.energy < 40;
    const canEat = !ctx.blockedMeal && (!protectedStorm || ctx.hasOwnedMeal) && (!ctx.prioritizeActionLevels || citizen.needs.hunger >= 56);
    const freeTime = 25 + citizen.personality.curiosity * 0.08;
    const options: Intention[] = [
      { kind: 'rest', targetId: citizen.homeId, priority: canRest ? (100 - citizen.needs.energy) * (citizen.needs.energy < 40 ? 2 : 0.35) + (ctx.isNight ? 90 : 0) + goals('rest') * 0.1 : -100, reason: 'sleep and energy' },
      { kind: 'eat', targetId: citizen.homeId, priority: canEat ? (citizen.needs.hunger > 55 ? citizen.needs.hunger * 1.5 : 5) + goals('eat') * 0.1 : -100, reason: 'hunger' },
      { kind: 'shelter', targetId: citizen.homeId, priority: protectedStorm ? 40 : ctx.storm ? 240 - citizen.personality.courage * 0.5 + (recentAlarm ? 15 : 0) : -100, reason: 'regional hazard' },
      { kind: 'socialize', ...(friend ? { targetId: friend.id } : {}), priority: !protectedStorm && friend && !ctx.isNight ? (100 - citizen.needs.social) * (0.8 + citizen.personality.sociability / 100) + goals('socialize') * 0.1 + (ctx.communicationLevel ?? 0) * 0.3 : -100, reason: 'companionship and relationships' },
      { kind: 'work', ...(citizen.workplaceId ? { targetId: citizen.workplaceId } : {}), priority: !protectedStorm && ctx.isWorkTime && citizen.workplaceId ? 92 + citizen.personality.diligence * 0.35 + goals('work') * 0.1 + (ctx.serviceLevel ?? 0) * 0.5 : -100, reason: 'scheduled employment' },
      ...(!protectedStorm && ctx.foodProductionOpportunity && citizen.workplaceId ? [{ kind: 'work' as const, targetId: citizen.workplaceId, priority: 185, reason: 'Short productive work at a known food employer can resolve the food shortage.' }] : []),
      { kind: 'idle', priority: freeTime, reason: 'free time' },
    ];
    const eligible = ctx.prioritizeActionLevels ? options.filter(option => option.priority >= 0
      && (option.kind !== 'socialize' || option.priority > freeTime)) : options;
    return eligible.sort((a, b) => (ctx.prioritizeActionLevels ? actionLevel(b.kind) - actionLevel(a.kind) : 0)
      || b.priority - a.priority || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0))[0]!;
  }
}

/** Shared regional context is computed once per cohort, while needs and goals remain individual. */
export class CollectiveFullBrain {
  decide(citizen: Citizen, ctx: SharedContext): Intention {
    if (ctx.storm && ctx.shelteredAtHome) {
      if (ctx.isNight || citizen.needs.energy < 28) return { kind: 'rest', targetId: citizen.homeId, priority: 120, reason: 'sleep inside the existing safe shelter' };
      if (!ctx.blockedMeal && ctx.hasOwnedMeal && citizen.needs.hunger > 72) return { kind: 'eat', targetId: citizen.homeId, priority: 110, reason: 'owned meal inside the existing safe shelter' };
      return { kind: 'shelter', targetId: citizen.homeId, priority: 100, reason: 'remain in the existing safe shelter' };
    }
    if (ctx.storm) return { kind: 'shelter', targetId: citizen.homeId, priority: 200, reason: 'shared regional hazard' };
    if (ctx.isNight || citizen.needs.energy < 28) return { kind: 'rest', targetId: citizen.homeId, priority: 120, reason: 'sleep schedule' };
    const needsMeal = !ctx.blockedMeal && citizen.needs.hunger > 72;
    if (ctx.foodProductionOpportunity && citizen.workplaceId && (!ctx.prioritizeActionLevels || !needsMeal)) return { kind: 'work', targetId: citizen.workplaceId, priority: 130, reason: 'Produce scarce food using the existing employment and workplace.' };
    if (needsMeal) return { kind: 'eat', targetId: citizen.homeId, priority: 110, reason: 'meal' };
    if (ctx.isWorkTime && citizen.workplaceId) return { kind: 'work', targetId: citizen.workplaceId, priority: 100, reason: 'individual employment' };
    const friend = nearestFriend(citizen, ctx);
    if (friend && citizen.needs.social < 58 + citizen.personality.sociability * 0.1 + (ctx.communicationLevel ?? 0) * 0.2) return { kind: 'socialize', targetId: friend.id, priority: 70, reason: 'local social opportunity' };
    return { kind: 'idle', priority: 30, reason: 'regional routine' };
  }
}

/** Distant routines omit memory and social-search scoring, retaining the same persistent citizen state. */
export class CollectiveSimpleBrain {
  decide(citizen: Citizen, ctx: SharedContext): Intention {
    if (ctx.storm && ctx.shelteredAtHome) {
      if (ctx.isNight || citizen.needs.energy < 25) return { kind: 'rest', targetId: citizen.homeId, priority: 120, reason: 'essential sleep inside the existing safe shelter' };
      if (!ctx.blockedMeal && ctx.hasOwnedMeal && citizen.needs.hunger > 75) return { kind: 'eat', targetId: citizen.homeId, priority: 110, reason: 'owned meal inside the existing safe shelter' };
      return { kind: 'shelter', targetId: citizen.homeId, priority: 100, reason: 'remain in the existing safe shelter' };
    }
    if (ctx.storm) return { kind: 'shelter', targetId: citizen.homeId, priority: 200, reason: 'hazard routine' };
    if (ctx.isNight || citizen.needs.energy < 25) return { kind: 'rest', targetId: citizen.homeId, priority: 120, reason: 'essential sleep' };
    const needsMeal = !ctx.blockedMeal && citizen.needs.hunger > 75;
    if (ctx.foodProductionOpportunity && citizen.workplaceId && (!ctx.prioritizeActionLevels || !needsMeal)) return { kind: 'work', targetId: citizen.workplaceId, priority: 130, reason: 'Essential short food-production shift.' };
    if (needsMeal) return { kind: 'eat', targetId: citizen.homeId, priority: 110, reason: 'essential meal' };
    if (ctx.isWorkTime && citizen.workplaceId) return { kind: 'work', targetId: citizen.workplaceId, priority: 100, reason: 'work timetable' };
    if (citizen.needs.social < 35 + (ctx.selfReliable ? 3 : 0) + Math.min(2, (ctx.communicationLevel ?? 0) / 5)) return { kind: 'socialize', priority: 50, reason: 'household companionship' };
    return { kind: 'idle', priority: 30, reason: 'coarse routine' };
  }
}
