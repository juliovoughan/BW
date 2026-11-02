import { DEFAULT_IMMIGRATION_SETTINGS, fundedImmigrationVacancies, availableHousingCapacity, initializeDemography, isUrbanResident, type ImmigrationSettings, type DemographyCommand, type LifeResult, type MigrationAssessment } from '@blackwater/core';
import { generateImmigrant } from './admission';
import type { EngineContext } from '../context';
export { initializeDemography };

/** Shared daily context and persistent travel, without a separate clock or per-emigrant brain. */
export class DemographyEngine {
  private installed = false;
  private readonly subscriptions: (() => void)[] = [];
  constructor(private readonly ctx: EngineContext) {}
  install(): void {
    const { world, scheduler, bus } = this.ctx;
    if (this.installed || !world.demography) return; this.installed = true;
    scheduler.register('demography.review', () => this.review());
    scheduler.register('demography.arrival', task => { if (typeof task.payload !== 'string') throw new Error('Invalid migration task'); const result = this.commit([{ type: 'demography.arrive', tripId: task.payload }]); if (!result.ok) throw new Error(result.reason); });
    if (!scheduler.hasTask('demography:review')) scheduler.schedule({ id: 'demography:review', kind: 'demography.review', dueAt: Math.max(world.time, world.demography.nextDecisionAt), priority: 18, maxInterval: world.demography.settings.reviewIntervalMinutes });
    this.subscriptions.push(bus.on('world.changed', e => {
      if (!e.commands.some(c => c.startsWith('demography.'))) return;
      this.scheduleTrips();
      if (e.commands.includes('demography.depart')) {
        const leaving = new Set((e.actorIds ?? []).filter(id => !isUrbanResident(world, id)));
        for (const task of scheduler.pending) if (task.kind === 'objects.complete' && task.payload && typeof task.payload === 'object' && !Array.isArray(task.payload) && typeof task.payload.actorId === 'string' && leaving.has(task.payload.actorId)) scheduler.cancel(task.id);
      }
      if (e.commands.includes('demography.arrive')) {
        const returned = new Set((e.actorIds ?? []).filter(id => world.citizens[id]?.alive && isUrbanResident(world, id)));
        // Obligations remain canonical while away. Resume their original scheduler kind, without erasing arrears.
        for (const expense of Object.values(world.life?.expenses ?? {})) if (returned.has(expense.actorId) && !scheduler.hasTask(`expense:${expense.id}`)) scheduler.schedule({
          id: `expense:${expense.id}`, kind: 'economy.expense', dueAt: Math.max(world.time, expense.nextDueAt), priority: 20, payload: expense.id, maxInterval: expense.periodMinutes,
        });
      }
    }));
    this.subscriptions.push(bus.on('citizen.died', event => {
      const admission = world.demography?.admissions?.[event.citizenId];
      if (admission && admission.arrivedAt === undefined && admission.cancelledAt === undefined) {
        const tripId = world.demography!.residency[event.citizenId]?.currentTripId;
        const result = this.commit([{ type: 'demography.cancel-admission', actorId: event.citizenId }]);
        if (!result.ok) throw new Error(result.reason);
        if (tripId) scheduler.cancel(`demography:arrival:${tripId}`);
      }
    }));
    this.scheduleTrips();
  }
  dispose(): void { for (const off of this.subscriptions.splice(0)) off(); this.installed = false; }
  inspect() { return this.ctx.world.demography ? structuredClone(this.ctx.world.demography) : undefined; }
  depart(actorIds: string[], consentIds: string[] = actorIds, cause = 'Voluntary move', destination = this.ctx.world.demography!.settings.outsideDestination): LifeResult { return this.commit([{ type: 'demography.depart', actorIds, consentIds, cause, destination }]); }
  configureImmigration(settings: ImmigrationSettings): LifeResult { return this.commit([{type:'demography.configure-immigration',settings}]); }
  admit(homeId: string, workplaceId: string, capitalCents = this.ctx.world.demography?.settings.immigration?.capitalCents ?? DEFAULT_IMMIGRATION_SETTINGS.capitalCents): LifeResult {
    try { const { citizen, sequence } = generateImmigrant(this.ctx.world, homeId, workplaceId); return this.commit([{ type: 'demography.admit', actorId: citizen.id, citizen, sequence, homeId, workplaceId, capitalCents }]); }
    catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
  }
  return(actorIds: string[], homeId: string, consentIds: string[] = actorIds): LifeResult { return this.commit([{ type: 'demography.return', actorIds, consentIds, homeId, cause: 'Returning to available urban housing and opportunities' }]); }
  private scheduleTrips(): void {
    const { world, scheduler } = this.ctx;
    for (const trip of Object.values(world.demography!.trips)) if (trip.status === 'travelling' && !scheduler.hasTask(`demography:arrival:${trip.id}`)) scheduler.schedule({ id: `demography:arrival:${trip.id}`, kind: 'demography.arrival', dueAt: Math.max(world.time, trip.arrivesAt), priority: 40, payload: trip.id, maxInterval: 1000000 });
  }
  private review(): { nextAt: number } {
    const { world } = this.ctx, state = world.demography!, settings = state.settings, now = world.time;
    const local = new Map<string, { people: number; bread: number; vacancies: number }>();
    for (const id of Object.keys(world.regions)) local.set(id, { people: this.ctx.urban?.region(id).residents ?? 0, bread: 0, vacancies: 0 });
    if (!this.ctx.urban) for (const c of Object.values(world.citizens)) if (c.alive && isUrbanResident(world, c.id)) local.get(c.position.regionId)!.people++;
    for (const b of Object.values(world.buildings)) { const context = local.get(b.position.regionId)!; context.vacancies += b.kind === 'home' ? 0 : Math.max(0, b.jobs - b.employees.length); if (world.life!.markets[b.id] && world.economics?.businesses[b.id]?.status !== 'closed') context.bread += world.life!.inventories[b.id]?.bread ?? 0; }
    const assessments: MigrationAssessment[] = [];
    for (const c of Object.values(world.citizens)) {
      if (!c.alive || !isUrbanResident(world, c.id) || state.residency[c.id]?.lastAssessmentDay === Math.floor(now / 1440)) continue;
      const job = world.life!.jobs[c.id], context = local.get(c.position.regionId)!, contacts = world.society?.actors[c.id]?.contacts;
      const tie = contacts ? Math.min(20, Object.values(contacts).reduce((n, r) => n + Math.max(0, r.emotionalCloseness - 30) / 30, 0)) : 0;
      const arrears = job ? world.economics?.businesses[job.workplaceId]?.wageArrears[c.id] ?? 0 : 0;
      const localPrices=Object.values(world.life!.markets).filter(m=>world.buildings[m.buildingId]!.position.regionId===c.position.regionId&&world.economics?.businesses[m.buildingId]?.status!=='closed').map(m=>m.prices.bread??Infinity);
      const affordable = world.accounts[c.accountId]!.balanceCents >= Math.min(...localPrices);
      const foodAccessible = (world.life!.inventories[c.id]?.bread??0)>0 || context.bread >= context.people/4 && affordable;
      const hungerPressure = foodAccessible ? Math.max(0,c.needs.hunger-85)*.1 : Math.max(0,c.needs.hunger-50)*.7;
      const pressure = Math.max(0, Math.min(100, hungerPressure + (job ? -8 : 25) + (!foodAccessible ? 20 : 0) + (100 - c.health) * .2 + (100 - c.needs.safety) * .15 + (arrears > 0 ? 18 : 0) + 8 - tie));
      assessments.push({ actorId: c.id, pressure, blockedForFunds: pressure >= settings.departurePressure && world.accounts[c.accountId]!.balanceCents < settings.movingCostCents });
    }
    const nextAt = now + settings.reviewIntervalMinutes, assessment = this.commit([{ type: 'demography.assess', assessments, nextAt }]); if (!assessment.ok) throw new Error(assessment.reason);
    if (now - state.initializedAt >= settings.graceMinutes) {
      const eligible = new Set(assessments.filter(a => !a.blockedForFunds && a.pressure >= settings.departurePressure && world.demography!.residency[a.actorId]!.hardshipDays >= settings.minimumHardshipDays).map(a => a.actorId));
      let count = 0;
      for (const home of Object.values(world.buildings).filter(b => b.kind === 'home').sort((a,b) => a.id < b.id ? -1 : 1)) {
        const party = home.residents.filter(id => eligible.has(id)).slice(0, Math.min(16, settings.maxDeparturesPerReview - count)); if (!party.length) continue;
        const result = this.depart(party, party, 'Persistent hardship and affordable outside relocation'); if (result.ok) count += party.length;
        if (count >= settings.maxDeparturesPerReview) break;
      }
    }
    // Returning former residents are the first safe immigration slice; new identities are not fabricated.
    for (const record of Object.values(world.demography!.residency)) {
      const c = world.citizens[record.actorId]; if (!c?.alive || record.status !== 'outside' || now - (record.outsideSince ?? now) < settings.minimumOutsideMinutes || world.accounts[c.accountId]!.balanceCents < settings.movingCostCents) continue;
      const home = Object.values(world.buildings).filter(b => availableHousingCapacity(world, b.id) > 0).sort((a,b) => a.id < b.id ? -1 : 1).find(b => { const r = local.get(b.position.regionId)!; const attraction = (r.vacancies > 0 ? 50 : 0) + Math.min(50, r.bread / Math.max(1, r.people) * 25); return attraction >= settings.returnAttraction; });
      if (home) this.return([c.id], home.id, [c.id]);
    }
    const immigration = settings.immigration;
    if (immigration?.enabled && now - state.initializedAt >= settings.graceMinutes) {
      let count = 0;
      for (const home of Object.values(world.buildings).filter(b => availableHousingCapacity(world, b.id) > 0).sort((a,b) => a.id < b.id ? -1 : 1)) {
        if (count >= immigration.maxPerReview) break;
        const context = local.get(home.position.regionId)!;
        const region = world.regions[home.position.regionId]!;
        const attraction = (context.vacancies > 0 ? 40 : 0) + Math.min(40, context.bread / Math.max(1, context.people) * 25) + Math.max(0, 20 * (1 - Math.max(region.flood, region.fire)));
        if (attraction < immigration.attraction || context.bread < Math.max(1,context.people / 4)) continue;
        // Admit for genuine shortage, rather than importing adults while local applicants are idle.
        const localApplicants = Object.values(world.citizens).some(c => c.alive && isUrbanResident(world,c.id) && c.position.regionId === home.position.regionId && !world.life!.jobs[c.id] && c.age < 68);
        if (localApplicants) continue;
        const employer = Object.values(world.buildings).filter(b => b.position.regionId === home.position.regionId && fundedImmigrationVacancies(world,b.id) > 0).sort((a,b) => a.id < b.id ? -1 : 1)[0];
        if (employer && this.admit(home.id,employer.id,immigration.capitalCents).ok) count++;
      }
    }
    return { nextAt };
  }
  private commit(commands: DemographyCommand[]): LifeResult {
    const { world, resolver } = this.ctx, result = resolver.resolve([{ id: `demography:${world.time}:${world.revision}`, source: 'demography', priority: 50, commands }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }
}
