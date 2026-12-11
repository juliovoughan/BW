import type { ChallengeState, EmploymentContract, LifeAction, ObjectDefinition, RecurringExpense, UsableObject } from './life-model';
import type { WorldState } from './model';
import { invariant, range, tick, validatePosition } from './validation';
import { assertDevelopmentIntegrity } from './development/validation';
import { householdPantryOwner } from './households';
import { isPantryInventoryId, pantryOwner, pantryUnits, PANTRY_CAPACITY, PANTRY_MIN_NUTRITION } from './pantry';
import { assertFoodShelfLifeIntegrity, foodShelfLifeMinutes } from './food-shelf-life';
import { organizationById } from './organizations';
import { isPredictiveFoodWorkload } from './household-food';

export function lifeId(value: unknown, label: string): asserts value is string {
  invariant(typeof value === 'string' && value.trim().length > 0 && !['__proto__', 'prototype', 'constructor'].includes(value), `Invalid ${label}`);
}
export function integer(value: unknown, label: string, minimum = 0): asserts value is number {
  invariant(Number.isSafeInteger(value) && (value as number) >= minimum, `${label} must be an integer >= ${minimum}`);
}
function record(value: unknown, label: string): asserts value is Record<string, unknown> {
  invariant(value !== null && typeof value === 'object' && !Array.isArray(value), `${label} must be a record`);
  for (const key of Object.keys(value)) lifeId(key, `${label} key`);
}
export function knownActor(world: WorldState, id: string, living = false): void {
  lifeId(id, 'actor');
  invariant(id === world.player.id || Object.hasOwn(world.citizens, id), `Unknown actor ${id}`);
  invariant(!living || id === world.player.id || world.citizens[id]!.alive, `Actor ${id} is dead`);
}
export function inventoryOwner(world: WorldState, id: string): void {
  lifeId(id, 'inventory owner');
  invariant(!isPantryInventoryId(id), 'Pantry compartments are private');
  invariant(id === 'world' || id === world.player.id || Object.hasOwn(world.citizens, id) || Object.hasOwn(world.buildings, id), `Unknown inventory owner ${id}`);
}
export function validateObjectDefinition(definition: ObjectDefinition, world: WorldState): void {
  lifeId(definition.id, 'object definition'); lifeId(definition.name, 'object name');
  invariant(Array.isArray(definition.actions) && definition.actions.length > 0, 'Object actions missing');
  const ids = new Set<string>();
  for (const action of definition.actions) {
    lifeId(action.id, 'affordance'); invariant(!ids.has(action.id), 'Duplicate affordance'); ids.add(action.id);
    lifeId(action.label, 'affordance label');
    invariant(['eat', 'rest', 'wash', 'read', 'work'].includes(action.kind), 'Invalid object action kind');
    integer(action.durationMinutes, 'action duration', 1); integer(action.feeCents, 'action fee');
    invariant(typeof action.ownerOnly === 'boolean', 'Object ownerOnly missing');
    record(action.needDeltas, 'action needs');
    for (const [key, delta] of Object.entries(action.needDeltas)) { invariant(['hunger', 'energy', 'social', 'safety'].includes(key), 'Unknown action need'); range(delta, -100, 100, 'action need delta'); }
    record(action.goodsCost, 'action goods');
    for (const [good, amount] of Object.entries(action.goodsCost)) { invariant(Object.hasOwn(world.life!.goods, good), `Unknown action good ${good}`); integer(amount, 'action goods amount', 1); }
  }
}
export function validateUsableObject(object: UsableObject, world: WorldState): void {
  lifeId(object.id, 'object'); lifeId(object.name, 'object name');
  invariant(Object.hasOwn(world.life!.objectDefinitions, object.definitionId), `Unknown object definition ${object.definitionId}`);
  validatePosition(object.position, world); range(object.condition, 0, 1, 'object condition');
  if (object.buildingId !== undefined) invariant(Object.hasOwn(world.buildings, object.buildingId), 'Object building missing');
  if (object.ownerId !== undefined) inventoryOwner(world, object.ownerId);
  invariant((object.reservedBy === undefined) === (object.reservedUntil === undefined), 'Partial object reservation');
  if (object.reservedBy !== undefined) { knownActor(world, object.reservedBy, true); tick(object.reservedUntil, 'object reservedUntil'); }
}
export function validateAction(action: LifeAction, world: WorldState): void {
  lifeId(action.id, 'action'); knownActor(world, action.actorId, true);
  tick(action.startedAt, 'action startedAt'); tick(action.endsAt, 'action endsAt');
  invariant(action.startedAt <= world.time && action.endsAt >= world.time && action.endsAt > action.startedAt, 'Invalid action time interval');
  const object = world.life!.objects[action.objectId]; invariant(object, 'Action object missing');
  const affordance = world.life!.objectDefinitions[object.definitionId]?.actions.find(a => a.id === action.affordanceId);
  invariant(affordance && affordance.kind === action.kind, 'Action affordance mismatch');
}
export function validateContract(contract: EmploymentContract, world: WorldState): void {
  knownActor(world, contract.actorId, true);
  const building = world.buildings[contract.workplaceId]; invariant(building && building.kind !== 'home' && building.jobs > 0, 'Invalid workplace');
  integer(contract.wageCentsPerMinute, 'wage', 1); integer(contract.startMinute, 'shift start'); integer(contract.endMinute, 'shift end');
  invariant(contract.startMinute < 1440 && contract.endMinute <= 1440 && contract.startMinute !== contract.endMinute, 'Invalid work shift');
  integer(contract.experience, 'job experience');
  if (contract.roleId !== undefined) invariant(['entry-service', 'qualified-service'].includes(contract.roleId), 'Unknown employment role');
}
export function validateExpense(expense: RecurringExpense, world: WorldState, stagedTreasury?: string): void {
  lifeId(expense.id, 'expense');
  const treasury = stagedTreasury ?? organizationById(world, expense.actorId)?.accountId;
  if (!treasury) knownActor(world, expense.actorId);
  invariant(Object.hasOwn(world.accounts, expense.payeeAccountId), 'Expense payee missing');
  invariant(!organizationById(world, world.accounts[expense.payeeAccountId]!.ownerId), 'Organization treasury cannot receive a recurring expense');
  const account = treasury ?? (expense.actorId === world.player.id ? world.player.accountId : world.citizens[expense.actorId]!.accountId);
  invariant(expense.payeeAccountId !== account, 'Expense cannot pay itself');
  integer(expense.amountCents, 'expense amount', 1); integer(expense.periodMinutes, 'expense period', 1);
  tick(expense.nextDueAt, 'expense dueAt'); integer(expense.arrearsCents, 'expense arrears');
}
export function validateChallenge(challenge: ChallengeState, world: WorldState): void {
  lifeId(challenge.definitionId, 'challenge'); tick(challenge.startedAt, 'challenge startedAt');
  invariant(challenge.startedAt <= world.time, 'Challenge starts in the future');
  if (challenge.completedAt !== undefined) { tick(challenge.completedAt, 'challenge completedAt'); invariant(challenge.completedAt >= challenge.startedAt && challenge.completedAt <= world.time, 'Invalid challenge completion'); }
  record(challenge.progress, 'challenge progress');
  for (const value of Object.values(challenge.progress)) integer(value, 'challenge progress');
}
export function assertLifeIntegrity(world: WorldState): void {
  const life = world.life; if (life === undefined) return;
  invariant(life && (life.version === 1 || life.version === 2), 'Unsupported life extension version');
  for (const key of ['profiles', 'goods', 'inventories', 'markets', 'objectDefinitions', 'objects', 'activeActions', 'jobs', 'expenses', 'stats'] as const) record(life[key], `life.${key}`);
  tick(life.lastNeedsAt, 'life.lastNeedsAt'); invariant(life.lastNeedsAt <= world.time, 'Needs updated in future');
  for (const [id, profile] of Object.entries(life.profiles)) {
    knownActor(world, id); invariant(profile.actorId === id, 'Profile actor mismatch');
    const appearance = profile.appearance; invariant(appearance && ['female', 'male', 'nonbinary'].includes(appearance.gender), 'Invalid gender');
    lifeId(appearance.face, 'face'); lifeId(appearance.hairStyle, 'hairstyle');
    for (const key of ['skin', 'hair', 'shirt'] as const) { integer(appearance[key], `appearance ${key}`); invariant(appearance[key] <= 0xffffff, 'Invalid appearance color'); }
    invariant(Array.isArray(profile.traits), 'Traits missing');
    const traits = new Set<string>(); let creation = 0;
    for (const trait of profile.traits) { lifeId(trait.id, 'trait'); invariant(!traits.has(trait.id), 'Duplicate trait'); traits.add(trait.id); invariant(['scenario', 'creation', 'challenge', 'gameplay'].includes(trait.source), 'Invalid trait source'); tick(trait.acquiredAt, 'trait acquiredAt'); invariant(trait.acquiredAt <= world.time, 'Trait acquired in future'); if (trait.source === 'creation') creation++; }
    invariant(creation <= 1, 'Only one extra creation trait is allowed');
    if (profile.homeId !== undefined) invariant(world.buildings[profile.homeId]?.kind === 'home', 'Profile home missing');
  }
  for (const [id, good] of Object.entries(life.goods)) { invariant(id === good.id, 'Good key mismatch'); lifeId(good.name, 'good name'); integer(good.basePriceCents, 'good price', 1); range(good.nutrition, 0, 100, 'good nutrition'); }
  const workload = world.simulationConfig?.workload;
  const hasPantries = isPredictiveFoodWorkload(workload);
  for (const [owner, inventory] of Object.entries(life.inventories)) {
    const pantry = hasPantries && isPantryInventoryId(owner);
    if (pantry) {
      const identity = pantryOwner(owner);
      invariant(householdPantryOwner(world, owner) || identity && Object.hasOwn(world.citizens, identity.actorId)
        && Object.hasOwn(world.buildings, identity.homeId) && world.buildings[identity.homeId]!.kind === 'home', 'Invalid pantry owner or residence');
    } else if (!organizationById(world, owner)) inventoryOwner(world, owner);
    record(inventory, 'inventory');
    for (const [good, count] of Object.entries(inventory)) {
      invariant(Object.hasOwn(life.goods, good), `Unknown inventory good ${good}`);
      integer(count, 'inventory quantity');
      if (organizationById(world, owner)) invariant(!foodShelfLifeMinutes(world, good), 'Organization stock must be non-perishable');
      if (pantry) invariant(life.goods[good]!.nutrition >= PANTRY_MIN_NUTRITION, 'Pantry may contain only food');
    }
    if (pantry) invariant(pantryUnits(inventory) <= PANTRY_CAPACITY, 'Pantry capacity exceeded');
  }
  assertFoodShelfLifeIntegrity(world);
  for (const [id, market] of Object.entries(life.markets)) {
    invariant(id === market.buildingId && world.buildings[id]?.kind !== 'home' && Object.hasOwn(world.buildings, id), 'Market building missing');
    integer(market.opensAt, 'market opensAt'); integer(market.closesAt, 'market closesAt', 1); invariant(market.opensAt < 1440 && market.closesAt <= 1440 && market.opensAt !== market.closesAt, 'Invalid market hours');
    record(market.prices, 'market prices'); for (const [good, price] of Object.entries(market.prices)) { invariant(Object.hasOwn(life.goods, good), 'Unknown priced good'); integer(price, 'market price', 1); }
  }
  for (const [id, definition] of Object.entries(life.objectDefinitions)) { invariant(id === definition.id, 'Definition key mismatch'); validateObjectDefinition(definition, world); }
  for (const [id, object] of Object.entries(life.objects)) { invariant(id === object.id, 'Object key mismatch'); validateUsableObject(object, world); }
  const actionIds = new Set<string>();
  for (const [actor, action] of Object.entries(life.activeActions)) {
    invariant(actor === action.actorId && !actionIds.has(action.id), 'Duplicate/mismatched action'); actionIds.add(action.id); validateAction(action, world);
    const object = life.objects[action.objectId]!;
    invariant(object.reservedBy === actor && object.reservedUntil! >= action.endsAt, 'Action reservation mismatch');
  }
  const playerJobs = new Map<string, number>();
  for (const [actor, job] of Object.entries(life.jobs)) {
    invariant(actor === job.actorId, 'Job actor mismatch'); validateContract(job, world);
    if (actor === world.player.id) playerJobs.set(job.workplaceId, (playerJobs.get(job.workplaceId) ?? 0) + 1);
    else invariant(world.citizens[actor]!.workplaceId === job.workplaceId && world.buildings[job.workplaceId]!.employees.includes(actor), 'Job employment links mismatch');
  }
  for (const [id, extra] of playerJobs) invariant(world.buildings[id]!.employees.length + extra <= world.buildings[id]!.jobs, 'Player employment exceeds capacity');
  for (const [id, expense] of Object.entries(life.expenses)) { invariant(id === expense.id, 'Expense key mismatch'); validateExpense(expense, world); }
  if (life.challenge !== undefined) validateChallenge(life.challenge, world);
  if (life.actionCounts !== undefined) {
    record(life.actionCounts, 'completed action counts');
    for (const [actorId, counts] of Object.entries(life.actionCounts)) {
      knownActor(world, actorId); record(counts, 'actor action counts');
      for (const [kind, count] of Object.entries(counts)) { invariant(['eat', 'rest', 'wash', 'read', 'work'].includes(kind), 'Unknown counted action kind'); integer(count, 'completed action count'); }
    }
  }
  for (const key of ['produced', 'consumed', 'trades', 'wagesCents', 'expensesCents', 'defaultsCents'] as const) integer(life.stats[key], `life stats ${key}`);
  assertDevelopmentIntegrity(world);
}
