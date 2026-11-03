import type { Account, Building, Citizen, Player, WorldCommand, WorldState } from '../model';
import { invariant } from '../validation';
import { isUrbanResident } from '../demography/selectors';
import { incomingShipments } from '../mobility/routes';
import { industryStoragePerBatch, industryStoredUnits } from './selectors';
import { prepareIndustryProduction } from './production';
import { validateIndustryFacility } from './validation';
import type { IndustryCommand, IndustryFacility, IndustryState } from './model';

interface IndustryHost {
  world: WorldState; account(id: string): Account; building(id: string): Building;
  actor(id: string, requireAlive?: boolean): Player | Citizen; apply(command: WorldCommand): void;
}
const integer = (n: number, minimum = 0) => Number.isSafeInteger(n) && n >= minimum;
/** Copy-on-write extension. All stock, payment and employment changes still pass the common resolver. */
export class IndustryDraft {
  private next?: IndustryState;
  private readonly touched = new Map<string, IndustryFacility>();
  private readonly stocks = new Map<string, Record<string, number>>();
  constructor(private readonly host: IndustryHost) {}
  private state(): IndustryState {
    const old = this.host.world.industry; invariant(old, 'Industry is not initialized');
    return this.next ??= { ...old, facilities: { ...old.facilities }, demands: { ...old.demands }, consumedGoods: { ...old.consumedGoods }, producedGoods: { ...old.producedGoods }, stats: { ...old.stats } };
  }
  private facility(id: string): IndustryFacility {
    const state = this.state(), old = state.facilities[id]; invariant(old, 'Unknown industry facility');
    const cached = this.touched.get(id); if (cached) return cached;
    const facility = { ...old, productionWorkerIds: [...old.productionWorkerIds], history: [...old.history], completedExpansions: { ...old.completedExpansions } };
    this.touched.set(id, facility); state.facilities[id] = facility; return facility;
  }
  private stock(id: string): Record<string, number> {
    let stock = this.stocks.get(id);
    if (!stock) { stock = { ...this.host.world.life!.inventories[id] }; this.stocks.set(id, stock); }
    return stock;
  }
  private goods(ownerId: string, goodId: string, delta: number): void {
    if (!delta) return;
    const stock = this.stock(ownerId), next = (stock[goodId] ?? 0) + delta;
    invariant(integer(next), 'Industry stock underflow/overflow'); stock[goodId] = next;
    this.host.apply({ type: 'goods.adjust', ownerId, goodId, delta, reason: 'Industry recipe transformation' });
  }
  private view(): WorldState { return { ...this.host.world, industry: this.state() }; }
  private settle(facility: IndustryFacility): void {
    const world = this.host.world, state = this.state(), recipe = state.recipes[facility.recipeId]!, stock = this.stock(facility.buildingId);
    const elapsed = Math.max(0, Math.min(world.time, facility.rateValidUntil) - facility.lastProductionAt);
    const credit = facility.productionCredit + elapsed * facility.rateMilliBatches;
    let batches = Math.min(Math.floor(credit / 1000), facility.inputBudget);
    for (const [goodId, count] of Object.entries(recipe.inputs)) batches = Math.min(batches, Math.floor((stock[goodId] ?? 0) / count));
    const storageDelta = industryStoragePerBatch(recipe);
    const storageLimit = storageDelta > 0 ? Math.floor(Math.max(0, facility.storageCapacity - industryStoredUnits(world, facility, stock)) / storageDelta) : Number.MAX_SAFE_INTEGER;
    batches = Math.max(0, Math.min(batches, storageLimit));
    facility.productionCredit = credit % 1000; // No unlimited banking of labor without inputs/capacity.
    if (batches) {
      for (const [id, count] of Object.entries(recipe.inputs)) { this.goods(facility.buildingId, id, -count * batches); state.consumedGoods[id] = (state.consumedGoods[id] ?? 0) + count * batches; }
      for (const [id, count] of Object.entries(recipe.outputs)) { this.goods(facility.buildingId, id, count * batches); state.producedGoods[id] = (state.producedGoods[id] ?? 0) + count * batches; }
      facility.totalBatches += batches; facility.totalProduced += batches * recipe.outputs[recipe.outputGoodId]!; state.stats.batches += batches;
    }
    state.stats.productionUpdates++;
    prepareIndustryProduction(this.view(), facility, stock);
  }
  apply(command: IndustryCommand): void {
    const world = this.host.world, state = this.state();
    switch (command.type) {
      case 'industry.tick': this.settle(this.facility(command.facilityId)); break;
      case 'industry.demand': {
        invariant(world.buildings[command.buyerId] && world.life!.goods[command.goodId], 'Unknown procurement buyer/good');
        invariant(integer(command.target) && command.target <= 10000000, 'Invalid procurement target');
        state.demands[`${command.buyerId}:${command.goodId}`] = { buyerId: command.buyerId, goodId: command.goodId, target: command.target, requestedAt: world.time, expiresAt: world.time + state.settings.demandLifetimeMinutes };
        break;
      }
      case 'industry.review': {
        const facility = this.facility(command.facilityId); this.settle(facility);
        const recipe = state.recipes[facility.recipeId]!, goodId = recipe.outputGoodId, stock = this.stock(facility.buildingId);
        for (const [key, demand] of Object.entries(state.demands)) if (demand.expiresAt <= world.time) delete state.demands[key];
        const demand = Object.values(state.demands).filter(d => d.goodId === goodId && d.buyerId !== facility.buildingId)
          .reduce((n, d) => n + Math.max(0, d.target - (world.life!.inventories[d.buyerId]?.[goodId] ?? 0) - incomingShipments(world, d.buyerId, goodId)), 0);
        facility.observedDemand = demand;
        let unitCost = recipe.workerMinutesPerBatch * state.settings.wageCentsPerMinute;
        for (const [id, count] of Object.entries(recipe.inputs)) {
          const supplier = Object.values(state.facilities).find(f => f.status === 'operating' && state.recipes[f.recipeId]!.outputGoodId === id);
          unitCost += count * (supplier?.expectedPriceCents ?? world.life!.goods[id]!.basePriceCents);
        }
        const base = world.life!.goods[goodId]!.basePriceCents, minimum = Math.ceil(base * state.settings.minimumPriceMultiplier), maximum = Math.floor(base * state.settings.maximumPriceMultiplier);
        const scarcity = demand > (stock[goodId] ?? 0) ? 1.12 : (stock[goodId] ?? 0) > facility.storageCapacity / 2 ? 0.95 : 1;
        const target = Math.max(minimum, Math.min(maximum, Math.ceil(Math.max(base, unitCost * 1.2) * scarcity)));
        const step = Math.max(1, Math.ceil(facility.expectedPriceCents * state.settings.maxPriceChangeFraction));
        facility.expectedPriceCents = Math.max(minimum, Math.min(maximum, facility.expectedPriceCents + Math.max(-step, Math.min(step, target - facility.expectedPriceCents))));
        facility.history.push({ at: world.time, produced: facility.totalProduced, stock: stock[goodId] ?? 0, demand,
          priceCents: facility.expectedPriceCents, bottleneck: facility.bottleneck, cashCents: this.host.account(world.buildings[facility.buildingId]!.accountId).balanceCents });
        if (facility.history.length > 32) facility.history.shift();
        facility.lastReviewAt = world.time; facility.nextReviewAt = world.time + state.settings.reviewIntervalMinutes; state.stats.reviews++;
        break;
      }
      case 'industry.hire': {
        const facility = this.facility(command.facilityId), building = this.host.building(facility.buildingId), actor = this.host.actor(command.actorId);
        invariant(facility.status === 'operating' && isUrbanResident(world, actor.id), 'Cannot hire at closed industry/nonresident');
        invariant(!world.life!.jobs[actor.id] && !world.life!.activeActions[actor.id], 'Industry applicant already employed/busy');
        invariant(this.host.account(building.accountId).balanceCents >= Math.ceil(state.settings.hiringReserveDays * 480 * state.settings.wageCentsPerMinute * (building.employees.length + 1)), 'Industry cannot fund hiring reserve');
        this.settle(facility);
        this.host.apply({ type: 'job.assign', actorId: actor.id, contract: { actorId: actor.id, workplaceId: building.id, wageCentsPerMinute: state.settings.wageCentsPerMinute, startMinute: 480, endMinute: 960, experience: 0, roleId: 'entry-service' } });
        if (actor.id !== world.player.id) {
          const citizen = actor as Citizen;
          this.host.apply({ type: 'citizen.update', citizenId: actor.id, patch: { goals: [...citizen.goals.filter(g => g.kind !== 'work'), { id: `industry-work:${actor.id}`, kind: 'work', targetId: building.id, priority: 55 }], nextDecisionAt: world.time } });
        }
        // Preparation on the next actor event sees the canonical job; no invented immediate labor.
        state.stats.hires++; break;
      }
      case 'industry.expand': {
        const facility = this.facility(command.facilityId), project = world.property?.projects[command.projectId];
        invariant(integer(command.equipmentDelta, 1), 'Invalid industry expansion');
        if (facility.completedExpansions[command.projectId] !== undefined) { invariant(facility.completedExpansions[command.projectId] === command.equipmentDelta, 'Expansion replay changed quantity'); break; }
        invariant(project?.status === 'completed' && project.targetBuildingId === facility.buildingId && project.kind === 'productive' && project.expansionUnits === command.equipmentDelta, 'Industry expansion requires completed matching construction');
        this.settle(facility); facility.machineryLimit += command.equipmentDelta;
        facility.storageCapacity += state.recipes[facility.recipeId]!.storageUnits * command.equipmentDelta;
        facility.completedExpansions[command.projectId] = command.equipmentDelta; state.stats.expansions++;
        prepareIndustryProduction(this.view(), facility, this.stock(facility.buildingId)); break;
      }
    }
  }
  prepare(): void {
    if (!this.next) return;
    for (const n of Object.values(this.next.stats)) invariant(integer(n), 'Industry counter overflow');
    for (const facility of this.touched.values()) validateIndustryFacility(facility, this.next, this.view());
  }
  commit(): void { if (this.next) this.host.world.industry = this.next; }
}
export function industryResources(command: IndustryCommand): string[] {
  if (command.type === 'industry.demand') return [`industry:demand:${command.buyerId}:${command.goodId}`];
  return [`industry:facility:${command.facilityId}`, ...(command.type === 'industry.hire' ? [`citizen:${command.actorId}:*`] : [])];
}
