import {
  industryWorkers, isFreightRouteBlocked, isInTransit, isUrbanResident, productiveWorkers,
  type Citizen, type EventBus, type WorldEventMap, type WorldState,
} from '@blackwater/core';

const sum = (values: readonly number[]) => values.reduce((n, value) => n + value, 0);
const count = <T>(values: readonly T[], predicate: (value: T) => boolean) => values.reduce((n, value) => n + Number(predicate(value)), 0);
const clamp = (value: number) => Math.max(0, Math.min(100, value));
function edible(world: WorldState, ownerId: string): number {
  return sum(Object.entries(world.life?.inventories[ownerId] ?? {}).map(([id, quantity]) => ((world.life?.goods[id]?.nutrition ?? 0) >= 10 ? world.life!.goods[id]!.nutrition : 0) * quantity));
}
function effectiveHunger(world: WorldState, citizen: Citizen): number {
  // A diagnostic projection, never written back. Sleeping/routine actors may not
  // have materialised their elapsed needs at the exact observation boundary.
  const elapsed = Math.max(0, world.time - citizen.lastUpdateAt);
  return clamp(citizen.needs.hunger + elapsed * (citizen.activity.kind === 'sleeping' ? .035 : .07));
}
interface ActorObservation { lastUpdateAt: number; hunger: number; eatingUntil?: number; foodNutrition: number }
export interface FoodObservationCounters {
  completedRoutineMealAttempts: number; routineMealsWithHungerReduction: number; routineMealFailures: number;
  routineMealInterrupted: number; foodPurchases: number; foodPurchaseUnits: number;
  observedConsumptionNutrition: number; observedConsumedUnits: number;
  hungryActorFoodMinutes: number; hungryActorFoodSamples: number;
  routineMealHungerBeforeTotal: number; routineMealHungerAfterTotal: number;
  maximumObservedAcquisitionToReductionMinutes: number; observedAcquisitionToReductionSamples: number;
}

/** Read-only, bounded observer. It retains one small record per known citizen,
 * not a world copy, and does no RNG, scheduler or resolver work. Observation
 * counters are operational evidence, intentionally absent from manual saves.
 */
export class FoodSupplyChainDiagnostics {
  private readonly previous = new Map<string, ActorObservation>();
  private readonly acquisitions = new Map<string, number>();
  private readonly off: (() => void)[] = [];
  private consumed: Record<string, number>;
  private transactionCursor: number;
  private lastSampleAt: number;
  private previousHungryWithFood = 0;
  private readonly values: FoodObservationCounters = {
    completedRoutineMealAttempts: 0, routineMealsWithHungerReduction: 0, routineMealFailures: 0, routineMealInterrupted: 0,
    foodPurchases: 0, foodPurchaseUnits: 0, observedConsumptionNutrition: 0, observedConsumedUnits: 0,
    hungryActorFoodMinutes: 0, hungryActorFoodSamples: 0, routineMealHungerBeforeTotal: 0, routineMealHungerAfterTotal: 0,
    maximumObservedAcquisitionToReductionMinutes: 0, observedAcquisitionToReductionSamples: 0,
  };
  constructor(private readonly world: WorldState, bus?: EventBus<WorldEventMap>) {
    if (!world.life) throw new Error('Food diagnostics requires the life subsystem.');
    this.consumed = { ...world.economics?.consumedGoods };
    this.transactionCursor = world.transactions.length; this.lastSampleAt = world.time;
    for (const citizen of Object.values(world.citizens)) this.remember(citizen);
    if (bus) this.off.push(bus.on('world.changed', event => this.observe(event)));
  }
  dispose(): void { for (const off of this.off.splice(0)) off(); this.previous.clear(); this.acquisitions.clear(); }
  counters(): FoodObservationCounters { return { ...this.values }; }
  private remember(citizen: Citizen): void {
    this.previous.set(citizen.id, { lastUpdateAt: citizen.lastUpdateAt, hunger: citizen.needs.hunger,
      ...(citizen.activity.kind === 'eating' ? { eatingUntil: citizen.activity.until } : {}), foodNutrition: edible(this.world, citizen.id) });
  }
  private observe(event: WorldEventMap['world.changed']): void {
    const { world } = this;
    // In ordinary hot runs the transaction array is append-only. If a caller
    // archives it, keep observing new tail records without inventing old sales.
    if (world.transactions.length < this.transactionCursor) this.transactionCursor = 0;
    for (let index = this.transactionCursor; index < world.transactions.length; index++) {
      const transaction = world.transactions[index]!;
      const match = /^Purchase: ([^ ]+) ×(\d+) from /.exec(transaction.reason);
      if (match && (world.life!.goods[match[1]!]!.nutrition ?? 0) >= 10) {
        this.values.foodPurchases++; this.values.foodPurchaseUnits += Number(match[2]);
        // A population meal can buy and consume in the same atomic proposal,
        // leaving no intermediate positive inventory for this observer to see.
        // The confirmed payment identifies a real acquisition at this instant.
        const actorId = world.accounts[transaction.from]?.ownerId;
        if (actorId && world.citizens[actorId] && !this.acquisitions.has(actorId)) this.acquisitions.set(actorId, transaction.at);
      }
    }
    this.transactionCursor = world.transactions.length;
    const currentConsumed = world.economics?.consumedGoods ?? {};
    for (const [id, quantity] of Object.entries(currentConsumed)) {
      const delta = quantity - (this.consumed[id] ?? 0);
      if (delta > 0) { this.values.observedConsumedUnits += delta; this.values.observedConsumptionNutrition += delta * (world.life!.goods[id]?.nutrition ?? 0); }
    }
    this.consumed = { ...currentConsumed };
    for (const id of event.actorIds ?? []) {
      const citizen = world.citizens[id]; if (!citizen) continue;
      const previous = this.previous.get(id), food = edible(world, id);
      if (previous) {
        if (food > previous.foodNutrition) this.acquisitions.set(id, world.time);
        const updated = citizen.lastUpdateAt !== previous.lastUpdateAt;
        if (previous.eatingUntil !== undefined && updated && event.source === 'population') {
          if (previous.eatingUntil <= world.time) {
            this.values.completedRoutineMealAttempts++;
            this.values.routineMealHungerBeforeTotal += previous.hunger;
            this.values.routineMealHungerAfterTotal += citizen.needs.hunger;
            if (citizen.needs.hunger < previous.hunger) {
              this.values.routineMealsWithHungerReduction++;
              const acquired = this.acquisitions.get(id);
              if (acquired !== undefined) {
                this.values.maximumObservedAcquisitionToReductionMinutes = Math.max(this.values.maximumObservedAcquisitionToReductionMinutes, world.time - acquired);
                this.values.observedAcquisitionToReductionSamples++; this.acquisitions.delete(id);
              }
            } else this.values.routineMealFailures++;
          } else if (citizen.activity.kind !== 'eating') this.values.routineMealInterrupted++;
        }
      }
      this.remember(citizen);
    }
  }
  sample() {
    const { world } = this, life = world.life!;
    const residents = Object.values(world.citizens).filter(citizen => citizen.alive && isUrbanResident(world, citizen.id));
    const foods = Object.values(life.goods).filter(good => good.nutrition >= 10);
    const regions = Object.values(world.regions).map(region => {
      const citizens = residents.filter(citizen => citizen.position.regionId === region.id);
      const markets = Object.keys(life.markets).filter(id => world.buildings[id]?.position.regionId === region.id);
      const nutrition = sum(markets.map(id => edible(world, id)));
      const affordable = (citizen: Citizen) => markets.some(id => world.economics?.businesses[id]?.status !== 'closed' && foods.some(good =>
        (life.inventories[id]?.[good.id] ?? 0) > 0 && (life.markets[id]?.prices[good.id] ?? Infinity) <= world.accounts[citizen.accountId]!.balanceCents));
      const needsMeal = (citizen: Citizen) => effectiveHunger(world, citizen) >= 55;
      const hungry = citizens.filter(needsMeal);
      return { id: region.id, residents: citizens.length, hungerAtLeast90: count(citizens, citizen => effectiveHunger(world, citizen) >= 90),
        storedHungerAtLeast90: count(citizens, citizen => citizen.needs.hunger >= 90),
        meanHunger: sum(citizens.map(citizen => effectiveHunger(world, citizen))) / Math.max(1, citizens.length),
        hungry: hungry.length, hungryWithFood: count(hungry, citizen => edible(world, citizen.id) > 0),
        hungryWithoutPurchasingPower: count(hungry, citizen => edible(world, citizen.id) === 0 && nutrition > 0 && !affordable(citizen)),
        hungryWithAffordableRetailFood: count(hungry, affordable), withoutMoney: count(citizens, citizen => world.accounts[citizen.accountId]!.balanceCents === 0),
        unemployed: count(citizens, citizen => !life.jobs[citizen.id]), inTransit: count(citizens, citizen => isInTransit(world, citizen.id)),
        activity: citizens.reduce<Record<string, number>>((result, citizen) => { result[citizen.activity.kind] = (result[citizen.activity.kind] ?? 0) + 1; return result; }, {}),
        retailNutrition: nutrition, householdNutrition: sum(citizens.map(citizen => edible(world, citizen.id))),
      };
    });
    const hungryWithFood = sum(regions.map(region => region.hungryWithFood));
    this.values.hungryActorFoodMinutes += this.previousHungryWithFood * Math.max(0, world.time - this.lastSampleAt);
    this.values.hungryActorFoodSamples += hungryWithFood; this.previousHungryWithFood = hungryWithFood; this.lastSampleAt = world.time;
    const facilities = Object.values(world.industry?.facilities ?? {}).map(facility => {
      const building = world.buildings[facility.buildingId]!, recipe = world.industry!.recipes[facility.recipeId]!, stock = life.inventories[facility.buildingId] ?? {};
      const workers = industryWorkers(world, facility), machines = Math.min(facility.machineryLimit, stock[recipe.equipmentGoodId] ?? 0);
      return { id: facility.id, recipeId: facility.recipeId, regionId: building.position.regionId, status: facility.status,
        stock: { ...stock }, inputReserve: Object.fromEntries(Object.keys(recipe.inputs).map(id => [id, stock[id] ?? 0])),
        machines, machineryLimit: facility.machineryLimit, storageCapacity: facility.storageCapacity,
        contractedWorkers: building.employees.length, productiveWorkers: workers.length,
        employeeIds: [...building.employees], employeeActivities: building.employees.map(id => ({ id, activity: world.citizens[id]?.activity.kind,
          hunger: world.citizens[id]?.needs.hunger, energy: world.citizens[id]?.needs.energy, regionId: world.citizens[id]?.position.regionId,
          inTransit: isInTransit(world, id), resident: isUrbanResident(world, id) })),
        theoreticalMachineBatchesPer480MinuteShift: machines * recipe.machineBatchesPerHour * 8,
        nominalContractLaborBatchesPer480MinuteShift: building.employees.length * 480 / recipe.workerMinutesPerBatch,
        actualRateBatchesPerMinute: facility.rateMilliBatches / 1000, rateValidUntil: facility.rateValidUntil,
        bottleneck: facility.bottleneck, totalBatches: facility.totalBatches, totalProduced: facility.totalProduced,
        observedDemand: facility.observedDemand, cashCents: world.accounts[building.accountId]!.balanceCents, expectedPriceCents: facility.expectedPriceCents,
      };
    });
    const businesses = Object.values(world.economics?.businesses ?? {}).map(business => {
      const building = world.buildings[business.id]!;
      return { id: business.id, regionId: building.position.regionId, status: business.status,
        stock: { ...life.inventories[business.id] }, prices: { ...life.markets[business.id]!.prices }, ovens: business.ovens,
        contractedWorkers: building.employees.length, productiveWorkers: productiveWorkers(world, business).length,
        employeeActivities: building.employees.map(id => ({ id, activity: world.citizens[id]?.activity.kind, hunger: world.citizens[id]?.needs.hunger, regionId: world.citizens[id]?.position.regionId, inTransit: isInTransit(world, id) })),
        actualRateBatchesPerMinute: business.rateMilliBatches / 1000, inputTarget: business.inputTarget,
        physicalNeed: business.physicalNeed, desiredFoodPerDay: business.desiredFoodPerDay, effectiveDemand: business.effectiveDemand,
        potentialFoodPerDay: business.potentialFoodPerDay, unmetDemand: business.unmetDemand,
        totalProduced: business.totalProduced, totalSales: business.totalSales, totalRevenueCents: business.totalRevenueCents,
        totalInputCostCents: business.totalInputCostCents, totalWageCostCents: business.totalWageCostCents,
        wageArrearsCents: sum(Object.values(business.wageArrears)), fixedCostArrearsCents: business.fixedCostArrearsCents,
        cashCents: world.accounts[building.accountId]!.balanceCents, poorDays: business.poorDays, project: business.project,
        lastReviewAt: business.lastReviewAt, nextDecisionAt: business.nextDecisionAt,
      };
    });
    const orders = Object.values(world.transport?.orders ?? {}), shipments = Object.values(world.mobility?.shipments ?? {});
    return { at: world.time, minuteOfDay: world.time % 1440, residents: residents.length,
      hungerAtLeast90: sum(regions.map(region => region.hungerAtLeast90)), storedHungerAtLeast90: sum(regions.map(region => region.storedHungerAtLeast90)),
      meanHunger: sum(residents.map(citizen => effectiveHunger(world, citizen))) / Math.max(1, residents.length),
      hungryWithFood, regions, facilities, businesses,
      external: { stock: { ...life.inventories.world }, accountCents: world.accounts[world.transport?.outsideAccountId ?? '']?.balanceCents ?? 0,
        routes: Object.values(world.transport?.routes ?? {}).map(route => ({ id: route.id, blocked: isFreightRouteBlocked(world, route), closedUntil: route.closedUntil })) },
      distribution: { externalOrders: orders.length, externalDelivered: count(orders, order => order.status === 'delivered'), externalInTransit: count(orders, order => order.status === 'in-transit'),
        externalFoodCargoNutrition: sum(orders.map(order => order.cargoQuantity * (life.goods[order.goodId]?.nutrition ?? 0))),
        externalDelayed: count(orders, order => order.delayMinutes > 0), localShipments: shipments.length,
        localDelivered: count(shipments, shipment => shipment.status === 'delivered'), localInTransit: count(shipments, shipment => shipment.status === 'in-transit'),
        localDelayed: count(shipments, shipment => shipment.delayMinutes > 0), localCargo: shipments.filter(shipment => shipment.status === 'in-transit').map(shipment => ({ id: shipment.id, goodId: shipment.goodId, quantity: shipment.cargoQuantity, fromId: shipment.fromId, toId: shipment.toId, eta: shipment.eta, delayMinutes: shipment.delayMinutes })) },
      consumption: { counters: this.counters(), consumedGoods: { ...world.economics?.consumedGoods }, householdNutrition: sum(residents.map(citizen => edible(world, citizen.id))),
        retailNutrition: sum(Object.keys(life.markets).map(id => edible(world, id))), trades: life.stats.trades, consumedUnits: life.stats.consumed },
      industry: { ...world.industry?.stats }, economics: { ...world.economics?.stats }, demography: { ...world.demography?.stats },
      limitations: ['Stored hunger and elapsed-needs diagnostic projection are reported separately. The projection is not a simulation command.',
        'Food inventory and purchasing-power observations do not imply a character knows global availability.',
        'Machine and contract-shift capacities are upper bounds; elapsed observed production and physically present workers are separate.',
        'Meal attempts are observed only for population-owned eating routines while this observer is attached. Purchase observations use appended canonical financial records; archival during observation requires a fresh observer.',
        'Acquisition-to-reduction latency is sampled from actor-visible inventory changes, not a promise of complete meal provenance.'] };
  }
}
export type FoodSupplyChainSample = ReturnType<FoodSupplyChainDiagnostics['sample']>;
