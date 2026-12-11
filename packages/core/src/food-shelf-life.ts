import type { Tick, WorldState } from './model';
import { householdPantryOwner } from './households';
import { pantryOwner } from './pantry';
import { invariant } from './validation';

const DAY = 1440;
const BATCH_MINUTES = 60;
export const FOOD_STRATEGIES = ['DAILY', 'SHORT', 'WEEKLY', 'EXTENDED'] as const;
export type FoodStrategyLabel = typeof FOOD_STRATEGIES[number];

/** Group remaining units that share an expiry hour and acquisition strategy.
 * The aggregate book value survives moves and is divided proportionally on a split. */
export type FoodLot = [expiresAt: Tick, quantity: number, valueCents: number, strategy?: FoodStrategyLabel];
export type FoodLotsByGood = Record<string, FoodLot[]>;
export interface FoodLoss {
  units: number;
  valueCents: number;
}

export interface FoodShelfLifeState {
  version: 1;
  lots: Record<string, FoodLotsByGood>;
  holds: Record<string, FoodLotsByGood>;
  wasteByGood: Record<string, FoodLoss>;
  wasteByActor: Record<string, FoodLoss>;
  wasteByRegion: Record<string, FoodLoss>;
  wasteByStrategy: Record<string, FoodLoss>;
  consumed: { units: number; ageMinutes: number };
}

/** Shelf life for existing prepared products. Bottled water and recipe inputs
 * remain stable in their current catalogues. Future edible goods get a medium lifetime. */
export function shelfLifeMinutes(goodId: string, nutrition?: number): number | undefined {
  if (goodId === 'bread') return 3 * DAY;
  if (goodId === 'cracker') return 14 * DAY;
  return nutrition !== undefined && nutrition >= 10 ? 3 * DAY : undefined;
}

export function foodShelfLifeMinutes(world: WorldState, goodId: string): number | undefined {
  const definition = world.life?.goods[goodId];
  return definition && shelfLifeMinutes(goodId, definition.nutrition);
}

export function foodLotExpiry(at: Tick, minutes: number): number {
  return Math.floor(at / BATCH_MINUTES) * BATCH_MINUTES + minutes;
}

export function foodCargoHold(kind: 'regional' | 'external', id: string): string {
  return `food:${kind}:${id}`;
}

export function foodActionHold(id: string): string { return `food:action:${id}`; }

function lotQuantity(lots: readonly FoodLot[] | undefined): number {
  let quantity = 0;
  for (const lot of lots ?? []) quantity += lot[1];
  return quantity;
}

export function freshFoodQuantity(world: WorldState, ownerId: string, goodId: string, at = world.time): number {
  const raw = world.life?.inventories[ownerId]?.[goodId] ?? 0;
  const state = world.life?.foodShelfLife;
  if (!state || raw === 0 || !foodShelfLifeMinutes(world, goodId)) return raw;
  const lots = state.lots[ownerId]?.[goodId];
  if (!lots?.length) return ownerId === 'world' ? raw : 0;
  if (lots[0]![0] > at) return raw;
  let expired = 0;
  for (const lot of lots) {
    if (lot[0] > at) break;
    expired += lot[1];
  }
  return raw - expired;
}

export function nextFoodExpiry(world: WorldState, ownerId: string, goodId: string, at = world.time): number | undefined {
  return world.life?.foodShelfLife?.lots[ownerId]?.[goodId]?.find(lot => lot[0] > at)?.[0];
}

/** Callers pass a pantry only after checking physical access to it. */
export function earliestOwnedFood(world: WorldState, ownerId: string, pantryId?: string, at = world.time): { goodId: string; ownerId: string; expiresAt: number } | undefined {
  let choice: { goodId: string; ownerId: string; expiresAt: number } | undefined;
  for (const id of pantryId ? [ownerId, pantryId] : [ownerId]) {
    const groups = world.life?.foodShelfLife?.lots[id];
    for (const [goodId, lots] of Object.entries(groups ?? {})) {
      const first = lots.find(lot => lot[0] > at);
      if (!first || (world.life?.goods[goodId]?.nutrition ?? 0) < 10) continue;
      if (!choice || first[0] < choice.expiresAt || first[0] === choice.expiresAt && goodId < choice.goodId) {
        choice = { goodId, ownerId: id, expiresAt: first[0] };
      }
    }
  }
  return choice;
}

export function heldFoodIsFresh(world: WorldState, actionId: string): boolean {
  const hold = world.life?.foodShelfLife?.holds[foodActionHold(actionId)];
  return !hold || Object.values(hold).every(lots => (lots[0]?.[0] ?? Number.MAX_SAFE_INTEGER) > world.time);
}

function actionFoodCost(world: WorldState, actionId: string, actorId: string): Record<string, number> {
  const life = world.life!, action = life.activeActions[actorId];
  if (action?.kind !== 'eat' || action.id !== actionId) return {};
  const object = life.objects[action.objectId];
  return (object && life.objectDefinitions[object.definitionId]?.actions.find(a => a.id === action.affordanceId)?.goodsCost) ?? {};
}

/** Retain every unit in old inventories. The hour containing the saved time is
 * the deterministic age origin for food whose production date was not recorded.
 * The existing infinite-distance external counterparty is a finite wholesale
 * reserve. Its original abstract supply begins ageing when physically released. */
export function initializeFoodShelfLife(world: WorldState): void {
  const life = world.life;
  invariant(life, 'Food shelf life requires canonical inventories');
  if (life.foodShelfLife) return;
  const state: FoodShelfLifeState = {
    version: 1, lots: {}, holds: {}, wasteByGood: {}, wasteByActor: {}, wasteByRegion: {}, wasteByStrategy: {},
    consumed: { units: 0, ageMinutes: 0 },
  };
  function stamp(stock: Record<string, number>, price?: number): FoodLotsByGood {
    const entries: [string, FoodLot[]][] = [];
    for (const [id, quantity] of Object.entries(stock)) {
      const ttl = foodShelfLifeMinutes(world, id);
      if (quantity && ttl) entries.push([id, [[foodLotExpiry(world.time, ttl), quantity, quantity * (price ?? life!.goods[id]!.basePriceCents)]]]);
    }
    return Object.fromEntries(entries);
  }
  for (const [ownerId, stock] of Object.entries(life.inventories)) {
    if (ownerId === 'world') continue;
    const groups = stamp(stock);
    if (Object.keys(groups).length) state.lots[ownerId] = groups;
  }
  for (const action of Object.values(life.activeActions)) {
    const groups = stamp(actionFoodCost(world, action.id, action.actorId));
    if (Object.keys(groups).length) state.holds[foodActionHold(action.id)] = groups;
  }
  for (const shipment of Object.values(world.mobility?.shipments ?? {})) {
    const groups = stamp({ [shipment.goodId]: shipment.cargoQuantity }, shipment.unitPriceCents);
    if (Object.keys(groups).length) state.holds[foodCargoHold('regional', shipment.id)] = groups;
  }
  for (const order of Object.values(world.transport?.orders ?? {})) {
    const groups = stamp({ [order.goodId]: order.cargoQuantity }, order.unitPriceCents);
    if (Object.keys(groups).length) state.holds[foodCargoHold('external', order.id)] = groups;
  }
  life.foodShelfLife = state;
}

export function foodLotCompare(a: FoodLot, b: FoodLot): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  const tagA = a[3] ?? '', tagB = b[3] ?? '';
  return tagA < tagB ? -1 : tagA > tagB ? 1 : 0;
}

function checkLots(lots: FoodLot[], world: WorldState, goodId: string): void {
  const ttl = foodShelfLifeMinutes(world, goodId);
  invariant(ttl && Array.isArray(lots) && lots.length > 0, 'Unsupported food lot');
  for (let index = 0; index < lots.length; index++) {
    const lot = lots[index]!;
    invariant(Array.isArray(lot) && (lot.length === 3 || lot.length === 4) && lot.slice(0, 3).every(n => Number.isSafeInteger(n) && Number(n) >= 0)
      && lot[1] > 0 && lot[0] >= ttl && lot[0] <= foodLotExpiry(world.time, ttl)
      && (lot.length === 3 || FOOD_STRATEGIES.includes(lot[3]!)), 'Invalid food lot');
    invariant(index === 0 || foodLotCompare(lots[index - 1]!, lot) < 0, 'Food lots must be ordered and consolidated');
  }
}

export function assertFoodShelfLifeIntegrity(world: WorldState): void {
  const state = world.life?.foodShelfLife;
  if (!state) return;
  invariant(state.version === 1, 'Unsupported food shelf life version');
  invariant(state.lots && state.holds && state.consumed, 'Food inventory metadata missing');
  const life = world.life!;
  for (const [id, stock] of Object.entries(life.inventories)) {
    for (const [good, quantity] of Object.entries(stock)) {
      if (!foodShelfLifeMinutes(world, good)) continue;
      const tracked = lotQuantity(state.lots[id]?.[good]);
      invariant(id === 'world' ? tracked <= quantity : tracked === quantity, 'Food lot quantity differs from owned stock');
    }
  }
  for (const [id, groups] of Object.entries(state.lots)) {
    invariant(life.inventories[id] && Object.keys(groups).length, 'Unowned food lots');
    for (const [good, lots] of Object.entries(groups)) {
      checkLots(lots, world, good);
      invariant((life.inventories[id]![good] ?? 0) >= lotQuantity(lots), 'Unowned food lot quantity');
    }
  }
  const expected = new Map<string, Record<string, number>>();
  function expect(id: string, stock: Record<string, number>): void {
    const prepared = Object.fromEntries(Object.entries(stock).filter(([good, quantity]) => quantity && foodShelfLifeMinutes(world, good)));
    if (Object.keys(prepared).length) expected.set(id, prepared);
  }
  for (const action of Object.values(life.activeActions)) expect(foodActionHold(action.id), actionFoodCost(world, action.id, action.actorId));
  for (const shipment of Object.values(world.mobility?.shipments ?? {})) if (shipment.cargoQuantity) {
    expect(foodCargoHold('regional', shipment.id), { [shipment.goodId]: shipment.cargoQuantity });
  }
  for (const order of Object.values(world.transport?.orders ?? {})) if (order.cargoQuantity) {
    expect(foodCargoHold('external', order.id), { [order.goodId]: order.cargoQuantity });
  }
  invariant(expected.size === Object.keys(state.holds).length, 'Food goods holding ledger mismatch');
  for (const [id, groups] of Object.entries(state.holds)) {
    const stock = expected.get(id);
    invariant(stock && Object.keys(groups).length === Object.keys(stock).length, 'Unknown food hold');
    for (const [good, lots] of Object.entries(groups)) {
      checkLots(lots, world, good);
      invariant(stock[good] === lotQuantity(lots), 'Food hold quantity mismatch');
    }
  }
  for (const ledger of [state.wasteByGood, state.wasteByActor, state.wasteByRegion, state.wasteByStrategy]) {
    invariant(ledger && typeof ledger === 'object' && !Array.isArray(ledger), 'Food waste summary missing');
    for (const loss of Object.values(ledger)) invariant(Number.isSafeInteger(loss.units) && loss.units > 0
      && Number.isSafeInteger(loss.valueCents) && loss.valueCents >= 0, 'Invalid food waste');
  }
  invariant(Number.isSafeInteger(state.consumed.units) && state.consumed.units >= 0
    && Number.isSafeInteger(state.consumed.ageMinutes) && state.consumed.ageMinutes >= 0, 'Invalid food age summary');
}

export function foodWasteOwner(world: WorldState, ownerId: string): { actor?: string; region?: string } {
  const common = householdPantryOwner(world, ownerId);
  if (common) return { region: world.buildings[common.homeId]?.position.regionId };
  const pantry = pantryOwner(ownerId);
  if (pantry) return { actor: pantry.actorId, region: world.buildings[pantry.homeId]?.position.regionId };
  const actor = world.citizens[ownerId] ?? (ownerId === world.player.id ? world.player : undefined);
  return actor ? { actor: ownerId, region: actor.position.regionId } : { region: world.buildings[ownerId]?.position.regionId };
}
