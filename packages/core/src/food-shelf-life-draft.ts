import { foodLotCompare, foodLotExpiry, foodShelfLifeMinutes, foodWasteOwner, type FoodLoss, type FoodLot, type FoodLotsByGood, type FoodStrategyLabel } from './food-shelf-life';
import type { WorldState } from './model';
import { invariant } from './validation';

type WasteLedger = 'wasteByGood' | 'wasteByActor' | 'wasteByRegion' | 'wasteByStrategy';
interface Host {
  world: WorldState;
  inventory(id: string): Readonly<Record<string, number>> | undefined;
  changeQuantity(ownerId: string, goodId: string, delta: number): void;
}

function mergeLots(existing: FoodLot[], arriving: FoodLot[]): FoodLot[] {
  const lots = [...existing, ...arriving].sort(foodLotCompare);
  const merged: FoodLot[] = [];
  for (const lot of lots) {
    const previous = merged.at(-1);
    if (!previous || foodLotCompare(previous, lot) !== 0) { merged.push(lot); continue; }
    const quantity = previous[1] + lot[1], valueCents = previous[2] + lot[2];
    invariant(Number.isSafeInteger(quantity) && Number.isSafeInteger(valueCents), 'Food lot overflow');
    merged[merged.length - 1] = lot[3] ? [lot[0], quantity, valueCents, lot[3]] : [lot[0], quantity, valueCents];
  }
  return merged;
}

function resized(lot: FoodLot, quantity: number, valueCents: number): FoodLot {
  return lot[3] ? [lot[0], quantity, valueCents, lot[3]] : [lot[0], quantity, valueCents];
}

/** Changes are committed only after the rest of the world proposal validates. */
export class FoodShelfLifeDraft {
  private readonly inventories = new Map<string, FoodLotsByGood>();
  private readonly holds = new Map<string, FoodLotsByGood>();
  private readonly losses = new Map<WasteLedger, Map<string, FoodLoss>>();
  private consumedUnits = 0;
  private consumedAge = 0;
  constructor(private readonly host: Host) {}
  private get state() { return this.host.world.life!.foodShelfLife!; }
  private get now() { return this.host.world.time; }
  private ttl(goodId: string) { return foodShelfLifeMinutes(this.host.world, goodId); }

  private edit(id: string, held = false): FoodLotsByGood {
    const changes = held ? this.holds : this.inventories;
    let groups = changes.get(id);
    if (!groups) {
      groups = { ...(held ? this.state.holds : this.state.lots)[id] };
      changes.set(id, groups);
    }
    return groups;
  }

  private increment(ledger: WasteLedger, id: string, units: number, valueCents: number): void {
    let changes = this.losses.get(ledger);
    if (!changes) { changes = new Map(); this.losses.set(ledger, changes); }
    const old = changes.get(id) ?? this.state[ledger][id];
    const next = { units: (old?.units ?? 0) + units, valueCents: (old?.valueCents ?? 0) + valueCents };
    invariant(Number.isSafeInteger(next.units) && Number.isSafeInteger(next.valueCents), 'Food waste summary overflow');
    changes.set(id, next);
  }

  private spoil(ownerId: string, goodId: string, lot: FoodLot): void {
    const [, units, valueCents, strategy] = lot;
    const { actor, region } = foodWasteOwner(this.host.world, ownerId);
    this.increment('wasteByGood', goodId, units, valueCents);
    this.increment('wasteByRegion', region ?? 'outside', units, valueCents);
    if (actor) this.increment('wasteByActor', actor, units, valueCents);
    if (strategy) this.increment('wasteByStrategy', strategy, units, valueCents);
  }

  private createdLot(goodId: string, quantity: number): FoodLot {
    const value = this.host.world.life!.goods[goodId]!.basePriceCents * quantity;
    invariant(Number.isSafeInteger(value), 'Food lot book value overflow');
    return [foodLotExpiry(this.now, this.ttl(goodId)!), quantity, value];
  }

  private take(ownerId: string, goodId: string, quantity: number): FoodLot[] {
    const groups = this.edit(ownerId), existing = groups[goodId] ?? [];
    let need = quantity, tracked = 0;
    const picked: FoodLot[] = [], remainder: FoodLot[] = [];
    for (const lot of existing) {
      tracked += lot[1];
      if (!need || lot[0] <= this.now) { remainder.push(lot); continue; }
      const amount = Math.min(need, lot[1]);
      if (amount === lot[1]) picked.push(lot);
      else {
        // Safe for large indivisible book values. Splitting never changes aggregate value.
        const value = Number(BigInt(lot[2]) * BigInt(amount) / BigInt(lot[1]));
        picked.push(resized(lot, amount, value));
        remainder.push(resized(lot, lot[1] - amount, lot[2] - value));
      }
      need -= amount;
    }
    if (need && ownerId === 'world' && (this.host.inventory(ownerId)?.[goodId] ?? 0) - tracked >= need) {
      picked.push(this.createdLot(goodId, need));
      need = 0;
    }
    invariant(need === 0, 'Insufficient unexpired food');
    this.host.changeQuantity(ownerId, goodId, -quantity);
    if (remainder.length) groups[goodId] = remainder;
    else delete groups[goodId];
    return picked;
  }

  private put(ownerId: string, goodId: string, lots: FoodLot[]): number {
    if (!lots.length) return 0;
    const group = this.edit(ownerId);
    const quantity = lots.reduce((sum, lot) => sum + lot[1], 0);
    this.host.changeQuantity(ownerId, goodId, quantity);
    group[goodId] = mergeLots(group[goodId] ?? [], lots);
    return quantity;
  }

  private revalue(lots: FoodLot[], priceCents?: number, strategy?: FoodStrategyLabel): FoodLot[] {
    if (priceCents === undefined) return lots;
    return lots.map(lot => {
      const value = priceCents * lot[1];
      invariant(Number.isSafeInteger(value) && value >= 0, 'Food purchase book value overflow');
      return strategy ? [lot[0], lot[1], value, strategy] : [lot[0], lot[1], value];
    });
  }

  private recordMeal(goodId: string, lots: FoodLot[]): void {
    const ttl = this.ttl(goodId)!;
    for (const lot of lots) {
      invariant(lot[0] > this.now, 'Expired food cannot be consumed');
      this.consumedUnits += lot[1];
      this.consumedAge += lot[1] * (this.now - (lot[0] - ttl));
    }
    invariant(Number.isSafeInteger(this.state.consumed.units + this.consumedUnits)
      && Number.isSafeInteger(this.state.consumed.ageMinutes + this.consumedAge), 'Food consumption summary overflow');
  }

  adjust(ownerId: string, goodId: string, delta: number): void {
    if (delta < 0) this.take(ownerId, goodId, -delta);
    else this.put(ownerId, goodId, [this.createdLot(goodId, delta)]);
  }

  consume(ownerId: string, goodId: string, quantity: number): void {
    this.recordMeal(goodId, this.take(ownerId, goodId, quantity));
  }

  transfer(fromId: string, toId: string, goodId: string, quantity: number, priceCents?: number, strategy?: FoodStrategyLabel): void {
    const lots = this.take(fromId, goodId, quantity);
    this.put(toId, goodId, this.revalue(lots, priceCents, strategy));
  }

  load(ownerId: string, holdId: string, goodId: string, quantity: number, priceCents?: number): void {
    const hold = this.edit(holdId, true);
    invariant(!hold[goodId], 'Food already loaded');
    hold[goodId] = this.revalue(this.take(ownerId, goodId, quantity), priceCents);
  }

  deliver(ownerId: string, holdId: string, goodId: string): number {
    const hold = this.edit(holdId, true), lots = hold[goodId];
    invariant(lots, 'Food hold missing');
    delete hold[goodId];
    const fresh: FoodLot[] = [];
    for (const lot of lots) {
      if (lot[0] <= this.now) this.spoil(ownerId, goodId, lot);
      else fresh.push(lot);
    }
    return this.put(ownerId, goodId, fresh);
  }

  finishHeldAction(ownerId: string, holdId: string, interrupted: boolean): void {
    const hold = this.edit(holdId, true);
    for (const [goodId, lots] of Object.entries(hold)) {
      if (interrupted) this.deliver(ownerId, holdId, goodId);
      else {
        this.recordMeal(goodId, lots);
        delete hold[goodId];
      }
    }
  }

  expire(ownerId: string): void {
    const groups = this.edit(ownerId);
    for (const [goodId, lots] of Object.entries(groups)) {
      let spoiled = 0, index = 0;
      for (; index < lots.length; index++) {
        const lot = lots[index]!;
        if (lot[0] > this.now) break;
        spoiled += lot[1];
        this.spoil(ownerId, goodId, lot);
      }
      if (!spoiled) continue;
      this.host.changeQuantity(ownerId, goodId, -spoiled);
      if (index === lots.length) delete groups[goodId];
      else groups[goodId] = lots.slice(index);
    }
  }

  commit(): void {
    for (const [root, changes] of [[this.state.lots, this.inventories], [this.state.holds, this.holds]] as const) {
      for (const [id, groups] of changes) {
        if (Object.keys(groups).length) root[id] = groups;
        else delete root[id];
      }
    }
    for (const [ledger, changes] of this.losses) for (const [id, value] of changes) this.state[ledger][id] = value;
    this.state.consumed.units += this.consumedUnits;
    this.state.consumed.ageMinutes += this.consumedAge;
  }
}
