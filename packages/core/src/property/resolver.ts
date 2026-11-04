import type { Account, Building, Citizen, Player, WorldCommand, WorldState } from '../model';
import { invariant } from '../validation';
import { isUrbanResident } from '../demography/selectors';
import { isInTransit } from '../mobility/routes';
import type { PropertyCommand, PropertyLease, PropertyProject, PropertyState } from './model';
import { constructionWorkers, housingPressure } from './selectors';
import { validatePropertyState } from './validation';

interface Host {
  world: WorldState; actor(id: string, requireAlive?: boolean): Citizen | Player;
  citizen(id: string, requireAlive?: boolean): Citizen; building(id: string): Building;
  account(id: string): Account; apply(command: WorldCommand): void;
  stageBuilding(building: Building, account: Account): void;
  housingReservations?(id: string): readonly string[];
}
const terminal = (p: PropertyProject) => ['completed', 'cancelled', 'failed'].includes(p.status);
/** All property, rent, construction and relocation changes share the existing atomic resolver. */
export class PropertyDraft {
  private next?: PropertyState;
  private readonly newBuildings = new Set<string>();
  private readonly profileHomes = new Map<string, string>();
  private readonly touchedHomes = new Set<string>();
  private readonly copiedCollections = new Set<'records' | 'leases' | 'plots' | 'projects'>();
  constructor(private readonly host: Host) {}
  profileHome(actorId: string): string | undefined { return this.profileHomes.get(actorId); }
  private reservations(buildingId: string): readonly string[] { return this.host.housingReservations?.(buildingId) ?? this.host.world.demography?.housingReservations[buildingId] ?? []; }
  private edit(): PropertyState {
    const state = this.host.world.property; invariant(state, 'Property not initialized');
    return this.next ??= { ...state, stats: { ...state.stats } };
  }
  /** Copy the transaction's dictionary only when a command actually writes it.
   * Full validation still runs before commit; a rejected proposal cannot mutate
   * either the prior dictionary or any untouched canonical record.
   */
  private editCollection<K extends 'records' | 'leases' | 'plots' | 'projects'>(key: K): PropertyState[K] {
    const state = this.edit();
    if (!this.copiedCollections.has(key)) {
      state[key] = { ...state[key] };
      this.copiedCollections.add(key);
    }
    return state[key];
  }
  private transfer(from: string, to: string, amountCents: number, reason: string): void {
    if (amountCents > 0 && from !== to) this.host.apply({ type: 'money.transfer', from, to, amountCents, reason });
  }
  private endLease(l: PropertyLease): void {
    this.editCollection('leases')[l.id] = { ...l, status: 'ended', endedAt: this.host.world.time };
  }
  private lease(state: PropertyState, actorId: string, buildingId: string): void {
    const world = this.host.world, actor = this.host.actor(actorId), home = this.host.building(buildingId), r = state.records[buildingId];
    invariant(r && home.kind === 'home' && actor.age >= 18 && (actorId === world.player.id || isUrbanResident(world, actorId)), 'Invalid resident lease');
    const active = Object.values(state.leases).find(l => l.actorId === actorId && l.status === 'active');
    invariant(!active, 'Resident already has an active lease');
    const occupies = actorId === world.player.id ? world.life?.profiles[actorId]?.homeId === buildingId : home.residents.includes(actorId);
    invariant(occupies, 'Lease requires actual occupancy');
    const sequence = state.nextProjectSequence++, id = `lease:${buildingId}:${actorId}:${sequence}`;
    this.editCollection('leases')[id] = { id, buildingId, actorId, startedAt: world.time, nextDueAt: world.time + state.settings.rentPeriodMinutes,
      rentCents: r.rentCents, periodMinutes: state.settings.rentPeriodMinutes, arrearsCents: 0, totalPaidCents: 0, status: 'active' };
  }
  private prepareRate(p: PropertyProject): void {
    const world = this.host.world, state = this.next!;
    const site = p.plotId ? state.plots[p.plotId]!.position : world.buildings[p.targetBuildingId!]!.position;
    const region = world.regions[site.regionId]!;
    p.laborRate = 0; p.workerIds = []; p.rateValidUntil = world.time + state.settings.constructionTickMinutes;
    if (terminal(p)) return;
    const workers = constructionWorkers(world, p.builderId), equipment = world.life!.inventories[p.builderId]?.['construction-equipment'] ?? 0;
    p.rateValidUntil = workers.validUntil;
    const blocked = p.reservedMaterial < p.materialRequired ? 'materials' : equipment < 1 ? 'equipment' :
      region.flood >= .5 || region.fire >= .2 || region.weather.condition === 'storm' ? 'weather' : !workers.ids.length ? 'workers' : undefined;
    if (blocked) {
      p.status = blocked === 'materials' ? 'waiting-materials' : 'blocked';
      if (p.blockedReason !== blocked) p.blockedSince = world.time;
      p.blockedReason = blocked;
    } else {
      p.status = 'building'; delete p.blockedReason; delete p.blockedSince;
      p.workerIds = workers.ids; p.laborRate = Math.min(workers.ids.length, equipment * 3);
    }
    p.nextUpdateAt = Math.max(world.time + 1, p.rateValidUntil);
  }
  /** Resolve only affordable, elapsed labor. A changed funding balance never
   * creates money or a work credit that could be collected a second time.
   */
  private settleProgress(state: PropertyState, p: PropertyProject): void {
    const now = this.host.world.time, rate = state.settings.constructionRateCents;
    const elapsed = Math.max(0, Math.min(now, p.rateValidUntil) - p.lastUpdateAt);
    const possible = Math.min(p.laborRequired - p.laborDone, elapsed * p.laborRate);
    const funded = Math.max(0, Math.min(possible, Math.floor((p.budgetCents - p.paidCents) / rate),
      Math.floor(this.host.account(p.investorAccountId).balanceCents / rate)));
    if (funded > 0) {
      const amount = funded * rate;
      this.transfer(p.investorAccountId, this.host.building(p.builderId).accountId, amount, `Construction labor and contractor services ${p.id}`);
      p.laborDone += funded; p.paidCents += amount;
      state.stats.laborMinutes += funded; state.stats.constructionPaidCents += amount;
    }
    if (funded < possible) {
      p.status = 'blocked'; p.blockedReason = 'funding'; p.blockedSince ??= now; p.laborRate = 0;
    }
    p.lastUpdateAt = now;
  }
  private finish(state: PropertyState, p: PropertyProject): void {
    const world = this.host.world;
    p.materialConsumed = p.reservedMaterial; p.reservedMaterial = 0; state.stats.materialsConsumed += p.materialConsumed;
    p.status = 'completed'; p.completedAt = world.time; p.laborRate = 0; p.workerIds = [];
    if (p.kind === 'housing') {
      const plot = { ...state.plots[p.plotId!]! }, id = `constructed-home:${p.id}`, accountId = `property:${id}`;
      const b: Building = { id, name: 'Nova residência Blackwater', kind: 'home', position: { ...plot.position },
        capacity: 4, residents: [], employees: [], jobs: 0, ownerId: p.investorId, width: 42, height: 34, accountId };
      this.host.stageBuilding(b, { id: accountId, ownerId: id, balanceCents: 0 }); this.newBuildings.add(id);
      this.editCollection('records')[id] = { buildingId: id, ownerId: p.investorId, ownerAccountId: p.investorAccountId,
        valueCents: p.budgetCents, rentCents: state.settings.baseRentCents, condition: 1, lastReviewAt: world.time, listed: true };
      p.resultBuildingId = id; plot.buildingId = id; this.editCollection('plots')[plot.id] = plot;
    } else {
      // Physical premises capacity is real; industry equipment is activated by the validated industry.expand receipt.
      const target = this.host.building(p.targetBuildingId!); target.capacity += p.expansionUnits * 4;
    }
    state.stats.projectsCompleted++;
    this.host.apply({ type: 'log.add', entry: { type: 'property.completed', message: `Obra ${p.id} concluída com materiais e trabalho reais.`, entityIds: [p.id, p.resultBuildingId ?? p.targetBuildingId!], important: true } });
  }
  apply(command: PropertyCommand): void {
    const state = this.edit(), world = this.host.world, now = world.time, s = state.settings;
    if (command.type === 'property.review') {
      invariant(state.nextReviewAt <= now, 'Property review is not due');
      for (const [id, old] of Object.entries(state.records)) {
        const pressure = world.buildings[id]!.kind === 'home' ? housingPressure(world, world.buildings[id]!.position.regionId) : .75;
        const change = pressure > .9 ? s.maxRentChange : pressure < .6 ? -s.maxRentChange : 0;
        this.editCollection('records')[id] = { ...old, valueCents: Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.round(old.valueCents * (1 + change)))), rentCents: Math.max(s.minRentCents, Math.min(s.maxRentCents, Math.round(old.rentCents * (1 + change)))), lastReviewAt: now };
      }
      // New rent prices apply to new leases, not retroactive unilateral contract changes.
      state.nextReviewAt = now + s.reviewMinutes; return;
    }
    if (command.type === 'property.lease') { this.lease(state, command.actorId, command.buildingId); return; }
    if (command.type === 'property.end-lease') {
      const old = state.leases[command.leaseId]; invariant(old?.status === 'active' && !old.externalExpenseId, 'No independently managed active lease');
      const actor = this.host.actor(old.actorId, false);
      const homeId = actor.id === world.player.id ? world.life!.profiles[actor.id]?.homeId : (actor as Citizen).homeId;
      const resident = actor.id === world.player.id || (actor as Citizen).alive && isUrbanResident(world, actor.id) && world.buildings[old.buildingId]!.residents.includes(actor.id);
      invariant(!resident || homeId !== old.buildingId, 'Occupied residence retains its lease');
      // Outstanding debt remains on the ended lease and is never forgiven by relocation.
      this.endLease(old); return;
    }
    if (command.type === 'property.collect') {
      const old = state.leases[command.leaseId]; invariant(old?.status === 'active' && !old.externalExpenseId && old.nextDueAt <= now, 'Lease cannot be collected early, twice, or by two engines');
      const actor = this.host.actor(old.actorId, false), alive = !('alive' in actor) || actor.alive;
      if (!alive || !isUrbanResident(world, actor.id)) { this.endLease(old); return; }
      const currentHome = actor.id === world.player.id ? world.life!.profiles[actor.id]?.homeId : (actor as Citizen).homeId;
      if (currentHome !== old.buildingId) { this.endLease(old); return; }
      const periods = Math.floor((now - old.nextDueAt) / old.periodMinutes) + 1, due = old.arrearsCents + periods * old.rentCents;
      invariant(Number.isSafeInteger(due), 'Rent overflow');
      const ownerAccount = state.records[old.buildingId]!.ownerAccountId;
      const paid = actor.accountId === ownerAccount ? 0 : Math.min(due, this.host.account(actor.accountId).balanceCents);
      const arrears = actor.accountId === ownerAccount ? 0 : due - paid;
      this.transfer(actor.accountId, ownerAccount, paid, `Rent ${old.id}`);
      this.editCollection('leases')[old.id] = { ...old, totalPaidCents: old.totalPaidCents + paid, arrearsCents: arrears, nextDueAt: old.nextDueAt + periods * old.periodMinutes };
      state.stats.rentPaidCents += paid; state.stats.arrearsCents += arrears - old.arrearsCents; return;
    }
    if (command.type === 'property.move') {
      const actor = this.host.actor(command.actorId), target = this.host.building(command.buildingId);
      const playerHome = this.profileHomes.get(world.player.id) ?? world.life!.profiles[world.player.id]?.homeId;
      const occupied = target.residents.length + Number(playerHome === target.id) + this.reservations(target.id).length;
      invariant(target.kind === 'home' && state.records[target.id]?.listed && occupied < target.capacity, 'Destination has no unreserved housing');
      invariant(!world.life!.activeActions[actor.id] && !isInTransit(world, actor.id) && (actor.id === world.player.id || isUrbanResident(world, actor.id)), 'Finish action/travel before relocating');
      const old = Object.values(state.leases).find(l => l.actorId === actor.id && l.status === 'active');
      invariant(!old?.externalExpenseId, 'Legacy player rent must be settled by its existing contract before relocation');
      const oldHomeId = actor.id === world.player.id ? world.life!.profiles[actor.id]?.homeId : (actor as Citizen).homeId;
      invariant(oldHomeId !== target.id, 'Already resident at destination');
      if (old) this.endLease(old);
      if (oldHomeId && actor.id !== world.player.id) { const previous = this.host.building(oldHomeId); previous.residents = previous.residents.filter(id => id !== actor.id); this.touchedHomes.add(oldHomeId); }
      if (actor.id !== world.player.id) { const c = this.host.citizen(actor.id); c.homeId = target.id; target.residents = [...target.residents, c.id]; c.nextDecisionAt = now; }
      this.touchedHomes.add(target.id);
      this.profileHomes.set(actor.id, target.id);
      // Moving changes residence, not instantaneous physical position; transport remains independent.
      this.leaseAfterMove(state, actor.id, target.id); state.stats.moves++; return;
    }
    if (command.type === 'property.sell') {
      const r = state.records[command.buildingId], buyer = command.buyerId === 'world' ? undefined : this.host.actor(command.buyerId);
      invariant(r && r.listed && command.buyerId !== r.ownerId && Number.isSafeInteger(command.priceCents) && command.priceCents >= r.valueCents, 'Invalid property sale');
      const account = buyer?.accountId ?? 'treasury'; this.transfer(account, r.ownerAccountId, command.priceCents, `Property purchase ${r.buildingId}`);
      this.host.building(r.buildingId).ownerId = command.buyerId; this.newBuildings.add(r.buildingId);
      this.editCollection('records')[r.buildingId] = { ...r, ownerId: command.buyerId, ownerAccountId: account }; state.stats.sales++; return;
    }
    if (command.type === 'property.start') {
      const investor = command.investorId === 'world' ? undefined : this.host.actor(command.investorId), investorAccountId = investor?.accountId ?? 'treasury';
      const budget = command.budgetCents ?? s.projectBudgetCents;
      invariant(Number.isSafeInteger(budget) && budget >= s.materialPerHome * 100 + s.laborPerHome * s.constructionRateCents && this.host.account(investorAccountId).balanceCents >= budget,
        'Investor cannot fund this construction budget');
      invariant(!Object.values(state.projects).some(p => p.builderId === state.builderId && !terminal(p)), 'Builder already has a live project');
      let plot;
      if (command.kind === 'housing') {
        plot = state.plots[command.plotId!]; invariant(plot && !plot.projectId && !plot.buildingId, 'No available finite construction land');
        const sellerAccount = plot.ownerId === 'world' ? 'treasury' : this.host.actor(plot.ownerId).accountId;
        this.transfer(investorAccountId, sellerAccount, plot.priceCents, 'Construction plot acquisition');
      } else {
        const target = world.buildings[command.targetBuildingId!];
        invariant(target && target.kind !== 'home' && target.id !== state.builderId && world.industry && Object.values(world.industry.facilities).some(f => f.buildingId === target.id), 'Productive expansion requires an industry facility');
        invariant(state.records[target.id]?.ownerId === command.investorId, 'Only the property owner can authorize productive construction');
      }
      const id = `property-project:${state.nextProjectSequence++}`;
      const p: PropertyProject = { id, kind: command.kind, investorId: command.investorId, investorAccountId,
        builderId: state.builderId, ...(plot ? { plotId: plot.id } : {}), ...(command.targetBuildingId ? { targetBuildingId: command.targetBuildingId } : {}), expansionUnits: 1,
        status: 'waiting-materials', startedAt: now, lastUpdateAt: now, nextUpdateAt: now + 1,
        materialRequired: s.materialPerHome, reservedMaterial: 0, materialConsumed: 0, laborRequired: s.laborPerHome,
        laborDone: 0, budgetCents: budget, paidCents: 0, workerIds: [], laborRate: 0, rateValidUntil: now };
      this.editCollection('projects')[id] = p; if (plot) this.editCollection('plots')[plot.id] = { ...plot, ownerId: command.investorId, projectId: id };
      state.stats.projectsStarted++; return;
    }
    const old = state.projects[command.projectId]; invariant(old && !terminal(old), 'Construction already terminal or missing');
    const p = { ...old, workerIds: [...old.workerIds] }; this.editCollection('projects')[p.id] = p;
    if (command.type === 'property.cancel') {
      invariant(command.reason.length > 0, 'Cancellation reason required');
      this.settleProgress(state, p);
      // Work already completed at this boundary remains a completed physical asset.
      if (p.laborDone >= p.laborRequired) { this.finish(state, p); return; }
      if (p.reservedMaterial) this.host.apply({ type: 'goods.adjust', ownerId: p.builderId, goodId: 'building-material', delta: p.reservedMaterial, reason: 'Unused project materials returned on cancellation' });
      p.reservedMaterial = 0; p.status = 'cancelled'; p.blockedReason = command.reason; p.laborRate = 0;
      if (p.plotId) { const plot = { ...state.plots[p.plotId]! }; delete plot.projectId; this.editCollection('plots')[plot.id] = plot; } return;
    }
    this.settleProgress(state, p);
    if (p.laborDone >= p.laborRequired) { this.finish(state, p); return; }
    if (p.blockedSince !== undefined && now - p.blockedSince >= s.failureMinutes) {
      p.status = 'failed'; p.laborRate = 0; state.stats.projectsFailed++;
      if (p.reservedMaterial) { this.host.apply({ type: 'goods.adjust', ownerId: p.builderId, goodId: 'building-material', delta: p.reservedMaterial, reason: 'Unused failed-project material returned' }); p.reservedMaterial = 0; }
      if (p.plotId) { const plot = { ...state.plots[p.plotId]! }; delete plot.projectId; this.editCollection('plots')[plot.id] = plot; } return;
    }
    const available = world.life!.inventories[p.builderId]?.['building-material'] ?? 0, missing = p.materialRequired - p.reservedMaterial;
    const reserve = Math.min(available, missing);
    if (reserve > 0) { this.host.apply({ type: 'goods.adjust', ownerId: p.builderId, goodId: 'building-material', delta: -reserve, reason: `Reserve construction inputs ${p.id}` }); p.reservedMaterial += reserve; }
    if (p.blockedReason === 'funding') {
      const remaining = (p.laborRequired - p.laborDone) * s.constructionRateCents;
      if (p.budgetCents - p.paidCents < remaining || this.host.account(p.investorAccountId).balanceCents < remaining) { p.nextUpdateAt = now + s.constructionTickMinutes; return; }
      delete p.blockedReason; delete p.blockedSince;
    }
    this.prepareRate(p);
  }
  private leaseAfterMove(state: PropertyState, actorId: string, buildingId: string): void {
    const now = this.host.world.time, id = `lease:${buildingId}:${actorId}:${state.nextProjectSequence++}`;
    this.editCollection('leases')[id] = { id, buildingId, actorId, startedAt: now, nextDueAt: now + state.settings.rentPeriodMinutes,
      rentCents: state.records[buildingId]!.rentCents, periodMinutes: state.settings.rentPeriodMinutes, arrearsCents: 0, totalPaidCents: 0, status: 'active' };
  }
  prepare(): void {
    // Canonical occupancy is checked by assertPropertyIntegrity after commit.
    // Other resolver adapters may have staged changes not yet in the live view.
    if (this.next) validatePropertyState(this.next, this.host.world, this.newBuildings, false);
    const world = this.host.world, playerHome = this.profileHomes.get(world.player.id) ?? world.life!.profiles[world.player.id]?.homeId;
    for (const id of this.touchedHomes) {
      const home = this.host.building(id);
      invariant(home.residents.length + Number(playerHome === id) + this.reservations(id).length <= home.capacity,
        'Relocation exceeds real housing capacity');
    }
  }
  commit(): void {
    if (this.next) this.host.world.property = this.next;
    // New physical properties enter the same canonical inventory namespace.
    if (this.newBuildings.size) {
      const life = this.host.world.life!;
      life.inventories = { ...life.inventories };
      for (const id of this.newBuildings) life.inventories[id] ??= {};
    }
    if (this.profileHomes.size) {
      const life = this.host.world.life!; life.profiles = { ...life.profiles };
      for (const [id, homeId] of this.profileHomes) if (life.profiles[id]) life.profiles[id] = { ...life.profiles[id]!, homeId };
    }
  }
}
export function propertyResources(command: PropertyCommand): string[] {
  if (command.type === 'property.review') return ['property:review'];
  if (command.type === 'property.start') return ['property:builder', `property:plot:${command.plotId ?? command.targetBuildingId}`];
  if (command.type === 'property.tick' || command.type === 'property.cancel') return [`property:project:${command.projectId}`, 'property:builder'];
  if (command.type === 'property.collect' || command.type === 'property.end-lease') return [`property:lease:${command.leaseId}`];
  if (command.type === 'property.sell') return [`property:building:${command.buildingId}`, `citizen:${command.buyerId}:*`];
  return [`property:actor:${command.actorId}`, `property:building:${command.buildingId}`];
}
