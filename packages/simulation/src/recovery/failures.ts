import type { ActionFailure, Citizen, FailureReason, WorldState } from '@blackwater/core';
import { planPurchase } from '../economy/planning';
import { createRecoveryContext } from './context';

/** Classify a completed unsuccessful meal using a private perception projection.
 * A regional retail lookup is not evidence that a distant citizen saw stock. */
export function mealFailure(world: WorldState, citizen: Citizen, hunger: number, confinedByWeather = false, marketIds?: readonly string[]): ActionFailure {
  const context = createRecoveryContext(world, citizen.id)!;
  const offers = context.options.filter(option => option.kind === 'buy-known');
  // Not seeing an offer is not an observed cause of the failed routine.
  let perceived: FailureReason = 'UNKNOWN_FAILURE';
  if (confinedByWeather) perceived = 'WEATHER_UNSAFE';
  else if (context.cashCents === 0 || offers.length && offers.every(option => (option.knownPriceCents ?? Infinity) > context.cashCents)) perceived = 'INSUFFICIENT_FUNDS';
  else if (offers.length) {
    if (offers.every(option => option.requirements?.some(requirement => requirement.key.startsWith('observed-open:') && !requirement.satisfied))) perceived = 'SHOP_CLOSED';
    else if (offers.every(option => option.requirements?.some(requirement => requirement.key.startsWith('observed-stock:') && !requirement.satisfied))) perceived = 'ITEM_UNAVAILABLE';
    else perceived = 'PRECONDITION_CHANGED';
  }
  // Technical diagnostics may query the same physical preconditions as the
  // failed meal. This code is never copied into the citizen's memory/context.
  // Several offers can have different blockers; trueReason is one actual
  // blocking condition, rather than a claim of an exclusive economic cause.
  const technical = new Set<FailureReason>();
  const life = world.life;
  if (confinedByWeather) technical.add('WEATHER_UNSAFE');
  else if (life) {
    const ids = marketIds ?? Object.keys(life.markets).filter(id => world.buildings[id]?.position.regionId === citizen.position.regionId);
    for (const id of ids) for (const good of Object.values(life.goods)) {
      if (good.nutrition < 10) continue;
      const attempt = planPurchase(world, citizen.id, id, good.id, 1);
      if (attempt.failure) technical.add(attempt.failure.trueReason);
    }
  }
  const trueReason = (['WEATHER_UNSAFE', 'RESOURCE_RESERVED', 'INSUFFICIENT_FUNDS', 'ITEM_UNAVAILABLE', 'SHOP_CLOSED', 'ACCESS_DENIED', 'TARGET_UNAVAILABLE', 'PRECONDITION_CHANGED'] as const).find(reason => technical.has(reason)) ?? 'TARGET_UNAVAILABLE';
  return { id: `${citizen.id}:meal:${citizen.activity.startedAt}:${citizen.activity.until}`, actorId: citizen.id,
    at: world.time, action: 'eat', level: 5, priority: hunger >= 90 ? 'CRITICAL' : 'HIGH',
    trueReason, perceivedReason: perceived, observableByActor: true,
    ...(offers.length === 1 ? { perceivedTargetId: offers[0]!.targetId } : {}),
  };
}
