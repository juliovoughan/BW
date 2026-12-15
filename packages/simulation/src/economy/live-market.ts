import { isUrbanResident, type BusinessState, type EconomicCommand, type LifeResult } from '@blackwater/core';
import type { EngineContext } from '../context';

/** The only actor facts whose change makes a business tick again. */
interface ProductionInputs {
  alive: boolean; resident: boolean; workplaceId: string | undefined;
  activity: string; startedAt: number; until: number; regionId: string;
}
const legacySignature = (i: ProductionInputs): string =>
  `${i.alive}:${i.resident}:${i.workplaceId}:${i.activity}:${i.startedAt}:${i.until}:${i.regionId}`;

/** Operational layer of the existing EconomyEngine. Every mutation is a normal resolver proposal. */
export class ProductionMarketEngine {
  private readonly subscriptions: (() => void)[] = [];
  private readonly workerBusiness = new Map<string, string>();
  // Derived, never saved. A record is kept until one of its inputs differs.
  // `null` is an observed id without a citizen (the player, an account owner);
  // a missing entry is an id that was never observed.
  private readonly inputs = new Map<string, ProductionInputs | null>();
  constructor(private readonly ctx: EngineContext) {}
  install(): void {
    const { world, scheduler, bus } = this.ctx;
    scheduler.register('economy.market', task => {
      if (typeof task.payload !== 'string' || !world.economics!.businesses[task.payload]) throw new Error('Invalid live-market task');
      this.must([{ type: 'economic.tick', businessId: task.payload }]);
      return { nextAt: Math.max(world.time + 1, world.economics!.businesses[task.payload]!.rateValidUntil) };
    });
    scheduler.register('economic.business', task => { if (typeof task.payload !== 'string') throw new Error('Invalid business review'); return this.review(task.payload); });
    scheduler.register('economic.project', task => { if (typeof task.payload !== 'string') throw new Error('Invalid project task'); const b = world.economics!.businesses[task.payload]; if (b?.project?.status === 'building') this.must([{ type: 'economic.complete', businessId: b.id, projectId: b.project.id }]); });
    scheduler.register('economic.entry', () => {
      const opportunity = Object.values(world.economics!.businesses).find(b => b.status === 'operating' && b.unmetDemand > 10);
      if (opportunity && world.economics!.settings.enableEntry) {
        const region = world.buildings[opportunity.id]!.position.regionId;
        const premises = Object.values(world.buildings).find(b => b.kind === 'workplace' && !b.ownerId && !b.employees.length && b.position.regionId === region && !world.economics!.businesses[b.id] && world.accounts[b.accountId]?.balanceCents === 0 && Object.values(world.life!.inventories[b.id] ?? {}).every(n => n === 0));
        const investors = Object.values(world.citizens).filter(c => c.alive && isUrbanResident(world, c.id) && !world.life!.jobs[c.id] && c.position.regionId === region).sort((a,b) => world.accounts[b.accountId]!.balanceCents - world.accounts[a.accountId]!.balanceCents || (a.id < b.id ? -1 : 1));
        if (premises) for (const investor of investors) if (this.command({ type: 'economic.open', premisesId: premises.id, investorId: investor.id }).ok) break;
      }
      const nextAt = world.time + 1440; this.must([{ type: 'economic.entry-check', nextAt }]); this.sync(); return { nextAt };
    });
    this.sync();
    for (const [id, job] of Object.entries(world.life!.jobs)) { this.workerBusiness.set(id, job.workplaceId); this.refresh(id); }
    this.subscriptions.push(bus.on('world.changed', event => {
      if (event.source === 'economy-live') {
        // Structural decisions have already settled/reprepared their production explicitly.
        // Keep the derived cache canonical now, rather than creating extra ticks after a save/load.
        for (const id of event.actorIds ?? []) {
          this.refresh(id);
          const workplace = world.life!.jobs[id]?.workplaceId;
          if (workplace) this.workerBusiness.set(id,workplace); else this.workerBusiness.delete(id);
        }
        return;
      }
      const affected = new Set<string>();
      for (const id of event.actorIds ?? []) {
        if (!this.refresh(id)) continue;
        const old = this.workerBusiness.get(id), current = world.life!.jobs[id]?.workplaceId;
        if (old && world.economics!.businesses[old]) affected.add(old); if (current && world.economics!.businesses[current]) affected.add(current);
        if (current) this.workerBusiness.set(id, current); else this.workerBusiness.delete(id);
      }
      if (event.commands.includes('transport.arrive') || event.commands.includes('goods.adjust')) for (const id of Object.keys(world.economics!.businesses)) affected.add(id);
      if (event.source === 'food-expiry') for (const id of event.inventoryOwners ?? []) if (world.economics!.businesses[id]) affected.add(id);
      for (const id of affected) this.must([{ type: 'economic.tick', businessId: id }]);
    }));
  }
  dispose(): void { for (const off of this.subscriptions.splice(0)) off(); }
  command(command: EconomicCommand): LifeResult {
    const { world, resolver } = this.ctx, result = resolver.resolve([{ id: `economy-live:${world.time}:${world.revision}`, source: 'economy-live', priority: 27, commands: [command] }]);
    if (!result.rejected.length && ['economic.invest','economic.open'].includes(command.type)) this.sync();
    if (!result.rejected.length && ['economic.hire','economic.dismiss','economic.close'].includes(command.type) && 'businessId' in command) this.must([{type:'economic.tick',businessId:command.businessId}]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }
  private must(commands: EconomicCommand[]): void { for (const command of commands) { const result = this.command(command); if (!result.ok) throw new Error(`Live economy rejected: ${result.reason}`); } }
  /** Compare the live inputs by value; rebuild the retained record only when one differs. */
  private refresh(id: string): boolean {
    const { world } = this.ctx, c = world.citizens[id], previous = this.inputs.get(id);
    if (!c) {
      if (previous === null) return false;
      this.inputs.set(id, null); return true;
    }
    const alive = c.alive, resident = isUrbanResident(world, id), workplaceId = world.life!.jobs[id]?.workplaceId;
    const { kind: activity, startedAt, until } = c.activity, regionId = c.position.regionId;
    if (previous && previous.alive === alive && previous.resident === resident && previous.workplaceId === workplaceId
      && previous.activity === activity && previous.startedAt === startedAt && previous.until === until && previous.regionId === regionId) return false;
    const next = { alive, resident, workplaceId, activity, startedAt, until, regionId };
    this.inputs.set(id, next);
    if (!previous || legacySignature(previous) !== legacySignature(next)) return true;
    // Keep the legacy no-tick decision for equal text, but not a stale workplace.
    // Reload rebuilds this derived index from jobs, so live state must do the same.
    if (previous.workplaceId !== workplaceId) {
      if (workplaceId) this.workerBusiness.set(id, workplaceId);
      else this.workerBusiness.delete(id);
    }
    return false;
  }
  private sync(): void {
    const { world, scheduler } = this.ctx;
    for (const b of Object.values(world.economics!.businesses)) {
      const marketId = `market:${b.id}`, businessId = `economic:business:${b.id}`;
      if (!scheduler.hasTask(marketId)) scheduler.schedule({ id: marketId, kind: 'economy.market', dueAt: world.time + 1, priority: 25, payload: b.id, maxInterval: world.economics!.settings.marketIntervalMinutes });
      if (!scheduler.hasTask(businessId)) scheduler.schedule({ id: businessId, kind: 'economic.business', dueAt: Math.max(world.time + 1, b.nextDecisionAt), priority: 23, payload: b.id, maxInterval: world.economics!.settings.businessIntervalMinutes });
      if (b.project?.status === 'building' && !scheduler.hasTask(`economic:project:${b.project.id}`)) scheduler.schedule({ id: `economic:project:${b.project.id}`, kind: 'economic.project', dueAt: Math.max(world.time, b.project.readyAt), priority: 28, payload: b.id, maxInterval: 1000000 });
    }
    if (!scheduler.hasTask('economic:entry')) scheduler.schedule({ id: 'economic:entry', kind: 'economic.entry', dueAt: Math.max(world.time + 1, world.economics!.nextEntryAt), priority: 17, maxInterval: 1440 });
  }
  private review(id: string): { nextAt: number } {
    const { world } = this.ctx; this.must([{ type: 'economic.review', businessId: id }]);
    const b: BusinessState = world.economics!.businesses[id]!, s = world.economics!.settings;
    if (b.status === 'insolvent' && b.poorDays >= s.insolvencyGraceDays) this.must([{ type: 'economic.close', businessId: id, reason: 'Persistent unpaid operating or wage obligations' }]);
    else if (b.status === 'operating') {
      const company = world.buildings[id]!, needed = Math.max(1,Math.ceil(Math.min(b.effectiveDemand,b.ovens * s.machineBatchesPerHour * 8 * 2) * s.workerMinutesPerBatch / (480 * 2)));
      const excess = Math.max(0,company.employees.length-needed);
      // Reduce inherited overstaffing gradually; savings do not invent revenue or waive wage debts.
      for (const actorId of [...company.employees].reverse().slice(0,Math.min(excess,Math.ceil(company.employees.length/2)))) this.command({type:'economic.dismiss',businessId:id,actorId});
      if (b.effectiveDemand > b.potentialFoodPerDay * 1.08 && b.ovens < s.maxOvens && b.project?.status !== 'building') this.command({ type: 'economic.invest', businessId: id, ovens: 1 });
      if (b.effectiveDemand > b.potentialFoodPerDay || !world.buildings[id]!.employees.length) {
        const applicant = Object.values(world.citizens).find(c => c.alive && isUrbanResident(world, c.id) && !world.life!.jobs[c.id] && c.position.regionId === world.buildings[id]!.position.regionId);
        if (applicant) this.command({ type: 'economic.hire', businessId: id, actorId: applicant.id });
      }
    }
    this.sync(); return { nextAt: b.nextDecisionAt };
  }
}
