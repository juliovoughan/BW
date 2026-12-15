import {
  FORESTRY, WATER_CLIENTS, incomingIndustryGoods, industryOffers, industryStoredUnits, industryStorageEligible, isUrbanResident, planShipment,
  type IndustryCommand, type IndustryFacility, type LifeResult, type WorldCommand,
} from '@blackwater/core';
import type { EngineContext } from '../context';

const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
/** Scheduled production and paid procurement use the existing world resolver.
 * Individual object actions and population routines remain the sole labor source.
 */
export class IndustryEngine {
  private installed = false;
  private off: (() => void)[] = [];
  // Rebuildable invalidation hints, never another stock ledger. The resolver
  // replaces a touched inventory record, so identity proves unrelated writes
  // cannot affect this facility's prepared production context.
  private readonly stockReferences = new Map<string, Readonly<Record<string, number>> | undefined>();
  constructor(private readonly ctx: EngineContext) {}
  install(): void {
    const { world, scheduler, bus } = this.ctx;
    if (this.installed || !world.industry) return;
    this.installed = true;
    for (const facility of Object.values(world.industry.facilities)) this.rememberStock(facility.id);
    scheduler.register('industry.repair', () => {
      const wear = world.industry!.facilities[FORESTRY]?.machineWear;
      if (!wear?.pending) return;
      if (wear.pending.dueAt > world.time) return { nextAt: wear.pending.dueAt };
      const result = this.command({ type: 'industry.repair-finish', facilityId: FORESTRY, attempt: wear.attempts });
      if (!result.ok) throw new Error(result.reason);
    });
    this.syncRepair();
    scheduler.register('industry.production', task => {
      if (typeof task.payload !== 'string') throw new Error('Invalid industry task payload');
      const f = world.industry!.facilities[task.payload]; if (!f) return;
      const result = this.command({ type: 'industry.tick', facilityId: f.id }); if (!result.ok) throw new Error(result.reason);
      return { nextAt: Math.max(world.time + 1, world.industry!.facilities[f.id]!.rateValidUntil) };
    });
    scheduler.register('industry.review', task => {
      if (typeof task.payload !== 'string') throw new Error('Invalid industry review payload');
      const f = world.industry!.facilities[task.payload]; if (!f) return;
      const result = this.command({ type: 'industry.review', facilityId: f.id }); if (!result.ok) throw new Error(result.reason);
      this.staff(world.industry!.facilities[f.id]!); this.procureInputs(world.industry!.facilities[f.id]!);
      this.supplyFoodBusinesses(); this.sync();
      return { nextAt: world.industry!.facilities[f.id]!.nextReviewAt };
    });
    this.off.push(bus.on('world.changed', event => {
      // Recipe commands prepare their own facility. Freight issued by this
      // engine is still a stock change and must invalidate its real supplier.
      if (event.commands.some(type => type.startsWith('industry.repair-'))) this.syncRepair();
      if (event.source === 'industry' && event.commands.every(command => command.startsWith('industry.'))) return;
      const changed = new Set(event.actorIds ?? []), regions = new Set(event.regionIds ?? []);
      let invalidated = false;
      for (const f of Object.values(world.industry!.facilities)) {
        const building = world.buildings[f.buildingId]!;
        const stockChanged = !this.stockReferences.has(f.id) || this.stockReferences.get(f.id) !== world.life!.inventories[f.buildingId];
        // Previous productive workers remain relevant after death or job release
        // removes them from the canonical employee list. Their old rate must be
        // settled before the replacement context is prepared.
        const workerChanged = building.employees.some(id => changed.has(id)) || f.productionWorkerIds.some(id => changed.has(id))
          || changed.has(world.player.id) && world.life!.jobs[world.player.id]?.workplaceId === building.id;
        if (!stockChanged && !workerChanged && !regions.has(building.position.regionId)) continue;
        const result = this.command({ type: 'industry.tick', facilityId: f.id });
        if (!result.ok) throw new Error(`Industry context update rejected: ${result.reason}`);
        invalidated = true;
      }
      if (invalidated) this.sync();
    }));
    this.sync();
  }
  dispose(): void { for (const off of this.off.splice(0)) off(); this.stockReferences.clear(); this.installed = false; }
  private rememberStock(facilityId: string): void {
    const { world } = this.ctx, facility = world.industry?.facilities[facilityId];
    if (facility) this.stockReferences.set(facilityId, world.life!.inventories[facility.buildingId]);
  }
  command(command: IndustryCommand): LifeResult {
    const result = this.commit([command]);
    // Capture only this command's settled facility, synchronously. Refreshing all
    // references in a queued own-event callback could hide an external stock
    // change whose world.changed event has not been delivered yet.
    if (result.ok && command.type === 'industry.water-switch') for (const id of WATER_CLIENTS) this.rememberStock(id);
    if (result.ok && 'facilityId' in command) this.rememberStock(command.facilityId);
    return result;
  }
  expand(facilityId: string, projectId: string, equipmentDelta: number): LifeResult {
    const result = this.command({ type: 'industry.expand', facilityId, projectId, equipmentDelta });
    if (result.ok) this.sync(); return result;
  }
  /** Target includes stock already in transit; repeated calls never duplicate cargo.
   * Missing supply registers persistent demand rather than manufacturing resources.
   */
  procure(buildingId: string, goodId: string, target: number): LifeResult {
    const { world } = this.ctx, state = world.industry, life = world.life;
    if (!state || !life || !world.buildings[buildingId] || !life.goods[goodId] || !Number.isSafeInteger(target) || target < 0 || target > 10000000)
      return { ok: false, reason: 'Invalid industry procurement request' };
    const key = `${buildingId}:${goodId}`, previous = state.demands[key];
    if (!previous || previous.target !== target || previous.expiresAt <= world.time + state.settings.reviewIntervalMinutes) {
      const requested = this.command({ type: 'industry.demand', buyerId: buildingId, goodId, target });
      if (!requested.ok) return requested;
    }
    let missing = Math.max(0, target - (life.inventories[buildingId]?.[goodId] ?? 0) - incomingIndustryGoods(world, buildingId, goodId));
    if (!missing) return { ok: true };
    const facility = Object.values(state.facilities).find(f => f.buildingId === buildingId);
    if (facility && industryStorageEligible(goodId, state.recipes[facility.recipeId]!.equipmentGoodId)) {
      const pending = Object.values(world.mobility?.shipments ?? {}).reduce((n, s) => n + (s.toId === buildingId && s.status === 'in-transit' && industryStorageEligible(s.goodId, state.recipes[facility.recipeId]!.equipmentGoodId) ? s.cargoQuantity : 0), 0);
      missing = Math.min(missing, Math.max(0, facility.storageCapacity - industryStoredUnits(world, facility) - pending));
      if (!missing) return { ok: false, reason: 'Destination warehouse has no free capacity' };
    }
    let dispatched = 0, reason = 'Local supplier stock unavailable';
    for (const offer of industryOffers(world, goodId)) {
      if (offer.buildingId === buildingId || !missing) continue;
      let quantity = Math.min(10000, missing, offer.quantity);
      let plan = planShipment(world, { fromId: offer.buildingId, toId: buildingId, goodId, quantity, unitPriceCents: offer.unitPriceCents });
      // A finite route/account may admit a partial delivery. This bounded search
      // never alters quotes, RNG, capacity or funds until a valid plan is committed.
      while (!plan.ok && quantity > 1) {
        quantity = Math.max(1, Math.floor(quantity / 2));
        plan = planShipment(world, { fromId: offer.buildingId, toId: buildingId, goodId, quantity, unitPriceCents: offer.unitPriceCents });
      }
      if (!plan.ok) { reason = plan.reason ?? reason; continue; }
      const result = this.commit(plan.commands);
      if (!result.ok) { reason = result.reason ?? reason; continue; }
      dispatched += quantity; missing -= quantity;
    }
    return dispatched || !missing ? { ok: true } : { ok: false, reason };
  }
  private staff(facility: IndustryFacility): void {
    const { world } = this.ctx, state = world.industry!, building = world.buildings[facility.buildingId]!;
    if (facility.status !== 'operating') return;
    const target = Math.min(building.jobs, state.settings.staffingTarget * facility.machineryLimit);
    const missing = target - building.employees.length; if (missing <= 0) return;
    const candidates = Object.values(world.citizens).filter(c => c.alive && isUrbanResident(world, c.id) && !world.life!.jobs[c.id] && !world.life!.activeActions[c.id])
      .sort((a, b) => Number(b.position.regionId === building.position.regionId) - Number(a.position.regionId === building.position.regionId) || lexical(a.id, b.id));
    for (const c of candidates.slice(0, missing)) {
      const hired = this.command({ type: 'industry.hire', facilityId: facility.id, actorId: c.id });
      if (!hired.ok) break;
      // Job assignment changes canonical employment and wakes existing cohorts via
      // the normal world event. No artificial arrival or labor is injected here.
    }
  }
  private procureInputs(facility: IndustryFacility): void {
    const { world } = this.ctx, state = world.industry!, recipe = state.recipes[facility.recipeId]!;
    for (const [goodId, quantity] of Object.entries(recipe.inputs)) {
      if (industryOffers(world, goodId).length || Object.values(state.facilities).some(f => state.recipes[f.recipeId]?.outputs[goodId]))
        this.procure(facility.buildingId, goodId, quantity * recipe.inputReserveBatches * facility.machineryLimit);
    }
  }
  private supplyFoodBusinesses(): void {
    const { world } = this.ctx;
    for (const business of Object.values(world.economics?.businesses ?? {}).sort((a, b) => lexical(a.id, b.id))) {
      if (business.status !== 'operating') continue;
      this.procure(business.id, 'flour', Math.max(1, Math.ceil(business.inputTarget)));
      const settings = world.economics!.settings;
      // The project reserves delivered materials when it starts. Waiting for
      // "building" before ordering those inputs creates a circular dependency;
      // ordering again afterwards merely buys a second unused set.
      const expansionNeeded = business.effectiveDemand > business.potentialFoodPerDay * 1.08
        && business.ovens < settings.maxOvens && business.project?.status !== 'building';
      const ovenAvailable = (world.life!.inventories[business.id]?.oven ?? 0) + incomingIndustryGoods(world, business.id, 'oven');
      if (expansionNeeded && ovenAvailable > 0) this.procure(business.id, 'building-material', settings.materialsPerOven);
    }
  }
  private syncRepair(): void {
    const { world, scheduler } = this.ctx;
    const pending = world.industry!.facilities[FORESTRY]?.machineWear?.pending;
    const id = 'industry:repair:forestry', task = scheduler.getTask(id);
    if (!pending) { if (task) scheduler.cancel(id); return; }
    if (!task) scheduler.schedule({ id, kind: 'industry.repair', dueAt: pending.dueAt, priority: 22 });
    else if (task.dueAt !== pending.dueAt) scheduler.reschedule(id, pending.dueAt);
  }
  private sync(): void {
    if (!this.installed) return;
    const { world, scheduler } = this.ctx;
    for (const f of Object.values(world.industry!.facilities)) {
      const production = `industry:production:${f.id}`, review = `industry:review:${f.id}`;
      if (!scheduler.hasTask(production)) scheduler.schedule({ id: production, kind: 'industry.production', payload: f.id,
        dueAt: Math.max(world.time + 1, f.rateValidUntil), priority: 23, maxInterval: world.industry!.settings.productionIntervalMinutes });
      if (!scheduler.hasTask(review)) scheduler.schedule({ id: review, kind: 'industry.review', payload: f.id,
        dueAt: Math.max(world.time + 1, f.nextReviewAt), priority: 25, maxInterval: world.industry!.settings.reviewIntervalMinutes });
    }
  }
  private commit(commands: WorldCommand[]): LifeResult {
    const { world, resolver } = this.ctx;
    const result = resolver.resolve([{ id: `industry:${world.time}:${world.revision}`, source: 'industry', priority: 30, commands }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }
}
