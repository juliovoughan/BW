import {
  incomingShipments, industryOffers, industryStoredUnits, industryStorageEligible, isUrbanResident, planShipment,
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
  constructor(private readonly ctx: EngineContext) {}
  install(): void {
    const { world, scheduler, bus } = this.ctx;
    if (this.installed || !world.industry) return;
    this.installed = true;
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
      if (event.source === 'industry') return;
      const relevant = event.commands.some(c => ['mobility.arrive', 'goods.adjust', 'citizen.die', 'action.start', 'action.complete', 'action.cancel', 'job.assign', 'job.leave', 'region.update'].includes(c));
      const changed = new Set(event.actorIds ?? []);
      for (const f of Object.values(world.industry!.facilities)) {
        const employees = world.buildings[f.buildingId]!.employees;
        if (!relevant && !employees.some(id => changed.has(id))) continue;
        const result = this.command({ type: 'industry.tick', facilityId: f.id });
        if (!result.ok) throw new Error(`Industry context update rejected: ${result.reason}`);
      }
      this.sync();
    }));
    this.sync();
  }
  dispose(): void { for (const off of this.off.splice(0)) off(); this.installed = false; }
  command(command: IndustryCommand): LifeResult { return this.commit([command]); }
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
    let missing = Math.max(0, target - (life.inventories[buildingId]?.[goodId] ?? 0) - incomingShipments(world, buildingId, goodId));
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
      if (business.project?.status === 'building') this.procure(business.id, 'building-material', world.economics!.settings.materialsPerOven);
    }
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
