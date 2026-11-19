import { freshFoodQuantity, isPredictiveFoodWorkload, pantryAtHome, pantryInventoryId, getEffectivePersonality, isInTransit, type WorldState } from '@blackwater/core';
import type { ActionFailure, RecoveryContext, RecoveryOption } from '../../../core/src/recovery/model';
import { actorFor, isMarketOpen } from '../economy/planning';

export interface RecoveryContextOptions {
  /** Previously perceived options may be stale. Their remote sources are never refreshed here. */
  rememberedOptions?: readonly RecoveryOption[];
  maxOptions?: number;
  foodCashCents?: number;
}
const lexical = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const DAY = 1440;
const retentionRank = (option: RecoveryOption, cash: number): number => option.kind === 'consume-owned' ? 0
  : option.kind === 'buy-known' && option.knownPriceCents !== undefined && option.knownPriceCents <= cash ? 1
  : option.kind === 'seek-known-job' || option.kind === 'wait-payment' ? 2 : option.kind === 'buy-known' ? 3 : 4;
/** Compact deterministic change signal, separate from RNG and canonical truth.
 * Two independent 32-bit accumulators bound the persisted fingerprint size. */
function signal(parts: readonly string[]): string {
  let first = 2166136261, second = 5381;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      const code = part.charCodeAt(i); first = Math.imul(first ^ code, 16777619); second = Math.imul(second, 33) ^ code;
    }
    first = Math.imul(first ^ 0xffff, 16777619); second = Math.imul(second, 33) ^ 0xffff;
  }
  return `${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
}

function nextPayment(at: number, endMinute: number): number {
  const end = Math.floor(at / DAY) * DAY + endMinute;
  return end > at ? end : end + DAY;
}
function untilOpening(at: number, opensAt: number): number {
  const opening = Math.floor(at / DAY) * DAY + opensAt;
  return Math.max(1, opening > at ? opening - at : opening + DAY - at);
}

/** A read-only perception boundary. Availability beyond observation range is not
 * a queryable fact: retained offers keep their old price and old requirements.
 * The executor, rather than this projection, validates physical availability.
 */
export function createRecoveryContext(world: WorldState, actorId: string, _failure?: ActionFailure, settings: RecoveryContextOptions = {}): RecoveryContext | undefined {
  const actor = actorFor(world, actorId), life = world.life;
  if (!actor || !life) return undefined;
  const citizen = world.citizens[actorId], social = world.society?.actors[actorId];
  const cashCents = settings.foodCashCents ?? world.accounts[actor.accountId]?.balanceCents ?? 0;
  const food = Object.values(life.goods).filter(good => good.nutrition >= 10).sort((a, b) => lexical(a.id, b.id));
  const pantry = citizen && isPredictiveFoodWorkload(world.simulationConfig?.workload) ? pantryAtHome(world, citizen) : undefined;
  const ownedFood = food.flatMap(good => {
    const quantity = life.foodShelfLife ? freshFoodQuantity(world, actorId, good.id, world.time + 20)
      + (pantry && citizen ? freshFoodQuantity(world, pantryInventoryId(actorId, citizen.homeId), good.id, world.time + 20) : 0)
      : (life.inventories[actorId]?.[good.id] ?? 0) + (pantry?.[good.id] ?? 0);
    return quantity > 0 ? [{ goodId: good.id, quantity, nutrition: good.nutrition }] : [];
  });
  const contract = life.jobs[actorId];
  // This is the employee's own already-earned claim, not an inference from the employer's cash/status.
  const unpaidWagesCents = contract ? world.economics?.businesses[contract.workplaceId]?.wageArrears[actorId] ?? 0 : 0;
  const employment: RecoveryContext['employment'] = contract ? {
    employed: true, workplaceId: contract.workplaceId,
    expectedPaymentAt: citizen?.activity.kind === 'working' && citizen.activity.until > world.time
      ? citizen.activity.until : nextPayment(world.time, contract.endMinute),
    unpaidWagesCents,
    dailyIncomeCents: ((contract.endMinute - contract.startMinute + DAY) % DAY || DAY) * contract.wageCentsPerMinute,
  } : { employed: false };
  const options = new Map<string, RecoveryOption>();
  for (const option of settings.rememberedOptions ?? []) {
    if (option.kind === 'consume-owned' || option.kind === 'wait-payment' || option.kind === 'seek-known-job' && employment.employed) continue;
    options.set(option.id, {
      ...option,
      ...(option.requirements ? { requirements: option.requirements.map(requirement => requirement.key === 'own-cash'
        ? { ...requirement, satisfied: cashCents >= (option.knownPriceCents ?? 0) }
        : { ...requirement, ...(requirement.alternatives ? { alternatives: [...requirement.alternatives] } : {}) }) } : {}),
    });
  }
  for (const owned of ownedFood) options.set(`owned:${owned.goodId}`, {
    id: `owned:${owned.goodId}`, kind: 'consume-owned', goodId: owned.goodId,
    estimatedMinutes: 20, confidence: 1, risk: 0, observedAt: world.time, source: 'self',
  });
  if (contract) options.set(`payment:${contract.workplaceId}`, {
    id: `payment:${contract.workplaceId}`, kind: 'wait-payment', targetId: contract.workplaceId,
    estimatedMinutes: employment.expectedPaymentAt! - world.time, confidence: unpaidWagesCents > 0 ? .35 : .85,
    risk: unpaidWagesCents > 0 ? .7 : .1, observedAt: world.time, source: 'self',
  });

  // Knowledge is the received claim plus the citizen's belief, never SocietyState.facts truth.
  const knowledgeSignals: string[] = [];
  for (const id of Object.keys(social?.knowledge ?? {}).sort()) {
    const known = social!.knowledge[id]!, belief = social!.beliefs[id];
    if (!belief) continue;
    knowledgeSignals.push(`${id}:${belief.updatedAt}:${belief.confidence}`);
    if (employment.employed || belief.claim.type !== 'job-requirement' || known.receivedClaim.type !== 'job-requirement') continue;
    const workplaceId = belief.claim.workplaceId;
    // A known location is not evidence of a current vacancy or the firm's finances.
    options.set(`job:${workplaceId}`, {
      id: `job:${workplaceId}`, kind: 'seek-known-job', targetId: workplaceId, roleId: 'entry-service',
      estimatedMinutes: 60, confidence: belief.confidence, risk: .15, observedAt: known.learnedAt, source: 'belief',
    });
  }

  const visibleSignals: string[] = [];
  const canObserve = !isInTransit(world, actorId) && citizen?.activity.kind !== 'sleeping';
  if (canObserve) {
    const radius = world.society?.settings.interactionRadius ?? 80;
    for (const building of Object.values(world.buildings).sort((a, b) => lexical(a.id, b.id))) {
      if (building.position.regionId !== actor.position.regionId || Math.hypot(building.position.x - actor.position.x, building.position.y - actor.position.y) > radius) continue;
      if (!employment.employed && building.kind !== 'home' && building.jobs > 0) options.set(`job:${building.id}`, {
        id: `job:${building.id}`, kind: 'seek-known-job', targetId: building.id, roleId: 'entry-service',
        estimatedMinutes: 20, confidence: .8, risk: .15, observedAt: world.time, source: 'observation',
      });
      const market = life.markets[building.id];
      if (!market) continue;
      const open = isMarketOpen(world, building.id);
      for (const good of food) {
        const price = market.prices[good.id];
        if (!Number.isSafeInteger(price) || price! <= 0) continue;
        const stocked = (life.foodShelfLife ? freshFoodQuantity(world, building.id, good.id, world.time + 20)
          : life.inventories[building.id]?.[good.id] ?? 0) > 0;
        visibleSignals.push(`${building.id}:${good.id}:${price}:${Number(open)}:${Number(stocked)}`);
        options.set(`food:${building.id}:${good.id}`, {
          id: `food:${building.id}:${good.id}`, kind: 'buy-known', targetId: building.id, goodId: good.id,
          knownPriceCents: price, estimatedMinutes: 20, confidence: 1, risk: 0, observedAt: world.time, source: 'observation',
          requirements: [
            { key: 'own-cash', satisfied: cashCents >= price! },
            { key: `observed-stock:${building.id}:${good.id}`, satisfied: stocked },
            { key: `observed-open:${building.id}`, satisfied: open },
          ],
        });
        if (!open || !stocked) options.set(`provider:${building.id}`, {
          id: `provider:${building.id}`, kind: 'wait-provider', targetId: building.id,
          estimatedMinutes: open ? 120 : untilOpening(world.time, market.opensAt), confidence: open ? .4 : 1,
          risk: open ? .3 : 0, observedAt: world.time, source: 'observation',
        });
      }
    }
  }
  const ownHome = citizen?.homeId ?? life.profiles[actorId]?.homeId;
  if (ownHome) options.set(`rest:${ownHome}`, {
    id: `rest:${ownHome}`, kind: 'rest', targetId: ownHome,
    estimatedMinutes: 60, confidence: 1, risk: 0, observedAt: world.time, source: 'self',
  });
  const region = world.regions[actor.position.regionId], journey = world.mobility?.journeys[actorId];
  return {
    at: world.time, actorId, regionId: actor.position.regionId,
    needs: { hunger: actor.needs.hunger, energy: actor.needs.energy, social: actor.needs.social },
    personality: citizen ? getEffectivePersonality(world, actorId) : { sociability: 50, diligence: 50, courage: 50, curiosity: 50 },
    cashCents, ownedFood, employment,
    options: [...options.values()].sort((a, b) => retentionRank(a, cashCents) - retentionRank(b, cashCents) || lexical(a.id, b.id)).slice(0, Math.max(1, Math.min(48, settings.maxOptions ?? 24))),
    signals: {
      knowledge: signal([...knowledgeSignals, ...visibleSignals]),
      route: journey ? `${journey.id}:${journey.status}:${journey.delayMinutes}` : `${actor.position.regionId}:${Math.floor(actor.position.x)}:${Math.floor(actor.position.y)}`,
      environment: region ? `${region.weather.condition}:${region.flood}:${region.fire}` : 'unknown',
    },
  };
}
