import {
  foodShelfLifeMinutes, freshFoodQuantity, isInTransit, nextFoodExpiry, PANTRY_MIN_NUTRITION,
  type Citizen, type Position, type WorldState,
} from '@blackwater/core';
import { isMarketOpen } from '../economy/planning';
import { ROUTINE_MEAL_MINUTES } from '../food/meals';
import type { SharedContext } from '../population/brains';

export interface KnownFoodMarket { id: string; position: Position; opensAt: number; closesAt: number }
export interface ObservedMarketOffer { priceCents: number; quantity: number; open: boolean; observedAt: number }

const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const OBSERVATION_RADIUS = 80;
const MIN_REPORT_CONFIDENCE = 0.5;

export const marketRestockLabel = (marketId: string, goodId: string) => `market-restocked:${marketId}:${goodId}`;

/** Read-only planning projection. Published locations and hours are separate
 * from local observations and the actor's own received reports. */
export class KnowledgeView {
  private readonly publicMarketId: string | undefined;

  constructor(private readonly world: WorldState, private readonly citizen: Citizen) {
    const region = world.buildings[citizen.homeId]?.position.regionId;
    this.publicMarketId = region ? `work-${region}-0001` : undefined;
  }

  observes(position: Position): boolean {
    const { world, citizen } = this;
    return citizen.alive && !isInTransit(world, citizen.id) && !world.life?.activeActions[citizen.id]
      && !(citizen.activity.kind === 'sleeping' && citizen.activity.until > world.time)
      && position.regionId === citizen.position.regionId
      && Math.hypot(position.x - citizen.position.x, position.y - citizen.position.y)
        <= (world.society?.settings.interactionRadius ?? OBSERVATION_RADIUS);
  }

  knowsMarket(id: string): boolean {
    const location = this.world.buildings[id]?.position;
    return !!location && !!this.world.life?.markets[id] && (id === this.publicMarketId
      || this.observes(location) || this.receivedMarketReport(id));
  }

  marketHours(id: string): { opensAt: number; closesAt: number } | undefined {
    if (!this.knowsMarket(id)) return undefined;
    const { opensAt, closesAt } = this.world.life!.markets[id]!;
    return { opensAt, closesAt };
  }

  knownFoodMarkets(candidates: Iterable<string> = Object.keys(this.world.life?.markets ?? {})): KnownFoodMarket[] {
    const result: KnownFoodMarket[] = [];
    for (const id of [...new Set(candidates)].sort(lexical)) {
      const position = this.world.buildings[id]?.position;
      if (!position || position.regionId !== this.citizen.position.regionId) continue;
      const hours = this.marketHours(id);
      if (hours) result.push({ id, position: { ...position }, ...hours });
    }
    return result;
  }

  marketOffer(id: string, goodId: string, checkoutMinutes = 0): ObservedMarketOffer | undefined {
    const position = this.world.buildings[id]?.position;
    if (!position || !this.observes(position)) return undefined;
    const { world } = this, life = world.life, priceCents = life?.markets[id]?.prices[goodId];
    if (!Number.isSafeInteger(priceCents) || priceCents! < 1 || (life?.goods[goodId]?.nutrition ?? 0) < PANTRY_MIN_NUTRITION) return undefined;
    const open = isMarketOpen(world, id);
    // The first valid serving offered at the counter must last through the meal.
    const expiresAt = life?.foodShelfLife && foodShelfLifeMinutes(world, goodId) !== undefined
      ? nextFoodExpiry(world, id, goodId) ?? 0 : Infinity;
    const mealThrough = world.time + checkoutMinutes + ROUTINE_MEAL_MINUTES;
    const quantity = open && expiresAt > mealThrough ? freshFoodQuantity(world, id, goodId, mealThrough) : 0;
    return { priceCents: priceCents!, quantity, open, observedAt: world.time };
  }

  observedFoodAvailable(id: string, goodId?: string, checkoutMinutes = 0): boolean | undefined {
    const position = this.world.buildings[id]?.position, market = this.world.life?.markets[id];
    if (!position || !market || !this.observes(position)) return undefined;
    return goodId === undefined ? Object.keys(market.prices).some(good => (this.marketOffer(id, good, checkoutMinutes)?.quantity ?? 0) > 0)
      : (this.marketOffer(id, goodId, checkoutMinutes)?.quantity ?? 0) > 0;
  }

  restockEvidence(id: string, goodId?: string, after = -1, checkoutMinutes = 0): boolean {
    const direct = this.observedFoodAvailable(id, goodId, checkoutMinutes);
    return direct === undefined ? this.receivedMarketReport(id, goodId, after, true) : direct && this.world.time > after;
  }

  private receivedMarketReport(id: string, goodId?: string, after = -1, requireRestock = false): boolean {
    const record = this.world.society?.actors[this.citizen.id];
    if (!record) return false;
    const restock = `market-restocked:${id}:`, stockout = `market-stockout:${id}:`;
    let newestRestock = after, newestStockout = after;
    for (const known of Object.values(record.knowledge)) {
      if (known.learnedAt > this.world.time || known.learnedAt <= after || known.certainty < MIN_REPORT_CONFIDENCE) continue;
      const belief = record.beliefs[known.factId];
      if (belief && belief.confidence < MIN_REPORT_CONFIDENCE) continue;
      const claim = belief?.claim ?? known.receivedClaim;
      if (claim.type !== 'incident') continue;
      const prefix = claim.label.startsWith(restock) ? restock : claim.label.startsWith(stockout) ? stockout : undefined;
      if (!prefix || goodId !== undefined && claim.label !== prefix + goodId) continue;
      if (!requireRestock) return true;
      if (prefix === restock) newestRestock = Math.max(newestRestock, known.learnedAt);
      else newestStockout = Math.max(newestStockout, known.learnedAt);
    }
    return newestRestock > newestStockout;
  }
}

export function phase12FoodProductionOpportunity(world: WorldState, citizen: Citizen,
  context: Pick<SharedContext, 'minuteOfDay' | 'storm' | 'isNight'>, marketIds?: Iterable<string>): boolean {
  const life = world.life, contract = life?.jobs[citizen.id];
  if (!life || !contract || citizen.needs.hunger < 73 || citizen.needs.energy < 30 || context.storm || context.isNight) return false;
  const minute = context.minuteOfDay;
  const onShift = contract.startMinute < contract.endMinute ? minute >= contract.startMinute && minute < contract.endMinute
    : minute >= contract.startMinute || minute < contract.endMinute;
  if (!onShift) return false;
  const workplace = world.buildings[contract.workplaceId]?.position;
  // Work does not require advance knowledge of raw materials. Special choice
  // to produce food requires actually being at one's own workstation.
  if (!workplace || workplace.regionId !== citizen.position.regionId
    || Math.hypot(workplace.x - citizen.position.x, workplace.y - citizen.position.y) > 4) return false;
  const view = new KnowledgeView(world, citizen);
  if (!view.observes(workplace)) return false;
  const business = world.economics?.businesses[contract.workplaceId];
  if (!business || business.status !== 'operating' || business.ovens < 1 || (life.inventories[contract.workplaceId]?.flour ?? 0) < 1) return false;
  if (Object.keys(life.inventories[citizen.id] ?? {}).some(goodId => (life.goods[goodId]?.nutrition ?? 0) >= PANTRY_MIN_NUTRITION
    && freshFoodQuantity(world, citizen.id, goodId, world.time + ROUTINE_MEAL_MINUTES) > 0)) return false;
  const funds = world.accounts[citizen.accountId]?.balanceCents ?? 0;
  return !view.knownFoodMarkets(marketIds).some(market => Object.keys(life.goods).some(goodId => {
    const offer = view.marketOffer(market.id, goodId);
    return offer !== undefined && offer.quantity > 0 && offer.priceCents <= funds;
  }));
}
