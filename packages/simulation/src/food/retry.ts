import {
  isInTransit, nextFoodExpiry, PANTRY_MIN_NUTRITION,
  type ActionFailure, type Citizen, type FoodPurchaseRetry, type RecoveryActor, type WorldState,
} from '@blackwater/core';
import { isMarketOpen } from '../economy/planning';
import { ROUTINE_MEAL_MINUTES } from './meals';

const DAY = 1440;
const MAX_SUPPLY_WAIT = 6 * 60;

export function deferredFoodPurchase(world: WorldState, citizen: Citizen, marketId?: string,
  recovery: RecoveryActor | undefined = world.recovery?.actors[citizen.id]): FoodPurchaseRetry | undefined {
  if (world.simulationConfig?.workload !== 'phase11') return undefined;
  const queued = citizen.foodPurchaseRetry;
  if (queued) return !marketId || queued.marketId === marketId ? queued : undefined;

  // Old saves keep the original observation and base delay. Only an unresolved
  // food objective can be resumed. A later purchase supersedes that failure.
  if (!recovery || (recovery.objective ?? recovery.failures.at(-1))?.action !== 'eat'
    || recovery.subgoals.length && recovery.subgoals.every(goal => goal.status === 'completed' || goal.status === 'abandoned')) return undefined;
  const target = marketId ?? recovery.objective?.targetId;
  const failure = [...recovery.failures].reverse().find(item => item.action === 'eat' && item.targetId && (!target || target === item.targetId));
  if (!failure?.targetId || (failure.reason !== 'ITEM_UNAVAILABLE' && failure.reason !== 'SHOP_CLOSED')
    || (failure.priority !== 'HIGH' && failure.priority !== 'CRITICAL')
    || !world.life?.markets[failure.targetId] || (citizen.householdFood?.lastPurchaseAt ?? -1) >= failure.at) return undefined;
  return {
    marketId: failure.targetId, failedAt: failure.at, level: failure.level, priority: failure.priority, reason: failure.reason,
    retryAt: deadline(world, failure.targetId, failure.at, failure.reason, failure.retryAt - failure.at),
  };
}

function deadline(world: WorldState, marketId: string, at: number, reason: FoodPurchaseRetry['reason'], delay: number): number {
  const market = world.life!.markets[marketId]!;
  if (reason === 'SHOP_CLOSED' && market.opensAt !== market.closesAt) {
    const clock = at % DAY;
    const openedFor = (clock - market.opensAt + DAY) % DAY;
    const openingLength = (market.closesAt - market.opensAt + DAY) % DAY;
    if (openedFor >= openingLength) return at + DAY - openedFor;
  }
  return at + Math.min(MAX_SUPPLY_WAIT, Math.max(1, delay));
}

export function makeFoodPurchaseRetry(world: WorldState, failure: ActionFailure, previous?: FoodPurchaseRetry): FoodPurchaseRetry | undefined {
  const { perceivedReason: reason, perceivedTargetId: marketId, at, level, priority } = failure;
  if (world.simulationConfig?.workload !== 'phase11' || failure.action !== 'eat' || !failure.observableByActor
    || !marketId || !world.life?.markets[marketId] || (level !== 4 && level !== 5)
    || (priority !== 'HIGH' && priority !== 'CRITICAL') || (reason !== 'ITEM_UNAVAILABLE' && reason !== 'SHOP_CLOSED')) return undefined;
  const sameBlocker = previous?.marketId === marketId && previous.reason === reason;
  const base = reason === 'SHOP_CLOSED' ? world.recovery?.settings.transientBackoffMinutes ?? 10
    : world.recovery?.settings.alternativeBackoffMinutes ?? 30;
  const delay = sameBlocker ? Math.max(base, (previous.retryAt - previous.failedAt) * 2) : base;
  return {
    marketId, reason, failedAt: at, retryAt: deadline(world, marketId, at, reason, delay),
    level: previous?.marketId === marketId ? previous.level : level,
    priority: previous?.marketId === marketId ? previous.priority : priority,
  };
}

/** Uses the same local perception boundary as recovery. Stock changes seen by
 * the engine alone cannot make the deferred intent eligible. */
export function observesUsableMeal(world: WorldState, citizen: Citizen, marketId: string): boolean {
  const life = world.life, market = life?.markets[marketId], building = world.buildings[marketId];
  if (!life || !market || !building || world.time < citizen.activity.until && citizen.activity.kind === 'sleeping'
    || isInTransit(world, citizen.id) || life.activeActions[citizen.id]
    || citizen.position.regionId !== building.position.regionId
    || Math.hypot(citizen.position.x - building.position.x, citizen.position.y - building.position.y) > (world.society?.settings.interactionRadius ?? 80)
    || !isMarketOpen(world, marketId)) return false;
  return marketCanSupplyMeal(world, marketId);
}

/** Caller must have a legitimate point-of-sale observation. Under FEFO the
 * next unit offered must last through the meal. */
export function marketCanSupplyMeal(world: WorldState, marketId: string): boolean {
  const life = world.life, market = life?.markets[marketId];
  if (!life || !market) return false;
  return Object.values(life.goods).some(good => good.nutrition >= PANTRY_MIN_NUTRITION
    && Number.isSafeInteger(market.prices[good.id]) && market.prices[good.id]! > 0
    && (life.foodShelfLife ? (nextFoodExpiry(world, marketId, good.id) ?? 0) > world.time + ROUTINE_MEAL_MINUTES
      : (life.inventories[marketId]?.[good.id] ?? 0) > 0));
}
