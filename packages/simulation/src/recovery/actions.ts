import { shelterContext } from '../population/shelter-context';
import { actionTerminal, freshFoodQuantity, nextFoodExpiry, pantryAtHome, pantryInventoryId, isInTransit, planJourney, type ActionRequest, type LifeResult, type WorldCommand } from '@blackwater/core';
import type { FailureReason, RecoveryActionKind, RecoveryOption } from '../../../core/src/recovery/model';
import type { EngineContext } from '../context';
import type { EmploymentEngine } from '../economy/employment';
import { actorFor, isMarketOpen, observePurchaseFailure, planPurchase } from '../economy/planning';
import type { HouseholdBudgetPlanner } from '../food/budget';
import type { ActorActionRequests } from '../actions/requests';

export interface RecoveryActionServices {
  employment: Pick<EmploymentEngine, 'apply'>;
  society?: { discoverJob(actorId: string, workplaceId: string, source?: 'arp'): LifeResult };
  householdBudget?: HouseholdBudgetPlanner;
  actionRequests?: ActorActionRequests;
}
export interface RecoveryRouteExecution {
  ok: boolean;
  state: 'completed' | 'started' | 'waiting' | 'failed';
  commands: WorldCommand[];
  nextAt: number;
  reason?: string;
  failureReason?: FailureReason;
  startedAction?: 'meal' | 'travel' | 'rest';
  failedAction?: RecoveryActionKind;
  failedLevel?: 4 | 5;
}

/** Legacy services retain their real validation and transaction paths. This
 * classification only describes the result of that actual application. */
function employmentFailure(reason: string | undefined): FailureReason {
  if (reason?.includes('requires')) return 'PRECONDITION_CHANGED';
  if (reason?.includes('no vacancies') || reason?.includes('productive vacancy')) return 'NO_CAPACITY';
  if (reason?.includes('not operating')) return 'TARGET_UNAVAILABLE';
  if (reason?.includes('current contract')) return 'PRECONDITION_CHANGED';
  if (reason?.includes('current object action')) return 'RESOURCE_RESERVED';
  return 'UNKNOWN_FAILURE';
}

/** Executes existing actions, not a second simulation. Food recovery begins a
 * normal 20-minute meal: PopulationEngine alone consumes it at completion and
 * reports that outcome. Buying never reduces hunger or fabricates inventory.
 * Returned commands can share the caller's recovery-state transaction. The
 * existing employment/posting services commit their own validated operations.
 */
export function executeRecoveryRoute(ctx: EngineContext, actorId: string, route: RecoveryOption, services: RecoveryActionServices): RecoveryRouteExecution {
  const { world } = ctx, now = world.time, actor = actorFor(world, actorId), citizen = world.citizens[actorId];
  const defaultAction: RecoveryActionKind = route.kind === 'consume-owned' || route.kind === 'buy-known' ? 'eat' : route.kind === 'rest' ? 'rest' : 'income';
  const fail = (failureReason: FailureReason, reason: string, commands: WorldCommand[] = [], failedAction: RecoveryActionKind = defaultAction): RecoveryRouteExecution => ({
    ok: false, state: 'failed', commands, nextAt: now + 60, failureReason, reason,
    failedAction, failedLevel: failedAction === 'eat' || failedAction === 'rest' || failedAction === 'shelter' ? 5 : 4,
  });
  const wait = (minutes = route.estimatedMinutes, reason = 'Waiting for a known condition to change.'): RecoveryRouteExecution => ({
    ok: true, state: 'waiting', commands: [], nextAt: now + Math.max(1, Math.min(10080, Math.ceil(minutes))), reason,
  });
  if (!actor || !citizen || !world.life) return fail('TARGET_UNAVAILABLE', 'The living resident is no longer available.');
  if (world.life.activeActions[actorId]) return wait(Math.max(1, world.life.activeActions[actorId]!.endsAt - now), 'The current real object action must finish.');
  if (isInTransit(world, actorId)) return wait(Math.max(1, world.mobility!.journeys[actorId]!.eta - now), 'The current real journey must finish.');
  if (citizen.activity.until > now && citizen.activity.kind !== 'idle') return wait(citizen.activity.until - now, 'An existing activity remains in progress.');
  const enqueue = (details: Omit<ActionRequest, 'actorId' | 'source' | 'utilityScore'>): RecoveryRouteExecution => {
    const result = services.actionRequests!.request({ actorId, source: 'arp', utilityScore: 100 + citizen.needs.hunger, ...details });
    const intent = world.citizens[actorId]?.actionQueue?.intents.find(item => item.id === result.intentId && !actionTerminal(item));
    const retry = intent?.suspension?.retryAt ?? intent?.endsAt ?? now + 30;
    return wait(Math.max(1, retry - now), result.intentId ? 'Recovery is awaiting the shared action queue.' : 'The action queue could not admit the recovery request.');
  };
  const ownedQuantity = (goodId: string) => world.life!.foodShelfLife ? freshFoodQuantity(world, actorId, goodId, now + 20)
    + (pantryAtHome(world, citizen) ? freshFoodQuantity(world, pantryInventoryId(actorId, citizen.homeId), goodId, now + 20) : 0)
    : (world.life!.inventories[actorId]?.[goodId] ?? 0) + (pantryAtHome(world, citizen)?.[goodId] ?? 0);

  const approach = (targetId: string, purpose: 'shop' | 'work' | 'home'): RecoveryRouteExecution | undefined => {
    const building = world.buildings[targetId];
    if (!building) return fail('TARGET_UNAVAILABLE', 'The known destination no longer exists.', [], 'travel');
    const radius = purpose === 'home' || purpose === 'shop' && world.life?.foodShelfLife ? 4 : 80;
    if (actor.position.regionId === building.position.regionId && Math.hypot(actor.position.x - building.position.x, actor.position.y - building.position.y) <= radius) return undefined;
    if (services.actionRequests) return enqueue({ type: 'travel', targetId, destination: building.position, purpose, priorityTier: 4 });
    // All expanded worlds use the existing paid, persistent mobility service.
    // No instant arrival or ad-hoc position command is allowed as a fallback.
    const travel = planJourney(world, actorId, building.position, purpose, targetId);
    if (!travel.ok) return fail(travel.reason === 'Insufficient travel funds' ? 'INSUFFICIENT_FUNDS' : 'ROUTE_BLOCKED', travel.reason ?? 'The actual route is unavailable.', [], 'travel');
    return { ok: true, state: 'started', startedAction: 'travel', commands: travel.commands, nextAt: now + travel.durationMinutes, reason: `Travelling to the known destination ${targetId}.` };
  };
  const meal = (commands: WorldCommand[] = []): RecoveryRouteExecution => {
    if (services.actionRequests) return enqueue({ type: 'eat', priorityTier: citizen.needs.hunger >= 90 ? 5 : 4 });
    const region = world.regions[actor.position.regionId];
    if (region && (region.weather.condition === 'storm' || region.flood >= .6 || region.fire >= .25) && !shelterContext(world, citizen).shelteredAtHome) {
      return fail('WEATHER_UNSAFE', 'A meal cannot start outside a safe shelter during the current observed hazard.');
    }
    return {
      ok: true, state: 'started', startedAction: 'meal', nextAt: now + 20, reason: 'A normal meal action has started; consumption occurs at its real completion.',
      commands: [...commands, { type: 'citizen.update', citizenId: actorId, patch: {
        activity: { kind: 'eating', startedAt: now, until: now + 20 }, nextDecisionAt: now + 20,
      } }],
    };
  };

  switch (route.kind) {
    case 'consume-owned': {
      const good = route.goodId && world.life.goods[route.goodId];
      if (!good || good.nutrition < 10 || ownedQuantity(good.id) < 1) return fail('ITEM_UNAVAILABLE', 'The previously owned meal is no longer accessible.');
      return meal();
    }
    case 'buy-known': {
      if (!route.targetId || !route.goodId) return fail('NO_KNOWN_PROVIDER', 'No known seller and food are attached to this route.');
      const good = world.life.goods[route.goodId];
      if (!good || good.nutrition < 10) return fail('PRECONDITION_CHANGED', 'The proposed product is not a meal.');
      if ((world.life.foodShelfLife ? ownedQuantity(route.goodId) : world.life.inventories[actorId]?.[route.goodId] ?? 0) > 0) return meal();
      if (services.actionRequests) return enqueue({ type: 'buy-food', targetId: route.targetId, goodId: route.goodId,
        quantity: 1, priorityTier: citizen.needs.hunger >= 90 ? 5 : 4 });
      const travelling = approach(route.targetId, 'shop'); if (travelling) return travelling;
      if (world.life.foodShelfLife) {
        if (!world.life.markets[route.targetId]) return fail('TARGET_UNAVAILABLE', 'The shop is no longer a seller.');
        if (!isMarketOpen(world, route.targetId)) return fail('SHOP_CLOSED', 'The shop is closed.');
        if ((nextFoodExpiry(world, route.targetId, route.goodId) ?? 0) <= now + 20) {
          return fail('ITEM_UNAVAILABLE', 'There is no FEFO serving that will last through the meal.');
        }
      }
      const price = world.life.markets[route.targetId]?.prices[route.goodId];
      if (services.householdBudget && price && services.householdBudget.plan(citizen, {
        knownMealPriceCents: price, mealNutrition: good.nutrition, ownedNutrition: 0,
      }).disposableCents < price) return fail('INSUFFICIENT_FUNDS', 'Essential obligations leave no budget for this purchase.');
      const purchase = planPurchase(world, actorId, route.targetId, route.goodId, 1);
      if (!purchase.ok) return fail(purchase.failure?.perceivedReason ?? 'UNKNOWN_FAILURE', purchase.reason ?? 'The real purchase failed.', observePurchaseFailure(world, actorId, route.targetId, route.goodId));
      return meal(purchase.commands);
    }
    case 'seek-known-job': {
      if (!route.targetId) return fail('NO_KNOWN_PROVIDER', 'No known workplace is attached to this route.');
      const existing = world.life.jobs[actorId];
      if (existing) return { ok: true, state: 'completed', commands: [], nextAt: now + 1, reason: 'Real employment already exists; ordinary paid work remains responsible for income.' };
      const travelling = approach(route.targetId, 'work'); if (travelling) return travelling;
      // Discovery is a physical inquiry, not access to a remote registry. It can
      // fail on its existing rules without invalidating the later application.
      services.society?.discoverJob(actorId, route.targetId, 'arp');
      const hired = services.employment.apply(actorId, route.targetId, route.roleId ?? 'entry-service', 'arp');
      if (!hired.ok) return fail(employmentFailure(hired.reason), hired.reason ?? 'The real employment application failed.');
      return { ok: true, state: 'completed', commands: [], nextAt: now + 1, reason: 'A real contract was signed. Hunger is unchanged until actual food is acquired and consumed.' };
    }
    case 'rest': {
      if (!route.targetId || route.targetId !== citizen.homeId) return fail('ACCESS_DENIED', 'Recovery may only use the resident’s actual known home for rest.');
      if (services.actionRequests) return enqueue({ type: 'rest', targetId: route.targetId, priorityTier: citizen.needs.energy < 20 ? 5 : 4 });
      const travelling = approach(route.targetId, 'home'); if (travelling) return travelling;
      if (!shelterContext(world, citizen).shelteredAtHome) return fail('WEATHER_UNSAFE', 'The actual home is not currently a safe shelter.', [], 'rest');
      return { ok: true, state: 'started', startedAction: 'rest', nextAt: now + 60, reason: 'A normal rest activity has started.', commands: [{
        type: 'citizen.update', citizenId: actorId, patch: {
          activity: { kind: 'sleeping', startedAt: now, until: now + 60, targetId: route.targetId }, nextDecisionAt: now + 60,
        },
      }] };
    }
    case 'wait-payment': {
      const contract = world.life.jobs[actorId];
      if (!contract || contract.workplaceId !== route.targetId) return fail('EMPLOYMENT_REQUIRED', 'The expected employment contract no longer exists.');
      return wait(route.estimatedMinutes, 'Payment requires actual ordinary work and a funded real payroll; no income is granted by waiting.');
    }
    case 'wait-provider': case 'wait-route': case 'wait-safe': case 'wait': return wait();
  }
}
