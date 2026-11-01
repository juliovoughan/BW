import { getReputation, type BrainTier, type Citizen, type Goal, type Position, type Region, type WorldState } from '@blackwater/core';

export const BRAIN_DISTANCE = { individual: 600, batch: 2000, hysteresis: 80 } as const;

/** Hysteresis changes assignment only, never the citizen's identity, goals, memories or active action. */
export function chooseBrain(citizen: Citizen, player: Position, now: number): BrainTier {
  if (citizen.origin === 'manual' || citizen.promotedUntil > now) return 'individual';
  const distance = Math.hypot(citizen.position.x - player.x, citizen.position.y - player.y);
  if (citizen.brain === 'individual' && distance <= BRAIN_DISTANCE.individual + BRAIN_DISTANCE.hysteresis) return 'individual';
  if (citizen.brain === 'simple' && distance >= BRAIN_DISTANCE.batch - BRAIN_DISTANCE.hysteresis) return 'simple';
  if (citizen.brain === 'batch') {
    if (distance < BRAIN_DISTANCE.individual - BRAIN_DISTANCE.hysteresis) return 'individual';
    if (distance > BRAIN_DISTANCE.batch + BRAIN_DISTANCE.hysteresis) return 'simple';
    return 'batch';
  }
  return distance <= BRAIN_DISTANCE.individual ? 'individual' : distance <= BRAIN_DISTANCE.batch ? 'batch' : 'simple';
}

export interface SharedContext { region: Region; minuteOfDay: number; hour: number; isWorkTime: boolean; isNight: boolean; storm: boolean; socialCandidates: readonly Citizen[]; reliableCandidates?: Readonly<Record<string, boolean>>; serviceLevel?: number; communicationLevel?: number; selfReliable?: boolean }
export interface Intention { kind: Goal['kind'] | 'idle'; targetId?: string; priority: number; reason: string }

export function regionalContext(world: WorldState, region: Region, candidates: readonly Citizen[]): SharedContext {
  const minuteOfDay = (world.time % 1440 + 1440) % 1440;
  return { region, minuteOfDay, hour: minuteOfDay / 60, isWorkTime: minuteOfDay >= 480 && minuteOfDay < 960, isNight: minuteOfDay >= 1320 || minuteOfDay < 390,
    storm: region.weather.condition === 'storm' || region.flood >= 0.6 || region.fire >= 0.25,
    socialCandidates: candidates.filter(c => c.alive && c.activity.kind !== 'walking' && c.activity.kind !== 'sleeping').slice(0, 12),
    ...(world.life?.development ? { reliableCandidates: Object.fromEntries(candidates.map(c => [c.id, getReputation(world, region.id, c.id).reliable?.active ?? false])) } : {}),
  };
}

function nearestFriend(citizen: Citizen, ctx: SharedContext): Citizen | undefined {
  let best: Citizen | undefined;
  let score = -Infinity;
  for (const candidate of ctx.socialCandidates) {
    if (candidate.id === citizen.id) continue;
    const distance = Math.hypot(candidate.position.x - citizen.position.x, candidate.position.y - citizen.position.y);
    if (distance > 140) continue;
    const relationship = citizen.relationships[candidate.id];
    const candidateScore = (relationship?.affinity ?? 0) + (relationship?.trust ?? 0) * 0.3 - distance * 0.2 + (ctx.reliableCandidates?.[candidate.id] ? 5 : 0);
    if (candidateScore > score) { best = candidate; score = candidateScore; }
  }
  return best;
}

/** Shared full individual brain: scores personal needs, traits, goals, memory, risk and known relationships. */
export class IndividualBrain {
  decide(citizen: Citizen, ctx: SharedContext): Intention {
    const friend = nearestFriend(citizen, ctx);
    const recentAlarm = citizen.memories.some(m => m.kind === 'danger' && citizen.lastUpdateAt - m.at < 180);
    const goals = (kind: Goal['kind']) => Math.max(0, ...citizen.goals.filter(g => g.kind === kind).map(g => g.priority));
    const options: Intention[] = [
      { kind: 'rest', targetId: citizen.homeId, priority: (100 - citizen.needs.energy) * (citizen.needs.energy < 40 ? 2 : 0.35) + (ctx.isNight ? 90 : 0) + goals('rest') * 0.1, reason: 'sleep and energy' },
      { kind: 'eat', targetId: citizen.homeId, priority: (citizen.needs.hunger > 55 ? citizen.needs.hunger * 1.5 : 5) + goals('eat') * 0.1, reason: 'hunger' },
      { kind: 'shelter', targetId: citizen.homeId, priority: ctx.storm ? 240 - citizen.personality.courage * 0.5 + (recentAlarm ? 15 : 0) : -100, reason: 'regional hazard' },
      { kind: 'socialize', ...(friend ? { targetId: friend.id } : {}), priority: friend && !ctx.isNight ? (100 - citizen.needs.social) * (0.8 + citizen.personality.sociability / 100) + goals('socialize') * 0.1 + (ctx.communicationLevel ?? 0) * 0.3 : -100, reason: 'companionship and relationships' },
      { kind: 'work', ...(citizen.workplaceId ? { targetId: citizen.workplaceId } : {}), priority: ctx.isWorkTime && citizen.workplaceId ? 92 + citizen.personality.diligence * 0.35 + goals('work') * 0.1 + (ctx.serviceLevel ?? 0) * 0.5 : -100, reason: 'scheduled employment' },
      { kind: 'idle', priority: 25 + citizen.personality.curiosity * 0.08, reason: 'free time' },
    ];
    return options.sort((a, b) => b.priority - a.priority || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0))[0]!;
  }
}

/** Shared regional context is computed once per cohort, while needs and goals remain individual. */
export class CollectiveFullBrain {
  decide(citizen: Citizen, ctx: SharedContext): Intention {
    if (ctx.storm) return { kind: 'shelter', targetId: citizen.homeId, priority: 200, reason: 'shared regional hazard' };
    if (ctx.isNight || citizen.needs.energy < 28) return { kind: 'rest', targetId: citizen.homeId, priority: 120, reason: 'sleep schedule' };
    if (citizen.needs.hunger > 72) return { kind: 'eat', targetId: citizen.homeId, priority: 110, reason: 'meal' };
    if (ctx.isWorkTime && citizen.workplaceId) return { kind: 'work', targetId: citizen.workplaceId, priority: 100, reason: 'individual employment' };
    const friend = nearestFriend(citizen, ctx);
    if (friend && citizen.needs.social < 58 + citizen.personality.sociability * 0.1 + (ctx.communicationLevel ?? 0) * 0.2) return { kind: 'socialize', targetId: friend.id, priority: 70, reason: 'local social opportunity' };
    return { kind: 'idle', priority: 30, reason: 'regional routine' };
  }
}

/** Distant routines omit memory and social-search scoring, retaining the same persistent citizen state. */
export class CollectiveSimpleBrain {
  decide(citizen: Citizen, ctx: SharedContext): Intention {
    if (ctx.storm) return { kind: 'shelter', targetId: citizen.homeId, priority: 200, reason: 'hazard routine' };
    if (ctx.isNight || citizen.needs.energy < 25) return { kind: 'rest', targetId: citizen.homeId, priority: 120, reason: 'essential sleep' };
    if (citizen.needs.hunger > 75) return { kind: 'eat', targetId: citizen.homeId, priority: 110, reason: 'essential meal' };
    if (ctx.isWorkTime && citizen.workplaceId) return { kind: 'work', targetId: citizen.workplaceId, priority: 100, reason: 'work timetable' };
    if (citizen.needs.social < 35 + (ctx.selfReliable ? 3 : 0) + Math.min(2, (ctx.communicationLevel ?? 0) / 5)) return { kind: 'socialize', priority: 50, reason: 'household companionship' };
    return { kind: 'idle', priority: 30, reason: 'coarse routine' };
  }
}
