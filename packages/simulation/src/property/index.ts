import { isInTransit, isUrbanResident, type LifeResult, type WorldCommand } from '@blackwater/core';
import type { PropertyCommand, PropertyProject } from '../../../core/src/property';
import { housingPressure } from '../../../core/src/property';
import type { EngineContext } from '../context';

export interface PropertyServices {
  procure?: (buildingId: string, goodId: string, target: number) => LifeResult;
  expand?: (facilityId: string, projectId: string, equipmentDelta: number) => LifeResult;
  /** Existing employment settlement handles any accrued wages before contract release. */
  release?: (actorId: string) => LifeResult;
}
const terminal = (p: PropertyProject) => ['completed', 'failed', 'cancelled'].includes(p.status);
/** Read shared opportunities, then propose rent, staffing and construction through the resolver. */
export class PropertyEngine {
  private off: (() => void)[] = [];
  private installed = false;
  constructor(private readonly ctx: EngineContext, private readonly services: PropertyServices = {}) {}
  install(): void {
    if (this.installed || !this.ctx.world.property) return;
    this.installed = true;
    const { scheduler, world, bus } = this.ctx;
    scheduler.register('property.review', () => {
      const result = this.command({ type: 'property.review' }); if (!result.ok) throw new Error(result.reason);
      this.autonomousConstruction(); this.staffBuilder(); this.refreshLeases(); this.sync();
      return { nextAt: world.property!.nextReviewAt };
    });
    scheduler.register('property.rent', task => {
      if (typeof task.payload !== 'string') throw new Error('Invalid rent task');
      const l = world.property!.leases[task.payload];
      if (!l || l.status !== 'active' || l.externalExpenseId) return;
      if (l.nextDueAt > world.time) return { nextAt: l.nextDueAt };
      const result = this.command({ type: 'property.collect', leaseId: l.id }); if (!result.ok) throw new Error(result.reason);
      const next = world.property!.leases[l.id]!;
      return next.status === 'active' ? { nextAt: next.nextDueAt } : undefined;
    });
    scheduler.register('property.project', task => {
      if (typeof task.payload !== 'string') throw new Error('Invalid construction task');
      const p = world.property!.projects[task.payload]; if (!p || terminal(p)) return;
      this.procure(p);
      const result = this.command({ type: 'property.tick', projectId: p.id }); if (!result.ok) throw new Error(result.reason);
      this.expandCompleted();
      const next = world.property!.projects[p.id]!;
      return terminal(next) ? undefined : { nextAt: Math.max(world.time + 1, next.nextUpdateAt) };
    });
    this.off.push(bus.on('world.changed', event => {
      if (event.source === 'property') return;
      if (event.commands.some(c => ['demography.arrive', 'demography.depart', 'citizen.die'].includes(c))) this.refreshLeases(event.actorIds);
      // Settle a previous valid labor rate before preparing a new one after relevant changes.
      const active = Object.values(world.property!.projects).filter(p => !terminal(p));
      if (!active.length) return;
      const workers = new Set(world.buildings[world.property!.builderId]!.employees);
      if ((event.actorIds ?? []).some(id => workers.has(id)) || event.commands.some(c => ['goods.adjust', 'mobility.arrive', 'region.update', 'job.assign', 'citizen.die'].includes(c))) {
        for (const p of active) this.command({ type: 'property.tick', projectId: p.id });
        this.sync();
      }
    }));
    // Rebind handlers without rewriting a valid saved queue. Older saves may
    // contain terminal tasks whose handlers safely finish without consequences.
    this.sync(true);
  }
  dispose(): void { for (const off of this.off.splice(0)) off(); this.installed = false; }
  command(command: PropertyCommand): LifeResult {
    const result = this.commit([command]); if (result.ok && ['property.start', 'property.move', 'property.lease', 'property.end-lease'].includes(command.type)) this.sync();
    return result;
  }
  private commit(commands: WorldCommand[]): LifeResult {
    const { world, resolver } = this.ctx;
    const result = resolver.resolve([{ id: `property:${world.time}:${world.revision}`, source: 'property', priority: 32, commands }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }
  private refreshLeases(actorIds?: string[]): void {
    const { world } = this.ctx, state = world.property!;
    const selected = actorIds ? new Set(actorIds) : undefined;
    for (const l of Object.values(state.leases)) if (l.status === 'active' && !l.externalExpenseId && (!selected || selected.has(l.actorId))) {
      const c = world.citizens[l.actorId];
      if (!c?.alive || !isUrbanResident(world, l.actorId) || c.homeId !== l.buildingId || !world.buildings[l.buildingId]!.residents.includes(l.actorId))
        this.command({ type: 'property.end-lease', leaseId: l.id });
    }
    const active = new Set(Object.values(world.property!.leases).filter(l => l.status === 'active').map(l => l.actorId));
    for (const home of Object.values(world.buildings)) if (home.kind === 'home' && state.records[home.id]) for (const id of home.residents)
      if ((!selected || selected.has(id)) && !active.has(id) && world.citizens[id]?.alive && isUrbanResident(world, id)) this.command({ type: 'property.lease', actorId: id, buildingId: home.id });
  }
  private staffBuilder(): void {
    const { world } = this.ctx, state = world.property!, builder = world.buildings[state.builderId]!;
    if (!Object.values(state.projects).some(p => !terminal(p))) {
      for (const id of [...builder.employees]) if (!world.life!.activeActions[id] && !isInTransit(world, id)) this.services.release?.(id);
      return;
    }
    const count = Math.min(builder.jobs - builder.employees.length, 2 - builder.employees.length);
    if (count <= 0 || world.accounts[builder.accountId]!.balanceCents < 2 * 480 * 25) return;
    const candidates = Object.values(world.citizens).filter(c => c.alive && isUrbanResident(world, c.id) && !world.life!.jobs[c.id] && !world.life!.activeActions[c.id])
      .sort((a, b) => Number(b.position.regionId === builder.position.regionId) - Number(a.position.regionId === builder.position.regionId) || (a.id < b.id ? -1 : 1));
    for (const actor of candidates.slice(0, count)) this.commit([
      { type: 'job.assign', actorId: actor.id, contract: { actorId: actor.id, workplaceId: builder.id,
        wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0, roleId: 'entry-service' } },
      { type: 'citizen.update', citizenId: actor.id, patch: { nextDecisionAt: world.time,
        goals: [...actor.goals.filter(g => g.kind !== 'work'), { id: `construction-work:${actor.id}`, kind: 'work', targetId: builder.id, priority: 60 }] } },
    ]);
  }
  private autonomousConstruction(): void {
    const { world } = this.ctx, state = world.property!;
    if (!state.settings.enableAutonomousConstruction || Object.values(state.projects).some(p => !terminal(p))) return;
    const plots = Object.values(state.plots).filter(p => !p.projectId && !p.buildingId)
      .sort((a, b) => housingPressure(world, b.position.regionId) - housingPressure(world, a.position.regionId) || (a.id < b.id ? -1 : 1));
    const plot = plots.find(p => {
      if (housingPressure(world, p.position.regionId) < .9) return false;
      const homes = Object.values(state.records).filter(r => world.buildings[r.buildingId]!.kind === 'home' && world.buildings[r.buildingId]!.position.regionId === p.position.regionId);
      // A bounded payback estimate uses current offers; an empty region with no
      // offers is not a scripted incentive to create a house.
      const annualRent = homes.reduce((sum, r) => sum + r.rentCents, 0) / Math.max(1, homes.length) * 4 * 365;
      return annualRent >= state.settings.projectBudgetCents + p.priceCents;
    });
    if (plot) {
      const investors = Object.values(world.citizens)
        .filter(c => c.alive && isUrbanResident(world, c.id) && !isInTransit(world, c.id)
          && !world.life?.activeActions[c.id] && !c.actionQueue?.intents.some(intent => intent.state === 'active')
          && world.accounts[c.accountId]!.balanceCents >= state.settings.projectBudgetCents + plot.priceCents)
        .sort((a, b) => world.accounts[b.accountId]!.balanceCents - world.accounts[a.accountId]!.balanceCents || (a.id < b.id ? -1 : 1));
      // Explicit municipal housing investor uses the same finite treasury and project rules.
      this.command({ type: 'property.start', kind: 'housing', investorId: investors[0]?.id ?? 'world', plotId: plot.id }); return;
    }
    const facility = Object.values(world.industry?.facilities ?? {}).find(f => {
      if (f.status !== 'operating' || f.observedDemand <= 0) return false;
      const outputId = world.industry!.recipes[f.recipeId]!.outputGoodId;
      return (world.life!.inventories[f.buildingId]?.[outputId] ?? 0) >= f.storageCapacity || f.bottleneck === 'storage'
        || f.history.some(h => h.at >= world.time - state.settings.reviewMinutes && h.bottleneck === 'storage' && h.demand > 0);
    });
    if (facility) this.command({ type: 'property.start', kind: 'productive', investorId: 'world', targetBuildingId: facility.buildingId });
  }
  private procure(p: PropertyProject): void {
    if (p.reservedMaterial >= p.materialRequired || !this.services.procure) return;
    const { world } = this.ctx, builder = world.buildings[p.builderId]!;
    // Materials are paid by the contractor's actual operating account and arrive through real freight.
    // The investor pays labor/service installments; no inventory is manufactured by the project itself.
    if (world.accounts[builder.accountId]!.balanceCents > 0) this.services.procure(builder.id, 'building-material', p.materialRequired - p.reservedMaterial);
  }
  private expandCompleted(): void {
    const { world } = this.ctx;
    if (!this.services.expand || !world.industry) return;
    for (const p of Object.values(world.property!.projects)) if (p.kind === 'productive' && p.status === 'completed') {
      const facility = Object.values(world.industry.facilities).find(f => f.buildingId === p.targetBuildingId);
      if (facility && !facility.completedExpansions[p.id]) this.services.expand(facility.id, p.id, p.expansionUnits);
    }
  }
  private sync(preserveExisting = false): void {
    const { world, scheduler } = this.ctx, state = world.property; if (!state || !this.installed) return;
    if (!scheduler.hasTask('property:review')) scheduler.schedule({ id: 'property:review', kind: 'property.review', dueAt: Math.max(world.time + 1, state.nextReviewAt),
      priority: 35, maxInterval: state.settings.reviewMinutes });
    for (const l of Object.values(state.leases)) {
      const id = `property:rent:${l.id}`;
      if (l.status !== 'active' || l.externalExpenseId) { if (!preserveExisting) scheduler.cancel(id); continue; }
      if (!scheduler.hasTask(id)) scheduler.schedule({ id, kind: 'property.rent', dueAt: Math.max(world.time, l.nextDueAt), payload: l.id,
        priority: 21, maxInterval: l.periodMinutes });
    }
    for (const p of Object.values(state.projects)) {
      const id = `property:project:${p.id}`; if (terminal(p)) { if (!preserveExisting) scheduler.cancel(id); continue; }
      if (!scheduler.hasTask(id)) scheduler.schedule({ id, kind: 'property.project', dueAt: Math.max(world.time + 1, p.nextUpdateAt), payload: p.id,
        priority: 24, maxInterval: state.settings.constructionTickMinutes });
    }
  }
}
