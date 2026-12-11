import { isInTransit } from './mobility';
import { SPACE_PRESENCE_METERS } from './spaces';
import type { Building, Citizen, Player, WorldState } from './model';
import type { LifeCommand, LifeState, ObjectActionKind, RecurringExpense } from './life-model';
import { invariant, tick, validateNeeds } from './validation';
import { integer, inventoryOwner, lifeId, validateChallenge, validateContract, validateExpense } from './life-validation';
import { organizationById } from './organizations';
import { DevelopmentDraft } from './development/resolver';
import type { DevelopmentCommand } from './development-model';
import { isUrbanResident, reservedImmigrationJobs } from './demography/selectors';
import { HouseholdDraft } from './households';
import { hasPantryAccess, isAtSafePantry, isPantryInventoryId, pantryInventoryId, pantryUnits, PANTRY_CAPACITY, PANTRY_MIN_NUTRITION } from './pantry';
import { foodActionHold, foodShelfLifeMinutes, FOOD_STRATEGIES, type FoodStrategyLabel } from './food-shelf-life';
import { FoodShelfLifeDraft } from './food-shelf-life-draft';

interface Host { world: WorldState; peekActor?(id: string): Player | Citizen | undefined; peekBuilding?(id: string): Building | undefined; peekPlayerHome?(): string | undefined; id?(prefix: string): string; actor(id: string, requireAlive?: boolean): Player | Citizen; citizen(id: string, requireAlive?: boolean): Citizen; building(id: string): Building; isUrbanResident?(id: string): boolean; isTravelling?(id: string): boolean }
type Collections = Pick<LifeState, 'inventories' | 'markets' | 'objects' | 'activeActions' | 'jobs' | 'expenses' | 'profiles'>;
type Collection = keyof Collections;
type Entry<K extends Collection> = Collections[K][string];

/** Lazy record-level transaction. Large stock/profile dictionaries are never cloned per decision. */
export class LifeDraft {
  private readonly changes = new Map<Collection, Map<string, unknown>>();
  private readonly stats = new Map<keyof LifeState['stats'], number>();
  private needsAt?: number;
  private challenge?: LifeState['challenge'];
  private readonly actionCounts = new Map<string, Partial<Record<ObjectActionKind, number>>>();
  private readonly development: DevelopmentDraft;
  private food?: FoodShelfLifeDraft;
  private households?: HouseholdDraft;
  constructor(private readonly host: Host) { this.development = new DevelopmentDraft(host); }
  private get life(): LifeState { invariant(this.host.world.life, 'Life extension is not initialized'); return this.host.world.life; }
  private get<K extends Collection>(key: K, id: string): Entry<K> | undefined {
    const changes = this.changes.get(key);
    return (changes?.has(id) ? changes.get(id) : this.life[key][id]) as Entry<K> | undefined;
  }
  private set<K extends Collection>(key: K, id: string, value: Entry<K> | undefined): void {
    let changes = this.changes.get(key); if (!changes) { changes = new Map(); this.changes.set(key, changes); }
    changes.set(id, value);
  }
  private edit<K extends Collection>(key: K, id: string): Entry<K> {
    const old = this.get(key, id); invariant(old, `Unknown ${key} ${id}`);
    const changes = this.changes.get(key);
    if (changes?.has(id)) return old;
    const copy = structuredClone(old); this.set(key, id, copy); return copy;
  }
  /** Staged-or-committed employment contract, for rules that must see this transaction's job changes. */
  job(actorId: string): LifeState['jobs'][string] | undefined { return this.host.world.life ? this.get('jobs', actorId) : undefined; }
  changedInventoryOwners(): Iterable<string> { return this.changes.get('inventories')?.keys() ?? []; }
  inventory(id: string): Readonly<Record<string, number>> | undefined { return this.get('inventories', id); }
  private changeQuantity(ownerId: string, goodId: string, delta: number): void {
    const current = this.get('inventories', ownerId);
    const inventory = current ? this.edit('inventories', ownerId) : {};
    const next = (inventory[goodId] ?? 0) + delta;
    integer(next, 'stock quantity');
    inventory[goodId] = next;
    if (!current) this.set('inventories', ownerId, inventory);
  }
  /** Only the authorized organization draft can move these compartment balances. */
  transferOrganizationStock(from: string, to: string, good: string, quantity: number): void {
    integer(quantity, 'organization stock quantity', 1);
    invariant(Object.hasOwn(this.life.goods, good) && !foodShelfLifeMinutes(this.host.world, good), 'Organization stock requires a known non-perishable good');
    invariant((this.inventory(from)?.[good] ?? 0) >= quantity, 'Insufficient organization transfer stock');
    this.changeQuantity(from, good, -quantity);
    this.changeQuantity(to, good, quantity);
  }
  expense(id: string): RecurringExpense | undefined { return this.get('expenses', id); }
  putExpense(expense: RecurringExpense, stagedTreasury?: string): void {
    validateExpense(expense, this.host.world, stagedTreasury);
    const previous = this.expense(expense.id);
    invariant(!previous || previous.actorId === expense.actorId && previous.payeeAccountId === expense.payeeAccountId
      && expense.nextDueAt >= previous.nextDueAt, 'Expense identity/due date cannot regress');
    this.set('expenses', expense.id, structuredClone(expense));
  }
  private shelfLife(): FoodShelfLifeDraft {
    invariant(this.life.foodShelfLife, 'Food shelf life is not enabled');
    return this.food ??= new FoodShelfLifeDraft({ world: this.host.world, inventory: ownerId => this.inventory(ownerId),
      changeQuantity: (ownerId, goodId, delta) => this.changeQuantity(ownerId, goodId, delta) });
  }
  private perishable(goodId: string): boolean {
    return !!this.life.foodShelfLife && !!foodShelfLifeMinutes(this.host.world, goodId);
  }
  consumeFood(actorId: string, goodId: string, quantity: number): void {
    if (this.perishable(goodId)) this.shelfLife().consume(actorId, goodId, quantity);
    else this.apply({ type: 'goods.adjust', ownerId: actorId, goodId, delta: -quantity, reason: 'Actual food consumption' });
  }
  transferFood(fromId: string, toId: string, goodId: string, quantity: number, priceCents?: number, strategy?: FoodStrategyLabel): void {
    const world = this.host.world;
    inventoryOwner(world, fromId); inventoryOwner(world, toId);
    integer(quantity, 'food transfer quantity', 1);
    invariant(fromId !== toId && this.perishable(goodId), 'Food transfer requires distinct owners and perishable food');
    if (priceCents !== undefined) integer(priceCents, 'food purchase unit price', 1);
    invariant(strategy === undefined || priceCents !== undefined && FOOD_STRATEGIES.includes(strategy), 'Invalid food acquisition strategy');
    this.shelfLife().transfer(fromId, toId, goodId, quantity, priceCents, strategy);
  }
  loadFoodCargo(fromId: string, holdId: string, goodId: string, quantity: number, priceCents: number): void {
    inventoryOwner(this.host.world, fromId);
    this.shelfLife().load(fromId, holdId, goodId, quantity, priceCents);
  }
  deliverFoodCargo(toId: string, holdId: string, goodId: string): number {
    inventoryOwner(this.host.world, toId);
    return this.shelfLife().deliver(toId, holdId, goodId);
  }
  private actor(id: string): Player | Citizen { return this.host.actor(id); }
  private pantryKey(actorId: string, goodId: string, quantity: number): string {
    const world = this.host.world, citizen = this.host.citizen(actorId);
    integer(quantity, 'pantry quantity', 1);
    invariant(hasPantryAccess(world, citizen, {
      resident: this.host.isUrbanResident?.(actorId) ?? isUrbanResident(world, actorId),
      travelling: this.host.isTravelling?.(actorId) ?? isInTransit(world, actorId),
      busy: !!this.get('activeActions', actorId),
    }), 'Pantry requires safe physical access to the resident’s current home');
    invariant(Object.hasOwn(this.life.goods, goodId) && this.life.goods[goodId]!.nutrition >= PANTRY_MIN_NUTRITION, 'Pantry may contain only food');
    return pantryInventoryId(actorId, citizen.homeId);
  }

  private clearEmptyPantryStock(key: string, goodId: string): void {
    const inventory = this.edit('inventories', key);
    if (!inventory[goodId]) delete inventory[goodId];
    if (!pantryUnits(inventory)) this.set('inventories', key, undefined);
  }

  /** Called by EconomicDraft only, so removing food and recording consumption
   * are in the same proposal and use the same checked inventory. */
  consumePantry(actorId: string, goodId: string, quantity: number): void {
    const key = this.pantryKey(actorId, goodId, quantity);
    const stock = this.get('inventories', key);
    invariant(stock && (stock[goodId] ?? 0) >= quantity, 'Insufficient owned pantry food');
    if (this.perishable(goodId)) this.shelfLife().consume(key, goodId, quantity);
    else this.changeQuantity(key, goodId, -quantity);
    this.clearEmptyPantryStock(key, goodId);
  }
  private household(): HouseholdDraft {
    const host = this.host;
    invariant(host.world.households, 'Households are not enabled');
    return this.households ??= new HouseholdDraft(host.world.households, {
      actor: id => host.peekActor!(id),
      building: id => host.peekBuilding!(id),
      playerHome: () => host.peekPlayerHome!(),
      resident: id => host.isUrbanResident!(id),
    }, () => host.id!('household'));
  }

  reconcileHouseholds(actorIds: Iterable<string>): void {
    const state = this.host.world.households;
    if (!state) return;
    const affected = [...actorIds];
    if (this.households || affected.some(id => Object.hasOwn(state.membership, id))) this.household().reconcile(affected);
  }

  apply(command: LifeCommand): void {
    const world = this.host.world, now = world.time;
    switch (command.type) {
      case 'household.create': case 'household.invite': case 'household.join': case 'household.leave':
        this.household().change(command);
        break;
      case 'household.store': case 'household.withdraw': {
        const { actorId, goodId, quantity } = command;
        const household = this.household();
        const { id, home } = household.pantry(actorId), actor = this.actor(actorId);
        integer(quantity, 'common pantry quantity', 1);
        invariant(actor.age >= 18 && !this.host.isTravelling!(actorId) && !this.get('activeActions', actorId)
          && isAtSafePantry(world, actor.position, home, actorId === world.player.id ? SPACE_PRESENCE_METERS : undefined), 'Common pantry requires safe physical access by an available adult member');
        invariant(Object.hasOwn(this.life.goods, goodId) && this.life.goods[goodId]!.nutrition >= PANTRY_MIN_NUTRITION, 'Pantry may contain only food');
        const storing = command.type === 'household.store';
        if (storing) {
          // Measure the physical house against staged stock. Only new deposits are capped,
          // so old over-capacity houses can load and their owners can withdraw as usual.
          let occupied = 0;
          for (const pantryId of household.pantriesAt(home.id)) occupied += pantryUnits(this.get('inventories', pantryId));
          invariant(occupied + quantity <= PANTRY_CAPACITY, 'Common pantry capacity exceeded');
        }
        const from = storing ? actorId : id, to = storing ? id : actorId;
        invariant((this.get('inventories', from)?.[goodId] ?? 0) >= quantity, 'Insufficient pantry transfer stock');
        if (this.perishable(goodId)) this.shelfLife().transfer(from, to, goodId, quantity);
        else { this.changeQuantity(from, goodId, -quantity); this.changeQuantity(to, goodId, quantity); }
        if (!storing) this.clearEmptyPantryStock(id, goodId);
        break;
      }
      case 'goods.adjust': {
        inventoryOwner(world, command.ownerId); lifeId(command.goodId, 'good');
        invariant(Object.hasOwn(this.life.goods, command.goodId), `Unknown good ${command.goodId}`);
        invariant(Number.isSafeInteger(command.delta) && command.delta !== 0, 'Goods delta must be a nonzero integer'); lifeId(command.reason, 'goods reason');
        if (this.perishable(command.goodId)) this.shelfLife().adjust(command.ownerId, command.goodId, command.delta);
        else this.changeQuantity(command.ownerId, command.goodId, command.delta);
        break;
      }
      case 'food.transfer':
        this.transferFood(command.fromId, command.toId, command.goodId, command.quantity, command.priceCents, command.strategy);
        break;
      case 'food.expire':
        lifeId(command.ownerId, 'food owner');
        this.shelfLife().expire(command.ownerId);
        if (isPantryInventoryId(command.ownerId) && !pantryUnits(this.get('inventories', command.ownerId))) this.set('inventories', command.ownerId, undefined);
        break;
      case 'pantry.store': {
        const { actorId, goodId, quantity } = command;
        const key = this.pantryKey(actorId, goodId, quantity), previous = this.get('inventories', key);
        invariant(pantryUnits(previous) + quantity <= PANTRY_CAPACITY, 'Pantry capacity exceeded');
        if (this.perishable(goodId)) { this.shelfLife().transfer(actorId, key, goodId, quantity); break; }
        this.apply({ type: 'goods.adjust', ownerId: actorId, goodId, delta: -quantity, reason: 'Move owned food to home pantry' });
        const inventory = previous ? this.edit('inventories', key) : {};
        inventory[goodId] = (inventory[goodId] ?? 0) + quantity;
        if (!previous) this.set('inventories', key, inventory);
        break;
      }
      case 'pantry.withdraw': {
        const { actorId, goodId, quantity } = command;
        const key = this.pantryKey(actorId, goodId, quantity);
        invariant((this.get('inventories', key)?.[goodId] ?? 0) >= quantity, 'Insufficient owned pantry food');
        if (this.perishable(goodId)) this.shelfLife().transfer(key, actorId, goodId, quantity);
        else {
          this.changeQuantity(key, goodId, -quantity);
          this.changeQuantity(actorId, goodId, quantity);
        }
        this.clearEmptyPantryStock(key, goodId);
        break;
      }
      case 'market.price': {
        invariant(Object.hasOwn(this.life.goods, command.goodId), 'Unknown priced good'); integer(command.priceCents, 'market price', 1);
        this.edit('markets', command.buildingId).prices[command.goodId] = command.priceCents; break;
      }
      case 'object.reserve': {
        invariant(!(this.host.isTravelling?.(command.actorId) ?? isInTransit(world, command.actorId)), 'A travelling actor cannot reserve an object');
        invariant(this.host.isUrbanResident?.(command.actorId) ?? isUrbanResident(world,command.actorId), 'Nonresident cannot reserve an urban object');
        this.actor(command.actorId); tick(command.until, 'reservation until'); invariant(command.until > now, 'Reservation must end in the future');
        const object = this.edit('objects', command.objectId);
        invariant(object.condition > 0, 'Object is broken');
        const previous = object.reservedBy === undefined ? undefined : this.get('activeActions', object.reservedBy);
        invariant(!previous || previous.objectId !== object.id, 'Object has a pending action');
        invariant(object.reservedBy === undefined || object.reservedUntil! <= now, 'Object is already reserved');
        object.reservedBy = command.actorId; object.reservedUntil = command.until; break;
      }
      case 'object.release': {
        const object = this.edit('objects', command.objectId);
        invariant(object.reservedBy === command.actorId, 'Reservation owner mismatch');
        invariant(this.get('activeActions', command.actorId)?.objectId !== object.id, 'Finish the active action before releasing object');
        delete object.reservedBy; delete object.reservedUntil; break;
      }
      case 'action.start': {
        invariant(!(this.host.isTravelling?.(command.action.actorId) ?? isInTransit(world, command.action.actorId)), 'A travelling actor cannot use an object');
        invariant(this.host.isUrbanResident?.(command.action.actorId) ?? isUrbanResident(world,command.action.actorId), 'Nonresident cannot start an urban action');
        const action = command.action; lifeId(action.id, 'action'); this.actor(action.actorId);
        invariant(!this.get('activeActions', action.actorId), 'Actor already has an active action');
        const object = this.get('objects', action.objectId); invariant(object && object.condition > 0, 'Action object missing or broken');
        const affordance = this.life.objectDefinitions[object.definitionId]?.actions.find(a => a.id === action.affordanceId);
        invariant(affordance && affordance.kind === action.kind, 'Action affordance mismatch');
        tick(action.startedAt, 'action startedAt'); tick(action.endsAt, 'action endsAt');
        invariant(action.startedAt === now && action.endsAt > now && action.endsAt - now <= affordance.durationMinutes, 'Invalid action duration/start');
        invariant(object.reservedBy === action.actorId && object.reservedUntil! >= action.endsAt, 'Action lacks exclusive reservation');
        invariant(!affordance.ownerOnly || object.ownerId === action.actorId, 'Object is private');
        if (object.buildingId && world.buildings[object.buildingId]?.kind === 'home') {
          const home = this.get('profiles', action.actorId)?.homeId ?? world.citizens[action.actorId]?.homeId;
          invariant(home === object.buildingId, 'Object belongs to another residence');
        }
        if (this.life.foodShelfLife && action.kind === 'eat') for (const [goodId, quantity] of Object.entries(affordance.goodsCost)) {
          if (this.perishable(goodId)) this.shelfLife().load(action.actorId, foodActionHold(action.id), goodId, quantity);
        }
        this.set('activeActions', action.actorId, structuredClone(action)); break;
      }
      case 'action.finish': {
        const action = this.get('activeActions', command.actorId);
        invariant(action && action.id === command.actionId, 'No matching active action');
        invariant(command.status === 'completed' || command.status === 'interrupted', 'Invalid action finish status');
        invariant(command.status === 'interrupted' || now >= action.endsAt, 'Action cannot complete early');
        if (this.life.foodShelfLife && action.kind === 'eat') this.shelfLife().finishHeldAction(action.actorId, foodActionHold(action.id), command.status === 'interrupted');
        if (command.status === 'completed') {
          const counts = this.actionCounts.get(action.actorId) ?? { ...this.life.actionCounts?.[action.actorId] };
          const next = (counts[action.kind] ?? 0) + 1; integer(next, 'completed action count');
          counts[action.kind] = next; this.actionCounts.set(action.actorId, counts);
        }
        const object = this.edit('objects', action.objectId);
        invariant(object.reservedBy === command.actorId, 'Action reservation owner changed');
        delete object.reservedBy; delete object.reservedUntil;
        this.set('activeActions', command.actorId, undefined); break;
      }
      case 'player.needs': {
        validateNeeds(command.needs, 'player.needs'); this.host.actor(world.player.id).needs = structuredClone(command.needs);
        if (command.lastNeedsAt !== undefined) { tick(command.lastNeedsAt, 'lastNeedsAt'); invariant(command.lastNeedsAt >= (this.needsAt ?? this.life.lastNeedsAt) && command.lastNeedsAt <= now, 'Needs clock cannot go backwards or into future'); this.needsAt = command.lastNeedsAt; }
        break;
      }
      case 'job.assign': {
        const actor = this.actor(command.actorId), old = this.get('jobs', command.actorId);
        invariant(!this.get('activeActions', command.actorId), 'Cannot change employment during an active action');
        const contract = command.contract;
        if (contract) invariant(this.host.isUrbanResident?.(command.actorId) ?? isUrbanResident(world,command.actorId), 'Nonresident cannot take an urban job');
        if (contract) { invariant(contract.actorId === command.actorId, 'Job actor mismatch'); validateContract(contract, world); }
        if ('occupation' in actor && actor.workplaceId && (actor.activity.kind === 'working' || actor.activity.kind === 'walking' && actor.activity.targetId === actor.workplaceId)) {
          invariant(contract !== null && contract.workplaceId === actor.workplaceId && (!old || contract.wageCentsPerMinute === old.wageCentsPerMinute), 'Settle and reset in-flight work before changing employment');
        }
        if ('workplaceId' in actor && actor.workplaceId) { const building = this.host.building(actor.workplaceId); building.employees = building.employees.filter(id => id !== actor.id); }
        if (contract) {
          const building = this.host.building(contract.workplaceId);
          const playerContract = command.actorId === world.player.id ? contract : this.get('jobs', world.player.id);
          const extraPlayer = playerContract?.workplaceId === building.id ? 1 : 0;
          invariant(building.employees.length + extraPlayer + (actor.id === world.player.id ? 0 : 1) + reservedImmigrationJobs(world, building.id, actor.id) <= building.jobs, 'No job vacancies');
          if ('occupation' in actor) { actor.workplaceId = contract.workplaceId; actor.occupation = building.kind === 'shop' ? 'comércio' : 'serviços locais'; building.employees.push(actor.id); }
          this.set('jobs', actor.id, structuredClone(contract));
        } else {
          if ('occupation' in actor) { delete actor.workplaceId; actor.occupation = 'unemployed'; }
          this.set('jobs', actor.id, undefined);
        }
        // No direct money changes occur here: wages must share an atomic completion proposal.
        break;
      }
      case 'expense.update': {
        invariant(!organizationById(world, command.expense.actorId), 'Organization expenses require steward authority');
        this.putExpense(command.expense);
        break;
      }
      case 'trait.acquire': {
        if (this.life.version === 2) { this.development.acquire(command.actorId, command.traitId); break; }
        this.actor(command.actorId); lifeId(command.traitId, 'trait');
        const profile = this.edit('profiles', command.actorId);
        invariant(!profile.traits.some(t => t.id === command.traitId), 'Trait already acquired');
        profile.traits.push({ id: command.traitId, source: 'gameplay', acquiredAt: now });
        if (command.actorId !== world.player.id) { const citizen = this.host.citizen(command.actorId); if (!citizen.traits.includes(command.traitId)) citizen.traits.push(command.traitId); }
        break;
      }
      case 'challenge.update': {
        validateChallenge(command.challenge, world);
        const old = this.challenge ?? this.life.challenge;
        if (old) {
          invariant(command.challenge.definitionId === old.definitionId && command.challenge.startedAt === old.startedAt, 'Challenge identity cannot change');
          invariant(old.completedAt === undefined || command.challenge.completedAt === old.completedAt, 'Completed challenge cannot reset');
          for (const [id, progress] of Object.entries(old.progress)) invariant((command.challenge.progress[id] ?? -1) >= progress, 'Challenge progress cannot regress');
        }
        this.challenge = structuredClone(command.challenge); break;
      }
      case 'life.stats': {
        invariant(Object.hasOwn(this.life.stats, command.key), 'Unknown life statistic'); integer(command.delta, 'life stat delta');
        const next = (this.stats.get(command.key) ?? this.life.stats[command.key]) + command.delta; integer(next, 'life statistic'); this.stats.set(command.key, next); break;
      }
      default: {
        if (command.type.startsWith('development.')) { this.development.apply(command as DevelopmentCommand); break; }
        throw new Error(`Unknown world command ${(command as { type: string }).type}`);
      }
    }
  }
  onDeath(actorId: string): void {
    if (!this.host.world.life) return;
    this.development.onDeath(actorId);
    const action = this.get('activeActions', actorId);
    if (action) {
      const object = this.edit('objects', action.objectId);
      const affordance = this.life.objectDefinitions[object.definitionId]?.actions.find(a => a.id === action.affordanceId);
      if (action.kind === 'eat') {
        if (this.life.foodShelfLife) this.shelfLife().finishHeldAction(actorId, foodActionHold(action.id), true);
        for (const [goodId, count] of Object.entries(affordance?.goodsCost ?? {})) if (!this.perishable(goodId)) this.apply({ type: 'goods.adjust', ownerId: actorId, goodId, delta: count, reason: 'Prepared food returned after death' });
      }
      if (object.reservedBy === actorId) { delete object.reservedBy; delete object.reservedUntil; }
      this.set('activeActions', actorId, undefined);
    }
    for (const object of Object.values(this.life.objects)) if (object.reservedBy === actorId) { const changed = this.edit('objects', object.id); delete changed.reservedBy; delete changed.reservedUntil; }
    this.set('jobs', actorId, undefined);
  }
  prepare(): void { this.development.prepare(); }
  commit(): void {
    if (!this.host.world.life) return;
    for (const [key, changes] of this.changes) for (const [id, value] of changes) {
      const target = this.life[key] as Record<string, unknown>;
      if (value === undefined) delete target[id]; else target[id] = value;
    }
    for (const [key, value] of this.stats) this.life.stats[key] = value;
    this.food?.commit();
    this.households?.commit();
    if (this.needsAt !== undefined) this.life.lastNeedsAt = this.needsAt;
    if (this.challenge !== undefined) this.life.challenge = this.challenge;
    if (this.actionCounts.size) {
      this.life.actionCounts ??= {};
      for (const [actorId, counts] of this.actionCounts) this.life.actionCounts[actorId] = counts;
    }
    this.development.commit();
  }
}

export function lifeResources(command: LifeCommand): string[] {
  switch (command.type) {
    case 'goods.adjust': case 'life.stats': case 'food.transfer': case 'food.expire': return [];
    case 'household.invite': return [`citizen:${command.actorId}:household`, `citizen:${command.guestId}:household`];
    case 'household.create': case 'household.leave': case 'household.join':
    case 'household.store': case 'household.withdraw': return [`citizen:${command.actorId}:household`];
    case 'pantry.store': case 'pantry.withdraw': return [`citizen:${command.actorId}:pantry`];
    case 'market.price': return [`market:${command.buildingId}:${command.goodId}`];
    case 'object.reserve': case 'object.release': return [`object:${command.objectId}`];
    case 'action.start': return [`citizen:${command.action.actorId}:action`, `object:${command.action.objectId}`];
    case 'action.finish': return [`citizen:${command.actorId}:action`];
    case 'player.needs': return ['player:needs'];
    case 'job.assign': return [`citizen:${command.actorId}:*`];
    case 'expense.update': return [`expense:${command.expense.id}`];
    case 'trait.acquire': return [`citizen:${command.actorId}:traits`];
    case 'challenge.update': return ['challenge'];
    case 'development.record': return [];
    case 'development.actor': return [`citizen:${command.actor.actorId}:development`];
    case 'development.social': return [`social:${command.communityId}:${command.actorId}:${command.state.id}`];
    case 'development.consume': return ['development:cursor'];
    case 'development.stats': return [];
  }
}
