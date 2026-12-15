import { isInTransit } from './mobility';
import { applyWarmArchivePlan, type WarmArchivePlan, type WarmArchiveResult } from './storage/warm-archive';
import { applyColdArchivePlan, type ColdArchivePlan, type ColdArchiveResult } from './storage/cold-history';
import { shiftOverlap } from './economics/production';
import type { Account, Building, Citizen, CitizenArchive, CommandProposal, NarrativeOccurrence, Player, Region, Resolution, UniqueItem, WorldCommand, WorldEventMap, WorldLogEntry, WorldState } from './model';
import { EventBus } from './events';
import { LifeDraft, lifeResources } from './life-resolver';
import type { LifeCommand } from './life-model';
import { ExtensionDraft, extensionResources, isExtensionCommand } from './extension-draft';
import { finite, invariant, tick, validateCitizen, validateFoodPurchaseRetry, validateHouseholdFood, validatePosition, validateRegion } from './validation';
import { isUrbanResident } from './demography/selectors';
import { validateActionQueue } from './actions/validation';
import { pruneActionHistory } from './actions/queue';
import type { ActionQueue } from './actions/model';
import { organizationById, OrganizationDraft, type Organization, type OrganizationCommand } from './organizations';
import { isAtBuilding } from './spaces';
import { dependentsOf, lifeCycleHousing } from './lifecycle/selectors';
import { ServiceDraft, serviceResources, type ServiceCommand } from './services';
import { CareDraft, careResources, type CareCommand } from './care';

type PendingEvent = { [K in keyof WorldEventMap]: { type: K; payload: WorldEventMap[K] } }[keyof WorldEventMap];
const allowedCitizenFields = new Set(['needs', 'health', 'emotion', 'goals', 'memories', 'knowledge', 'brain', 'promotedUntil', 'activity', 'nextDecisionAt', 'lastUpdateAt', 'skills', 'householdFood', 'foodPurchaseRetry', 'actionQueue']);
const allowedRegionFields = new Set(['weather', 'soilMoisture', 'vegetation', 'flood', 'fire', 'wildlife', 'lastUpdateAt', 'nextUpdateAt', 'revision']);
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Copy-on-write transaction. Only objects actually touched by one proposal are copied. */
class Draft {
  readonly citizens = new Map<string, Citizen>();
  readonly buildings = new Map<string, Building>();
  readonly regions = new Map<string, Region>();
  readonly accounts = new Map<string, Account>();
  readonly items = new Map<string, UniqueItem>();
  readonly archives = new Map<string, CitizenArchive>();
  readonly occurrences = new Map<string, NarrativeOccurrence>();
  readonly cooldowns = new Map<string, number>();
  readonly flags = new Map<string, boolean>();
  readonly logs: WorldLogEntry[] = [];
  readonly transactions: WorldState['transactions'] = [];
  readonly events: PendingEvent[] = [];
  readonly stats = new Map<keyof WorldState['stats'], number>();
  private readonly lifeDraft = new LifeDraft(this);
  private extensionDraft?: ExtensionDraft;
  private organizationDraft?: OrganizationDraft;
  private serviceDraft?: ServiceDraft;
  private careDraft?: CareDraft;
  private mobilityDepth = 0;
  nextId: number;
  player?: Player;
  constructor(readonly world: WorldState) { this.nextId = world.nextId; }
  isUrbanResident(id: string): boolean { return this.extensionDraft?.urbanResident(id) ?? isUrbanResident(this.world,id); }
  changedInventoryOwners(): Iterable<string> { return this.lifeDraft.changedInventoryOwners(); }
  inventory(id: string): Readonly<Record<string, number>> | undefined { return this.lifeDraft.inventory(id); }
  consumePantry(actorId: string, goodId: string, quantity: number): void { this.lifeDraft.consumePantry(actorId, goodId, quantity); }
  consumeFood(actorId: string, goodId: string, quantity: number): void { this.lifeDraft.consumeFood(actorId, goodId, quantity); }
  loadFoodCargo(fromId: string, holdId: string, goodId: string, quantity: number, priceCents: number): void { this.lifeDraft.loadFoodCargo(fromId, holdId, goodId, quantity, priceCents); }
  deliverFoodCargo(toId: string, holdId: string, goodId: string): number { return this.lifeDraft.deliverFoodCargo(toId, holdId, goodId); }
  housingReservations(id: string): readonly string[] { return this.extensionDraft?.housingReservations(id) ?? this.world.demography?.housingReservations[id] ?? []; }
  id(prefix: string): string { return `${prefix}:${this.nextId++}`; }
  stageCitizen(citizen: Citizen, account: Account): void {
    invariant(citizen.id !== this.world.player.id && !Object.hasOwn(this.world.citizens, citizen.id) && !Object.hasOwn(this.world.archives, citizen.id) && !this.citizens.has(citizen.id), 'Citizen identity already exists');
    invariant(!Object.hasOwn(this.world.accounts, account.id) && !this.accounts.has(account.id) && account.ownerId === citizen.id && account.id === citizen.accountId && account.balanceCents === 0, 'New citizen account must be unique and funded by a transfer');
    validateCitizen(citizen, { ...this.world, accounts: { ...this.world.accounts, [account.id]: account } });
    this.citizens.set(citizen.id, structuredClone(citizen)); this.accounts.set(account.id, { ...account });
  }
  stageBuilding(building: Building, account: Account): void {
    invariant(!Object.hasOwn(this.world.buildings, building.id) && !this.buildings.has(building.id), 'Building identity already exists');
    invariant(!Object.hasOwn(this.world.accounts, account.id) && !this.accounts.has(account.id) && account.id === building.accountId && account.ownerId === building.id && account.balanceCents === 0, 'New building account must be unique and initially empty');
    invariant(building.residents.length === 0 && building.employees.length === 0 && Number.isSafeInteger(building.capacity) && building.capacity >= 0 && Number.isSafeInteger(building.jobs) && building.jobs >= 0, 'New building must have valid empty occupancy');
    validatePosition(building.position, this.world);
    this.buildings.set(building.id, structuredClone(building)); this.accounts.set(account.id, { ...account });
  }
  isTravelling(id: string): boolean { return this.extensionDraft?.mobilityInTransit(id) ?? isInTransit(this.world, id); }
  citizen(id: string, requireAlive = true): Citizen {
    let result = this.citizens.get(id);
    if (!result) {
      invariant(Object.hasOwn(this.world.citizens, id), `Unknown citizen ${id}`);
      result = structuredClone(this.world.citizens[id]!); this.citizens.set(id, result);
    }
    invariant(!requireAlive || result.alive, `Citizen ${id} is dead`);
    return result;
  }
  /** Staged-or-committed read without copying the record into this transaction. */
  peekActor(id: string): Player | Citizen | undefined {
    if (id === this.world.player.id) return this.player ?? this.world.player;
    return this.citizens.get(id) ?? (Object.hasOwn(this.world.citizens, id) ? this.world.citizens[id] : undefined);
  }
  /** Phase 15.0 space rules read home/employment links from this same transaction. */
  peekBuilding(id: string): Building | undefined { return this.buildings.get(id) ?? (Object.hasOwn(this.world.buildings, id) ? this.world.buildings[id] : undefined); }
  peekJob(id: string) { return this.lifeDraft.job(id); }
  peekPlayerHome(): string | undefined { return this.extensionDraft?.profileHome(this.world.player.id) ?? this.world.life?.profiles[this.world.player.id]?.homeId; }
  /** Receipt of the refusal decided in this transaction; the resolver publishes it only after commit. */
  spaceRefusal?: WorldEventMap['space.refused'];
  /**
   * The receipt and the published notification are distinct copies: a `space.refused` consumer
   * that edits its payload cannot change the reason already counted and returned in the resolution.
   */
  spaceRefused(payload: WorldEventMap['space.refused']): void {
    this.spaceRefusal = { ...payload };
    this.events.push({ type: 'space.refused', payload: { ...payload } });
  }
  /**
   * Opt-in Phase 15.0: any transaction that moves, kills, dispatches or
   * de-registers an occupant also releases its place, so occupancy never
   * outlives the actor's presence at the building.
   */
  private reconcileSpaces(): void {
    const state = this.world.spaces; if (!state) return;
    const ids = this.player ? [...this.citizens.keys(), this.player.id] : [...this.citizens.keys()];
    for (const id of ids) {
      const staged = this.extensionDraft?.spaceOccupant(id);
      if (staged === null || staged === undefined && !Object.hasOwn(state.occupants, id)) continue;
      const actor = this.peekActor(id), spaceId = staged ?? state.occupants[id]!;
      const building = this.world.buildings[state.spaces[spaceId]!.buildingId]!;
      const reason = !actor || 'alive' in actor && !actor.alive ? 'death' as const : !this.isUrbanResident(id) ? 'residency' as const
        : !isAtBuilding(actor, building, this.isTravelling(id)) ? 'departure' as const : undefined;
      if (reason) this.apply({ type: 'space.release', actorId: id, reason });
    }
  }
  /** The existing death archive records what happened to the deceased's dependents. */
  noteArchiveConsequence(actorId: string, text: string): void {
    const archive = this.archives.get(actorId); invariant(archive, 'Archive consequence requires a death in this transaction');
    archive.pendingConsequences.push(text);
  }
  /**
   * Opt-in Phase 15.2: a guardian's death in any transaction hands responsibility on
   * atomically (or marks the dependent unattended, counted); a living guardian cannot
   * leave the household (move, depart, lose residency) while responsible for a minor.
   */
  private reconcileLifeCycle(): void {
    if (!this.world.lifeCycle) return;
    const state = this.extensionDraft?.lifeCycleState() ?? this.world.lifeCycle;
    for (const id of [...this.citizens.keys()].sort()) {
      const dependents = dependentsOf(state, id); if (!dependents.length) continue;
      const citizen = this.citizens.get(id)!;
      if (!citizen.alive) { this.apply({ type: 'lifecycle.guardian-lost', actorId: id }); continue; }
      const current = this.extensionDraft?.lifeCycleState() ?? this.world.lifeCycle;
      for (const dependentId of dependents) {
        const home = current.dependents[dependentId]!.homeId;
        invariant(this.isUrbanResident(id) && citizen.homeId === home && this.peekBuilding(home)!.residents.includes(id), 'A guardian cannot leave a dependent minor behind');
      }
    }
  }
  actor(id: string, requireAlive = true): Player | Citizen {
    if (id === this.world.player.id) return this.player ??= structuredClone(this.world.player);
    return this.citizen(id, requireAlive);
  }
  region(id: string): Region {
    let result = this.regions.get(id);
    if (!result) { invariant(Object.hasOwn(this.world.regions, id), `Unknown region ${id}`); result = structuredClone(this.world.regions[id]!); this.regions.set(id, result); }
    return result;
  }
  account(id: string): Account {
    let result = this.accounts.get(id);
    if (!result) { invariant(Object.hasOwn(this.world.accounts, id), `Unknown account ${id}`); result = { ...this.world.accounts[id]! }; this.accounts.set(id, result); }
    return result;
  }
  private organizations(): OrganizationDraft {
    return this.organizationDraft ??= new OrganizationDraft({
      world: this.world,
      actor: id => this.peekActor(id),
      isResident: id => this.isUrbanResident(id),
      isTravelling: id => this.isTravelling(id),
      id: prefix => this.id(prefix),
      createTreasury: org => this.createOrganizationTreasury(org),
      transferMoney: (from, to, amount, reason) => this.transferMoney(from, to, amount, reason),
      transferStock: (from, to, good, amount) => this.lifeDraft.transferOrganizationStock(from, to, good, amount),
      expense: id => this.lifeDraft.expense(id),
      putExpense: (expense, treasuryId) => this.lifeDraft.putExpense(expense, treasuryId),
    });
  }
  private services(): ServiceDraft {
    return this.serviceDraft ??= new ServiceDraft({
      world: this.world,
      actor: id => this.peekActor(id),
      isResident: id => this.isUrbanResident(id),
      isTravelling: id => this.isTravelling(id),
      building: id => this.peekBuilding(id),
      job: id => this.peekJob(id),
      occupant: id => { const staged = this.extensionDraft?.spaceOccupant(id); return staged === undefined ? this.world.spaces?.occupants[id] : staged ?? undefined; },
      spaceState: () => this.extensionDraft?.spaceState() ?? this.world.spaces!,
      citizen: id => Object.hasOwn(this.world.citizens, id) || this.citizens.has(id) ? this.citizen(id, false) : undefined,
      balance: id => (this.accounts.get(id) ?? this.world.accounts[id])?.balanceCents ?? 0,
      id: prefix => this.id(prefix),
      transferMoney: (from, to, amount, reason) => this.transferMoney(from, to, amount, reason),
    });
  }
  private care(): CareDraft {
    return this.careDraft ??= new CareDraft({
      world: this.world,
      citizen: id => Object.hasOwn(this.world.citizens, id) || this.citizens.has(id) ? this.citizen(id, false) : undefined,
      isResident: id => this.isUrbanResident(id),
      id: prefix => this.id(prefix),
    });
  }
  /**
   * Opt-in Phase 15.4: a service in progress whose customer or worker is no longer there at the end of this
   * transaction is cancelled (uncharged) in the same transaction, so it can never be revived by a later return.
   */
  private reconcileServices(): void {
    if (!this.world.services) return;
    for (const bookingId of this.services().interrupted()) this.apply({ type: 'service.cancel', bookingId, reason: 'interrupted' });
  }
  private createOrganizationTreasury(org: Organization): void {
    const { id, accountId } = org;
    invariant(!this.peekActor(id) && !this.peekBuilding(id) && !Object.hasOwn(this.world.items, id)
      && !Object.hasOwn(this.world.archives, id) && !organizationById(this.world, id), 'Organization identity already exists');
    invariant(!this.accounts.has(accountId) && !Object.hasOwn(this.world.accounts, accountId), 'Organization treasury already exists');
    this.accounts.set(accountId, { id: accountId, ownerId: id, balanceCents: 0 });
  }
  private transferMoney(fromId: string, toId: string, amountCents: number, reason: string): void {
    invariant(Number.isSafeInteger(amountCents) && amountCents > 0, 'Money transfer must use positive integer cents');
    invariant(fromId !== toId, 'Money transfer requires distinct accounts');
    const from = this.account(fromId), to = this.account(toId);
    invariant(from.balanceCents >= amountCents, `Insufficient funds in ${from.id}`);
    invariant(Number.isSafeInteger(to.balanceCents + amountCents), 'Account balance overflow');
    from.balanceCents -= amountCents;
    to.balanceCents += amountCents;
    this.transactions.push({ id: this.id('transaction'), at: this.world.time, from: from.id, to: to.id, amountCents, reason });
  }
  private isOrganizationTreasury(accountId: string): boolean {
    const owner = this.accounts.get(accountId)?.ownerId ?? this.world.accounts[accountId]?.ownerId;
    return owner !== undefined && !!(this.organizationDraft?.get(owner) ?? organizationById(this.world, owner));
  }
  building(id: string): Building {
    let result = this.buildings.get(id);
    if (!result) { invariant(Object.hasOwn(this.world.buildings, id), `Unknown building ${id}`); result = structuredClone(this.world.buildings[id]!); this.buildings.set(id, result); }
    return result;
  }
  occurrence(id: string): NarrativeOccurrence {
    let result = this.occurrences.get(id);
    if (!result) { const original = this.world.narrative.occurrences.find(x => x.id === id); invariant(original, `Unknown occurrence ${id}`); result = structuredClone(original); this.occurrences.set(id, result); }
    return result;
  }
  private setActionQueue(citizen: Citizen | Player, queue: ActionQueue | null): void {
    if (queue === null) { delete citizen.actionQueue; return; }
    invariant('alive' in citizen ? citizen.alive && this.isUrbanResident(citizen.id) : this.world.simulationConfig?.deliberateActionQueue,
      'Only a living resident or an enabled player can own new action work');
    validateActionQueue(queue, citizen.id, this.world);
    const canonical = this.world.simulationConfig?.workload === 'phase13' ? pruneActionHistory(this.world, citizen.id, queue) : queue;
    citizen.actionQueue = structuredClone(canonical);
  }
  apply(command: WorldCommand): void {
    const now = this.world.time;
    switch (command.type) {
      case 'entity.move': {
        invariant(this.mobilityDepth > 0 || !this.isTravelling(command.actorId), 'An active journey owns the actor position');
        const destination = { x: command.to.x, y: command.to.y, regionId: command.to.regionId };
        validatePosition(destination, this.world);
        const actor = this.actor(command.actorId);
        const from = { ...actor.position }; actor.position = destination;
        this.events.push({ type: 'entity.moved', payload: { actorId: actor.id, from, to: { ...actor.position }, at: now } });
        break;
      }
      case 'citizen.update': {
        const citizen = this.citizen(command.citizenId);
        invariant(command.patch && typeof command.patch === 'object', 'Citizen patch missing');
        for (const key of Object.keys(command.patch)) invariant(allowedCitizenFields.has(key), `Disallowed citizen field ${key}`);
        invariant(this.world.life?.version !== 2 || command.patch.skills === undefined, 'Skills are derived from development in life v2');
        if (command.patch.householdFood !== undefined) validateHouseholdFood(command.patch.householdFood, this.world);
        if (command.patch.foodPurchaseRetry != null) validateFoodPurchaseRetry(command.patch.foodPurchaseRetry, this.world);
        const previousBrain = citizen.brain;
        if (command.patch.actionQueue === undefined) Object.assign(citizen, structuredClone(command.patch));
        else {
          const { actionQueue, ...patch } = command.patch;
          Object.assign(citizen, structuredClone(patch));
          this.setActionQueue(citizen, actionQueue);
        }
        if (command.patch.foodPurchaseRetry === null) delete citizen.foodPurchaseRetry;
        invariant(this.isUrbanResident(citizen.id) || citizen.activity.kind === 'idle', 'Nonresident cannot execute an urban routine');
        invariant(this.mobilityDepth > 0 || !this.isTravelling(citizen.id) || ['idle','walking'].includes(citizen.activity.kind), 'A travelling citizen cannot perform an activity at the destination');
        validateCitizen(citizen, this.world);
        if (citizen.brain !== previousBrain) this.events.push({ type: 'brain.changed', payload: { citizenId: citizen.id, from: previousBrain, to: citizen.brain, at: now } });
        break;
      }
      case 'action.queue': this.setActionQueue(this.actor(command.actorId), command.queue); break;
      case 'region.update': {
        const region = this.region(command.regionId), previous = region.weather.condition;
        invariant(command.patch && typeof command.patch === 'object', 'Region patch missing');
        if (this.world.ecology && command.patch.wildlife) invariant(command.patch.wildlife.herbivores === region.wildlife.herbivores && command.patch.wildlife.predators === region.wildlife.predators, 'Counted animals must change through the ecology resolver');
        for (const key of Object.keys(command.patch)) invariant(allowedRegionFields.has(key), `Disallowed region field ${key}`);
        Object.assign(region, structuredClone(command.patch)); validateRegion(region, this.world);
        if (region.weather.condition !== previous) this.events.push({ type: 'weather.changed', payload: { regionId: region.id, condition: region.weather.condition, previous, at: now } });
        break;
      }
      case 'item.transfer': {
        const item = this.items.get(command.itemId) ?? this.world.items[command.itemId];
        invariant(item && Object.hasOwn(this.world.items, command.itemId), `Unknown item ${command.itemId}`);
        invariant(command.from !== command.to && item.ownerId === command.from, `Item ${command.itemId} ownership precondition failed`);
        const from = this.actor(command.from, false), to = this.actor(command.to);
        invariant(from.inventory.includes(item.id) && !to.inventory.includes(item.id), 'Inventory transfer precondition failed');
        from.inventory = from.inventory.filter(id => id !== item.id); to.inventory.push(item.id);
        this.items.set(item.id, { ...item, ownerId: command.to });
        break;
      }
      case 'money.transfer': {
        if (this.world.organizations) invariant(!this.isOrganizationTreasury(command.from) && !this.isOrganizationTreasury(command.to), 'Organization treasury requires an authorized organization command');
        this.transferMoney(command.from, command.to, command.amountCents, command.reason);
        break;
      }
      case 'relationship.change': {
        finite(command.affinity, 'relationship.affinity'); finite(command.trust, 'relationship.trust');
        invariant(command.a !== command.b, 'Cannot relate entity to itself');
        const a = this.actor(command.a), b = this.actor(command.b);
        const previous = ('relationships' in a ? a.relationships[b.id] : 'relationships' in b ? b.relationships[a.id] : undefined) ?? { affinity: 0, trust: 0, lastInteraction: now };
        const relationship = { affinity: clamp(previous.affinity + command.affinity, -100, 100), trust: clamp(previous.trust + command.trust, -100, 100), lastInteraction: now };
        if ('relationships' in a) a.relationships[b.id] = { ...relationship };
        if ('relationships' in b) b.relationships[a.id] = { ...relationship };
        if (this.world.society) (this.extensionDraft ??= new ExtensionDraft(this)).apply({ type: 'social.relationship', a: a.id, b: b.id, affinity: command.affinity, trust: command.trust });
        break;
      }
      case 'citizen.die': {
        const citizen = this.citizen(command.citizenId);
        invariant(typeof command.cause === 'string' && command.cause.length > 0, 'Death cause missing');
        const job = this.world.life?.jobs[citizen.id], action = this.world.life?.activeActions[citizen.id];
        if (job && this.world.economics?.businesses[job.workplaceId] && (citizen.activity.kind === 'working' || action?.kind === 'work')) {
          const from = action?.kind === 'work' ? action.startedAt : citizen.activity.startedAt;
          const to = Math.min(now, action?.kind === 'work' ? action.endsAt : citizen.activity.until);
          this.apply({ type: 'economic.payroll', businessId: job.workplaceId, actorId: citizen.id, from, to, workedMinutes: shiftOverlap(from,to,job.startMinute,job.endMinute), wageCentsPerMinute: job.wageCentsPerMinute });
        }
        this.lifeDraft.onDeath(citizen.id);
        citizen.alive = false; citizen.activity = { kind: 'idle', startedAt: now, until: now }; citizen.nextDecisionAt = now;
        delete citizen.actionQueue;
        const home = this.building(citizen.homeId); home.residents = home.residents.filter(id => id !== citizen.id);
        if (citizen.workplaceId) { const work = this.building(citizen.workplaceId); work.employees = work.employees.filter(id => id !== citizen.id); }
        this.archives.set(citizen.id, {
          id: citizen.id, name: citizen.name, age: citizen.age, bornAt: citizen.bornAt, diedAt: now, cause: command.cause, occupation: citizen.occupation,
          relationships: structuredClone(citizen.relationships), biography: citizen.memories.filter(m => m.importance >= 0.5).slice(-40).map(m => `${m.at}: ${m.summary}`),
          pendingConsequences: [...(command.pendingConsequences ?? [])],
        });
        this.logs.push({ id: this.id('log'), at: now, type: 'citizen.died', message: `${citizen.name}: ${command.cause}`, entityIds: [citizen.id], important: true });
        this.events.push({ type: 'citizen.died', payload: { citizenId: citizen.id, at: now } });
        break;
      }
      case 'narrative.record': {
        const occurrence = command.occurrence;
        invariant(typeof occurrence.id === 'string' && occurrence.id.length > 0 && !this.occurrences.has(occurrence.id) && !this.world.narrative.occurrences.some(x => x.id === occurrence.id), `Duplicate occurrence ${occurrence.id}`);
        tick(occurrence.at, 'occurrence.at'); tick(command.cooldownUntil, 'occurrence.cooldownUntil');
        invariant(occurrence.at === now && command.cooldownUntil >= now, 'Narrative occurrence time does not match world');
        invariant(typeof occurrence.eventId === 'string' && typeof occurrence.textId === 'string' && typeof occurrence.text === 'string' && typeof occurrence.resolved === 'boolean' && Array.isArray(occurrence.choices) && occurrence.choices.every(choice => typeof choice === 'string') && Array.isArray(occurrence.actorIds) && occurrence.actorIds.every(actor => typeof actor === 'string'), 'Invalid narrative occurrence');
        invariant(!occurrence.choiceId && (!occurrence.resolved || occurrence.choices.length === 0), 'Only passive occurrences may be initially resolved');
        invariant(new Set(occurrence.choices).size === occurrence.choices.length, 'Duplicate narrative choice');
        for (const actorId of occurrence.actorIds) invariant(actorId === this.world.player.id || Object.hasOwn(this.world.citizens, actorId) || Object.hasOwn(this.world.archives, actorId), `Unknown narrative actor ${actorId}`);
        this.occurrences.set(occurrence.id, structuredClone(occurrence)); this.cooldowns.set(occurrence.eventId, command.cooldownUntil);
        this.events.push({ type: 'narrative.triggered', payload: { occurrenceId: occurrence.id, eventId: occurrence.eventId, at: now } });
        break;
      }
      case 'narrative.resolve': {
        const occurrence = this.occurrence(command.occurrenceId);
        invariant(!occurrence.resolved && occurrence.choices.includes(command.choiceId), 'Occurrence already resolved or invalid choice');
        occurrence.resolved = true; occurrence.choiceId = command.choiceId; break;
      }
      case 'flag.set': invariant(typeof command.flag === 'string' && !!command.flag && typeof command.value === 'boolean', 'Invalid flag'); this.flags.set(command.flag, command.value); break;
      case 'log.add': {
        invariant(typeof command.entry.message === 'string' && typeof command.entry.type === 'string' && Array.isArray(command.entry.entityIds) && typeof command.entry.important === 'boolean', 'Invalid log entry');
        this.logs.push({ ...structuredClone(command.entry), id: this.id('log'), at: now }); break;
      }
      case 'stats.add': {
        invariant(Object.hasOwn(this.world.stats, command.key), `Unknown stat ${command.key}`);
        invariant(Number.isSafeInteger(command.value) && command.value >= 0, 'Stat increments must be nonnegative integers');
        const value = (this.stats.get(command.key) ?? this.world.stats[command.key]) + command.value;
        invariant(Number.isSafeInteger(value), 'Stat overflow'); this.stats.set(command.key, value); break;
      }
      default:
        if (command.type.startsWith('organization.')) {
          this.organizations().apply(command as OrganizationCommand);
          break;
        }
        if (command.type.startsWith('service.')) {
          this.services().apply(command as ServiceCommand);
          // Opt-in Phase 15.5: a completed clinic service treats the customer's injury in this same transaction.
          if (command.type === 'service.complete' && this.world.care) {
            const booking = this.services().get(command.bookingId)!;
            if (this.peekBuilding(booking.buildingId)?.kind === 'clinic') this.care().treat(booking.customerId, booking.id);
          }
          break;
        }
        if (command.type.startsWith('care.')) {
          invariant(this.world.care, 'Care is not enabled');
          this.care().apply(command as CareCommand);
          break;
        }
        if (isExtensionCommand(command)) {
          const mobility = command.type.startsWith('mobility.'); if (mobility) this.mobilityDepth++;
          try { (this.extensionDraft ??= new ExtensionDraft(this)).apply(command); } finally { if (mobility) this.mobilityDepth--; }
          break;
        }
        this.lifeDraft.apply(command as LifeCommand); break;
    }
  }
  commit(): void {
    this.reconcileLifeCycle();
    // Life-cycle places (dependents, pending births) share the same household capacity; zero when disabled.
    const lifeCycle = this.world.lifeCycle ? this.extensionDraft?.lifeCycleState() ?? this.world.lifeCycle : undefined;
    if (this.world.property || lifeCycle) for (const building of this.buildings.values()) {
      if (building.kind !== 'home') continue;
      const playerHome = this.extensionDraft?.profileHome(this.world.player.id) ?? this.world.life?.profiles[this.world.player.id]?.homeId;
      const reserved = this.housingReservations(building.id);
      invariant(new Set(building.residents).size === building.residents.length && new Set(reserved).size === reserved.length
        && building.residents.every(id => !reserved.includes(id)), 'Housing occupancy/reservations must be unique');
      invariant(building.residents.length + Number(playerHome === building.id) + reserved.length + lifeCycleHousing(lifeCycle, building.id) <= building.capacity, 'Staged housing capacity exceeded');
    }
    this.reconcileSpaces();
    this.reconcileServices();
    if (this.world.households) this.lifeDraft.reconcileHouseholds(this.player ? [...this.citizens.keys(), this.player.id] : this.citizens.keys());
    if (this.world.organizations && this.citizens.size) this.organizations().reconcile(this.citizens.keys());
    this.lifeDraft.prepare();
    this.extensionDraft?.prepare();
    this.serviceDraft?.prepare();
    this.careDraft?.prepare();
    const world = this.world;
    for (const [id, value] of this.citizens) world.citizens[id] = value;
    for (const [id, value] of this.buildings) world.buildings[id] = value;
    for (const [id, value] of this.regions) world.regions[id] = value;
    for (const [id, value] of this.accounts) world.accounts[id] = value;
    for (const [id, value] of this.items) world.items[id] = value;
    for (const [id, value] of this.archives) world.archives[id] = value;
    if (this.player) world.player = this.player;
    for (const [id, occurrence] of this.occurrences) {
      const index = world.narrative.occurrences.findIndex(x => x.id === id);
      if (index < 0) world.narrative.occurrences.push(occurrence); else world.narrative.occurrences[index] = occurrence;
    }
    for (const [key, value] of this.cooldowns) world.narrative.cooldowns[key] = value;
    for (const [key, value] of this.flags) world.narrative.flags[key] = value;
    for (const [key, value] of this.stats) world.stats[key] = value;
    world.transactions.push(...this.transactions);
    world.log.push(...this.logs);
    if (world.log.length > 1024 && this.logs.length) {
      // Keep every important event; retain the most recent 512 ordinary observations.
      const ordinaryIds = new Set(world.log.filter(entry => !entry.important).slice(-512).map(entry => entry.id));
      world.log = world.log.filter(entry => entry.important || ordinaryIds.has(entry.id));
    }
    this.lifeDraft.commit();
    this.extensionDraft?.commit();
    this.organizationDraft?.commit();
    this.serviceDraft?.commit();
    this.careDraft?.commit();
    world.nextId = this.nextId;
    world.revision++;
  }
}

function resources(command: WorldCommand, world: WorldState): string[] {
  switch (command.type) {
    case 'entity.move': return [`citizen:${command.actorId}:position`];
    case 'citizen.update': return Object.keys(command.patch).map(key => `citizen:${command.citizenId}:${key}`);
    case 'action.queue': return [`citizen:${command.actorId}:actionQueue`];
    case 'citizen.die': return [`citizen:${command.citizenId}:*`];
    case 'region.update': return Object.keys(command.patch).map(key => `region:${command.regionId}:${key}`);
    case 'item.transfer': return [`item:${command.itemId}:owner`];
    case 'relationship.change': return [`relationship:${[command.a, command.b].sort().join('|')}`, ...(world.society ? [`social:actor:${command.a}`, `social:actor:${command.b}`] : [])];
    case 'narrative.record': return [`occurrence:${command.occurrence.id}`, `cooldown:${command.occurrence.eventId}`];
    case 'narrative.resolve': return [`occurrence:${command.occurrenceId}`];
    case 'flag.set': return [`flag:${command.flag}`];
    case 'money.transfer': case 'stats.add': case 'log.add': case 'organization.create': return [];
    default:
      if (command.type.startsWith('service.')) return serviceResources(command as ServiceCommand, world);
      if (command.type.startsWith('care.')) return careResources(command as CareCommand, world);
      if ('organizationId' in command) return [`organization:${command.organizationId}`];
      return extensionResources(command) ?? lifeResources(command as LifeCommand);
  }
}
function conflicts(key: string, claimed: Set<string>): boolean {
  if (claimed.has(key)) return true;
  if (!key.startsWith('citizen:')) return false;
  const base = key.slice(0, key.lastIndexOf(':') + 1);
  if (claimed.has(`${base}*`)) return true;
  if (key.endsWith(':*')) for (const other of claimed) if (other.startsWith(base)) return true;
  return false;
}

/** Deterministic priority resolution. Atomic proposals with disjoint writes merge; losing proposals have no side effects. */
export class StateResolver {
  private resolving = false;
  constructor(readonly world: WorldState, readonly bus: EventBus<WorldEventMap>, private readonly canResolve: () => boolean = () => true) {}
  /** Representation-only: a verified archive changes neither logical revision nor gameplay events. */
  archiveHistory(plan: ColdArchivePlan): ColdArchiveResult {
    invariant(this.canResolve() && !this.resolving, 'World is paused or resolving a transaction');
    return applyColdArchivePlan(this.world, plan);
  }
  archiveWarm(plan: WarmArchivePlan): WarmArchiveResult {
    invariant(this.canResolve() && !this.resolving, 'World is paused or resolving a transaction');
    return applyWarmArchivePlan(this.world, plan);
  }
  resolve(proposals: readonly CommandProposal[]): Resolution {
    invariant(this.canResolve(), 'World is paused for checkpoint persistence');
    invariant(!this.resolving, 'StateResolver cannot resolve reentrantly');
    this.resolving = true;
    const resolution: Resolution = { accepted: [], rejected: [] }, claimed = new Set<string>(), ids = new Set<string>(), events: PendingEvent[] = [];
    try {
      const ordered = [...proposals].sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (const proposal of ordered) {
        try {
          invariant(typeof proposal.id === 'string' && !!proposal.id && !ids.has(proposal.id), `Duplicate/invalid proposal ID ${proposal.id}`); ids.add(proposal.id);
          finite(proposal.priority, 'proposal.priority'); invariant(Array.isArray(proposal.commands), 'Proposal commands missing');
          const writes = proposal.commands.flatMap(command => resources(command, this.world));
          const conflict = writes.find(key => conflicts(key, claimed)); invariant(!conflict, `Conflicting resource ${conflict}`);
          // A counted space refusal must not ride along with, or be rolled back by, unrelated effects.
          if (this.world.spaces && proposal.commands.length > 1) invariant(!proposal.commands.some(command => command.type === 'space.attempt'), 'space.attempt must be a standalone proposal');
          const draft = new Draft(this.world);
          for (const command of proposal.commands) draft.apply(command);
          draft.commit();
          for (const key of writes) claimed.add(key);
          const affected = this.world.society ? {
            actorIds: [...new Set(proposal.commands.flatMap(command => 'actorId' in command ? [command.actorId] : 'citizenId' in command ? [command.citizenId] : (command.type === 'development.actor' || command.type === 'recovery.actor') ? [command.actor.actorId] : command.type === 'social.encounter' ? [command.a, command.b] : command.type === 'development.record' ? [command.evidence.actorId] : this.world.demography && 'actorIds' in command ? command.actorIds : this.world.demography && command.type === 'demography.arrive' ? this.world.demography.trips[command.tripId]?.actorIds ?? [] : []).concat(this.world.economics ? [...draft.citizens.keys()] : [], this.world.recovery ? [...draft.accounts.values()].map(account => account.ownerId).concat([...draft.changedInventoryOwners()], proposal.commands.flatMap(command => command.type === 'social.fact' ? command.witnessIds : command.type === 'social.advice' ? [command.learnerId, command.mentorId] : [])).filter(id => id === this.world.player.id || Object.hasOwn(this.world.citizens, id)) : []))].sort(),
            regionIds: [...new Set(proposal.commands.flatMap(command => command.type === 'region.update' ? [command.regionId] : []))].sort(),
          } : {};
          const inventoryOwners = this.world.life?.foodShelfLife ? [...draft.changedInventoryOwners()] : undefined;
          resolution.accepted.push(proposal.id);
          // Prototype-free map: every accepted proposal ID (e.g. `constructor`, `__proto__`) is an own,
          // enumerable, JSON-serialized key, and absent IDs never resolve to inherited members.
          if (draft.spaceRefusal) (resolution.spaceRefusals ??= Object.create(null) as NonNullable<Resolution['spaceRefusals']>)[proposal.id] = draft.spaceRefusal;
          events.push(...draft.events, { type: 'world.changed', payload: { at: this.world.time, revision: this.world.revision, source: proposal.source, commands: proposal.commands.map(c => c.type), ...affected,
            ...(inventoryOwners?.length ? { inventoryOwners } : {}),
          } });
        } catch (error) { resolution.rejected.push({ id: proposal.id, reason: error instanceof Error ? error.message : String(error) }); }
      }
    } finally { this.resolving = false; }
    for (const event of events) this.bus.emit(event.type, event.payload);
    return resolution;
  }
}
